# Data pipeline

How StellarCartography gets its data, what it does with it, and where it
keeps the results. Figures are from builds on 9 November 2026, on a 4-core
cloud machine downloading at about 25 MB/s.

There are five inputs, and only the first three are built into stored datasets:

| Input | Source | Built into | Refreshed |
| --- | --- | --- | --- |
| Galaxy catalogue | EDSM dump, 3.4 GB | `galaxy.sqlite`, `tiles/`, density maps, LZX-compressed on Windows | weekly reminder, or Settings → Rebuild from EDSM |
| Populated systems | Spansh dump, 4.7 GB | `populated.bin` | weekly reminder, or Settings → Update from Spansh |
| Points of interest | four EDAstro files, about 900 MB | `poi.json` | weekly reminder, or Settings → Update from EDAstro |
| System details | Spansh and EDSM APIs, per click | `details-cache.sqlite` (raw answers) | automatically, hourly |
| Game files | journals, `VisitedStarsCache.dat` | nothing (read into memory) | live |

## 1. Galaxy catalogue

Every known system, drawn as the star field. Code:
[`crates/ingest/src/lib.rs`](../crates/ingest/src/lib.rs),
[`octree.rs`](../crates/galaxy-core/src/octree.rs),
[`density.rs`](../crates/ingest/src/density.rs),
[`rows.rs`](../crates/ingest/src/rows.rs),
[`catalogue.rs`](../crates/ingest/src/catalogue.rs),
[`compress.rs`](../crates/ingest/src/compress.rs).

### Ingest

- **Source:** EDSM's nightly `https://www.edsm.net/dump/systemsWithCoordinates.json.gz`. It's 3.4 GB compressed, with 99.6M systems, one per line.
- **Download:** streamed over HTTP and decompressed on the fly. A dropped connection resumes with a Range request, up to 6 times with growing waits ([`source.rs`](../crates/ingest/src/source.rs)).
- **Raw dump:** never written to disk. The CLI's `--tee file` keeps a copy, and `--input file` reads one.
- **Fields kept:** id64, name and coordinates. Lines that don't parse are counted and skipped.

### Processing

One pass over the stream feeds three outputs.

**`galaxy.sqlite`**
- Table `systems (id INTEGER PRIMARY KEY, id64, name COLLATE NOCASE, x32, y32, z32)`.
- Coordinates are integers in 1/32 ly, the game's own precision.
- **Rows are stored in name order**, so the table itself serves name search and there's no name index. That index was a third of the file (29 of 92 bytes a system).
  - A separate thread gathers the rows into chunks of 2M. It sorts each chunk by name, then dump order, and writes it to a run file in `.building/runs/`: about 45 bytes a system.
  - The name order is byte order with ASCII letters folded to lower case, the same comparison as SQLite's NOCASE.
  - Once the dump is read, the runs are merged into the table as rows 1, 2, 3… and deleted.
  - The merge also gives each row's new number. The star tiles are written with those numbers, so a tile's row ids point at the right rows.
- **Search** bisects the row ids for the first name not before the query (about 27 row reads), then reads on while names start with it. Exact matches come first by themselves, since a name sorts before longer ones that start with it.
  - On 4M systems that takes 0.16 ms against 1.5 ms through the old index, with the same answers to 3,009 test queries.
  - Builds from before this change, with rows in dump order and a name index, are still searched through their index.
- After the merge, it builds an index on `id64`, for the visited-stars cache and carriers. That step is parallelised with `PRAGMA threads`, and its sort runs spill to disk on purpose; see the [feasibility report](feasibility-report.md#measurements).
- A `meta` table holds the source URL, the dump's Last-Modified date, the system count, when the build finished (`built_at`), and `row_order = name`.

**Star tiles (`tiles/`)**
- Every point is held in memory: its position plus one `u32` holding the row id (low 29 bits) and mass code (top 3). That's 16 bytes per star, 1.5 GiB for the full dump.
- The array is sized from the dump's size before reading starts, so it never doubles.
- They're sorted into an octree over a fixed root cube 100,000 ly on a side.
- Each node keeps at most one star per cell of a 128³ grid, up to 40,000 stars, and passes the rest to its children. Maximum depth is 20.
- Drawing a node together with its ancestors draws every star in its region, so the viewer can stream detail by distance.
- There's one file per node, `tiles/<key>.bin`: a 24-byte header, then per star a `u32` row id, three `u16` coordinates quantised across the node, and a `u8` mass code. That's 11 bytes per star.
- `tiles/index.json` lists every node's key, star count and children.

**Density maps**
- Two 2048×2048 PNGs of the galactic plane.
- `coverage.png` counts catalogued systems per pixel, so it shows where players have been.
- `density.png` estimates how many systems each pixel's column holds, logged or not, and drives the galaxy glow ([`density.rs`](../crates/ingest/src/density.rs) has the details):
  - an id64 includes the system's index within its boxel, numbered from 0;
  - so the highest index seen in a boxel, and how many of its systems were seen, estimate how many it holds (the "German tank" estimate);
  - summing those only counts boxels someone has logged, which followed exploration: about 1 system per ly² around the bubble, ten times less 10,000 ly out, with the busy routes as streaks. Up to November 2026 the map was drawn that way;
  - instead, for each mass code, the boxels logged around a pixel are a sample of all the boxels there. Their average count is scaled up to every boxel in the column, along the glow's own vertical profile. The window grows up to about 800 ly until it holds 12 logged boxels, and the estimate fades out where even that is too few;
  - logged boxels hold at least one system, but in sparse space many boxels hold none. Treating the counts as Poisson, the average over non-empty boxels gives the average over all of them, so thinly populated space stays dim;
  - mass code a doesn't fill its boxels even around Sol (5% hold systems), so it's taken as a fixed share of mass code b, measured within 500 ly of Sol;
  - along a line through Sol at right angles to the core, the old map fell from 0.84 to 0.09 systems per ly² between Sol and 8–10 kly; the new one goes from 0.90 to 0.49.
- While reading, each boxel costs one `u64`: the id64, minus its body bits, of the highest-numbered system seen there, with the number of systems seen in the top 9 bits where the body number would go. That one value holds the boxel, the index and the count. The table is sized up front, about 0.6 GiB.
- Drawing `density.png` takes about 23 s on a 24-thread desktop (11 s before the estimate above).
- `ingest --maps --out <data>` redraws both maps from an existing `galaxy.sqlite` without downloading anything: about a minute, 37 s of it reading the database.

### Storage

- Everything is built in `<data>/.building/`.
- **Compression (Windows):** before the swap, `galaxy.sqlite` and the tiles are compressed with Windows' own LZX compression (`compact /c /exe:lzx`, the Windows Overlay Filter).
  - Each file is stored compressed and read back transparently, a chunk at a time, so nothing that reads the files changes.
  - The catalogue is only read after a build. Writing to a file would undo its compression, which never happens.
  - It needs NTFS. If `compact` fails, the build keeps its files uncompressed, and `compression` in `ingest-stats.json` says why.
  - Explorer's "Size on disk" shows the result. The CLI's `--no-compress` skips it.
- When the build finishes, the current outputs are moved to `.replaced/`, the new ones are moved in, and `.replaced/` is deleted.
- Any failure along the way puts the old outputs back, so a failed or cancelled build leaves existing data untouched.
- Build figures are written to `ingest-stats.json`.

The sizes are from a full build (December 2026). Together the outputs take
about 3.5 GiB on disk after LZX, against 9.7 GiB before the name order and
compression.

| Output | Size | On disk after LZX |
| --- | --- | --- |
| `galaxy.sqlite` | 6.0 GiB (6,427,017,216 bytes; it was 8.7 GiB with the name index) | 2.6 GiB (2.3 to 1) |
| `tiles/` (8,607 files) | 1.0 GiB | 0.85 GiB (1.2 to 1) |
| `density.png` + `coverage.png` | 3.5 MB | not compressed |

The figures below haven't been measured on a full build since the name
order. Those marked as estimates are scaled up from a build of the dump's
first 4M systems.

| Figure | Value |
| --- | --- |
| Time | 3.9 minutes before the name order: 2.5 downloading and parsing, 0.2 for tiles and density maps, 1.4 indexing. The merge into name order (3 s per 4M systems here) replaces the name index. LZX compression then adds several minutes. |
| Peak memory | about 2.6 GiB, estimated: the 2.1 GiB measured before, plus each row's new number (0.4 GiB) and a chunk of rows being sorted (about 0.2 GiB) |
| Peak disk use | about 8.6 GiB, estimated, in the data folder while the runs are merged into the table (93 bytes a system on 4M systems), plus SQLite's sort files for the id64 index in the system temp folder. It was 11.1 GiB. |

### Checks before a build

A build checks free space before it writes anything, and refuses with a
message naming the drive, how much it needs and how much is free
([`space.rs`](../crates/ingest/src/space.rs)).
- **Data folder:** 95 bytes per system, the peak while the runs are merged, plus a 10% margin.
  - The system count is the previous build's plus 5%.
  - Without a previous build, it comes from the dump's size.
- **SQLite sort files:** 16 bytes per system, about the id64 index's own size, in the system temp folder. When that's on the same drive as the data folder, the drive needs room for both.
- **Result:** for a full build on one drive, the check asks for about 11.5 GiB.
- **Where it runs:**
  - when a build or download is started, so the app can refuse straight away;
  - again inside the build, once the dump's size is known;
  - on the first-run card, which shows the space needed and free, and disables the build button when the drive is short.

## 2. Populated systems

Population, allegiance, government, economy, security, Powerplay and minor
factions, behind the map's overlay layers. Code:
[`crates/ingest/src/populated.rs`](../crates/ingest/src/populated.rs).

### Why Spansh

Spansh's `galaxy_populated.json.gz` is the only dump that names each system's
controlling power. EDSM's `powerPlay.json.gz` (3.9 MB) has one row per power
present in a system, each with the system's state. It never says which power
controls the system, and it misses systems such as Achenar and Canopus.

### Ingest

- **Source:** `https://downloads.spansh.co.uk/galaxy_populated.json.gz`, rebuilt daily.
  - 4.7 GB compressed, about 33 GB decompressed.
  - Lines average about 200 KB, mostly bodies and station markets.
- **Download:** the same resumable stream as the catalogue. Nothing raw is kept.
- **Parsing:** one thread decompresses. Lines go in batches of 32 to up to 6 parser threads.
- **Fields kept:** the top-level ones, plus the `subType` of the body marked `mainStar`. Every other body field, stations and markets are skipped.
  - id64, name, coordinates, population;
  - allegiance, government, primary and secondary economy, security;
  - controlling faction, and each faction present with its influence;
  - controlling power, powers present, Powerplay state;
  - main star type ("K (Yellow-Orange) Star");
  - date.

### Processing

- Empty and `"None"` values become "no value".
- Systems are sorted by population, smallest first, so the most populous draw on top.
- Repeated strings are interned into tables: categories into `u8` indexes, faction names into `u32`.

### Storage: `populated.bin`

Little-endian:

```text
 0  magic      b"SCPOP\0\0\0"
 8  u32        format version (1)
12  u32        header length
16  header     JSON: system names, category tables, faction names, column offsets
    padding    to a multiple of 8
    columns    each 8-byte aligned
```

| Column | Type | Contents |
| --- | --- | --- |
| `id64` | u64 | system address |
| `pos` | f32 × 3 | x, y, z in ly |
| `population` | f64 | |
| `allegiance`, `government`, `economy`, `secondEconomy`, `security`, `power`, `powerState`, `mainStar` | u8 | index into the header's tables; 255 = none |
| `powers` | u32 | bitmask of every power present |
| `controllingFaction` | u32 | faction index; `0xFFFFFFFF` = none |
| `factionStart` | u32 × (n+1) | system i's factions are entries `factionStart[i]` to `factionStart[i+1]` |
| `factionId`, `factionInfluence` | u32, u16 | faction index; influence in units of 0.01% |

- `mainStar` came later, without a version bump. A file without it still loads; it just has no star types, and the star-class layer offers an update.
- The file is written as `populated.bin.partial` and renamed into place when complete. The update first checks for room for a second copy.
- The web view maps each column straight onto a typed array, without decoding ([`populated-data.ts`](../app/src/renderer/populated-data.ts)).
- Catalogue rebuilds never touch this file.
- When the data folder changes (Settings → "Use another folder…", or a build into a new folder), the file is copied into the new folder unless that already has a newer copy, so the newest layers come along. The copy keeps the original's modification time, so going back doesn't copy it again.
- A download that finishes after the folder changed (it keeps writing where it started) is copied into the current folder too. That copy happens under the same lock as the change of folder, so whichever comes second sees the other's result.
- `poi.json` is carried the same way.

| Figure | Value |
| --- | --- |
| Systems | 156,627 |
| Faction presences | 657,758 |
| Distinct factions | 77,675 |
| File size | 16.7 MB (5.4 MB of it header) |
| Time | 4 min 33 s; limited by the download, 2 min of CPU |

## 3. Points of interest

The Places directory and the map's markers: Guardian and Thargoid sites,
carrier hubs, megaships, nebulae and sights. Code:
[`crates/ingest/src/poi.rs`](../crates/ingest/src/poi.rs),
[`app/src/poi.ts`](../app/src/poi.ts).

### Sources

Four files that EDAstro publishes, read in this order:

| File | Size | Kept |
| --- | --- | --- |
| `gec/json/all`: the Galactic Exploration Catalog | 2.2 MB of JSON | all 658 entries, with summaries and links |
| `mapcharts/files/edsmPOI.csv`: EDSM's Galactic Mapping Project | 1.3 MB | 8,398 rows of the types below |
| `mapcharts/files/fleetcarriers.csv`: every known fleet carrier | 21 MB, 92k carriers | 199 carrier hubs |
| `mapcharts/files/codex-data.csv`: every codex entry players have reported, per system | 875 MB, 5.0M rows | 383 Guardian and 398 Thargoid systems |

Why these:
- **Guardian and Thargoid sites:** the codex reports are the only full record. EDSM's own Guardian entries are unnamed points on a 10 ly grid, and the GEC names only 17 Guardian sites.
- **Carrier hubs:** the carrier list includes carriers parked in unpopulated systems. Counting carriers in Spansh's populated dump would miss those.
- **EDSM's mapping project:** EDSM's own JSON of it sits behind a browser check that blocks downloads. EDAstro refreshes its copy daily.
- **Engineers aren't included.** Neither catalogue lists them, and Spansh's and EDSM's station data don't mark engineer bases: the "Workshop" service they show is at most stations. Their locations exist only inside other apps' source code.

### Processing

- **Download:** each file is streamed with the same resumable reader as the dumps. Nothing raw is kept.
  - The GEC is read whole. It's capped at 64 MB, so a wrong Content-Length or an unexpected body fails the update instead of making the app reserve the memory.
  - The CSVs are read row by row.
- **Codex filter:** the codex reports are read row by row. Only rows whose Codex ID starts with `codex_ent_guardian_`, `codex_ent_thargoid_` or `codex_ent_tg_` are decoded.
- **Categories:** every entry gets one of ten categories and a readable kind, from the mapping tables in `poi.rs`.
  - Types the tables don't know are filed under sights & history and counted in the build log.
  - The web view gives each category its own marker shape.
- **Skipped from EDSM's file:**
  - personal carrier bookmarks (`carrier`);
  - the unnamed Guardian grid points (`guardian`);
  - bare system names (`canonn`);
  - route waypoints (`trit_hwy*`) and legend markers (`STAR*`);
  - DSSA carriers that aren't deployed;
  - its older copy of the GEC.
- **Codex grouping:** one place per system and category. The strongest entry names the site:
  - Guardian: Structure, then Ruins, then Beacon, else "Guardian site";
  - Thargoid: Structure, then Spire site, then Barnacle site, else "Thargoid site".

  The summary lists every entry reported there. Names come from the Codex ID, because the file's own entry names are in whatever language each reporter's game used.
- **Which codex reports count:** entries are credited to the system the commander was in, and in the codex's first weeks (11 December 2018 to the end of January 2019) that wasn't always where the thing is. Shinrarta Dezhra got Guardian and Thargoid entries that way, and Meene a Guardian Beacon. So:
  - **Sites themselves** (ruins, structures, beacons, spires, barnacles) count whenever they were reported.
  - **Things found at sites** (data logs, terminals, pylons, sentinels, barnacle barbs, Thargoid pods and devices) make a place on their own only if one was reported after that window. This keeps 128 Guardian and 124 Thargoid sites known only from such finds, all in Guardian or Pleiades space.
  - **A site known only from reports in that window** needs another site of its kind within 100 ly that's known from other reports. Real sites reported then sit within 45 ly of others; Meene's nearest Guardian site is 240 ly away.
  - Together these drop 32 places from the November 2026 data. Reports without a date (most ruins and structures) count as outside the window.
- **Carrier hubs:** a hub is a system with 10 or more carriers seen in the 30 days up to the newest sighting in the file. Sightings dated more than a day ahead of the clock are skipped, so a bad clock can't move that window. Bigger hubs get bigger markers.
- **Summaries:** cut to about 300 characters.

### Storage: `poi.json`

- **Header:** format version (1), `builtAt`, each source's URL and Last-Modified date, and counts per category.
- **Entries:** `pois`, each with:
  - `id` (`<source>:<id>`), `source`, `category`, `kind`, `name`;
  - optional `system`, `id64` (as a string), `region`, `summary`, `url`, and `weight` (carriers);
  - `pos`.
- **Future sources:** user-added places would be one more `source` in the same list.
- **Writing:** the file is written as `poi.json.partial` and renamed into place when complete, so a failed or cancelled download leaves the old one.
- **Reading:** the web view reads it whole.
- **Positions:** come from the sources themselves. EDSM's rows carry no id64, so when one is picked, the system's id64 is looked up in `galaxy.sqlite` by name.

| Figure | Value |
| --- | --- |
| Places | 10,017 (5,870 of them planetary nebulae, hidden by default) |
| File size | 2.2 MB |
| Downloaded | 858 MB, 96% of it codex reports |
| Time | 61 s, nearly all of it the download |
| Peak memory | 37 MB |

## 4. System details

Fetched when a star is clicked. Code:
[`app/src-tauri/src/details.rs`](../app/src-tauri/src/details.rs),
[`crates/galaxy-core/src/details/`](../crates/galaxy-core/src/details/).

- **Sources:** Spansh's system API (`/api/system/{id64}`) by default, and EDSM's system, factions and stations APIs as the fallback. Settings can swap the order or turn lookups off.
- **Rate limit:** requests to each site are spaced at least 250 ms apart.
- **Merging:** online answers are combined with the journal's latest record of the system, section by section, and the newer one wins. Each section keeps its source and date.
- **Cache:** `%LOCALAPPDATA%\io.github.stellarcartography.viewer\details-cache.sqlite` stores the raw answers, keyed by site and id64. EDSM is keyed by name when there's no id64.
  - Answers under an hour old are reused without a request.
  - If a site can't be reached, an older copy is shown and marked.
  - Entries older than 30 days are deleted at startup.

## 5. Game files

Code: [`journal.rs`](../crates/galaxy-core/src/journal.rs), [`visited.rs`](../crates/galaxy-core/src/visited.rs).

**Journals (`Journal.*.log`)**
- **First read:** every file is read once, on first use. Kept in memory:
  - jumps and locations (`FSDJump`, `CarrierJump`, `Location`);
  - which commander is playing (`Commander`, `LoadGame`);
  - the latest `Docked` and `ApproachSettlement` lines;
  - the latest line describing each system and station, parsed only when its details are shown.
- **Live updates:** after that, the newest file is read every second from where reading last stopped, so new jumps reach the map within about 2 seconds.
- Nothing from the journals is written to disk.

**`VisitedStarsCache.dat`**
- Read when the viewer asks. The format is undocumented and decoded by our own reader; the layout is in `visited.rs`.
- The game's own files are read along with any copy imported in Settings (`imported-VisitedStarsCache.dat`, checked as a cache before it's kept). A system in several counts once, with the most visits and the latest visit.
- Each id64 is looked up in `galaxy.sqlite`. Systems missing from the catalogue (14% for one tested account) are placed at their boxel's centre, accurate to 5–640 ly.

## Where everything lives

| File | Location |
| --- | --- |
| Catalogue, tiles, density maps, `populated.bin`, `poi.json`, `ingest-stats.json` | the data folder (below) |
| `details-cache.sqlite` | `%LOCALAPPDATA%\io.github.stellarcartography.viewer\` |
| `imported-VisitedStarsCache.dat` (only once a copy is imported) | `%LOCALAPPDATA%\io.github.stellarcartography.viewer\` |
| `settings.json` (written via a temporary file and a rename) | `%APPDATA%\io.github.stellarcartography.viewer\` |

The data folder is the first of:
1. `STELLAR_DATA_DIR`;
2. the folder saved in Settings;
3. a `data/` folder holding a build, above the working directory or the executable;
4. `%LOCALAPPDATA%\io.github.stellarcartography.viewer\data`.

The web view reads the data folder through the backend's `galaxy` URL scheme.
That scheme refuses any path that would leave the folder. `galaxy.sqlite` is
opened read-only for search and lookups.

## Refreshing

- **The reminder:** when the catalogue, the populated systems or the points of interest are over a week old, a toast says so, with a Rebuild or Update button. Nothing downloads until it's clicked.
- **When it checks:** a minute after start, then hourly. It reminds at most once a day per dataset, and stays quiet while a build or download runs.
- **Off switch:** Settings → Updates.
- **What it compares:** the catalogue's `built_at`, or the database file's age for builds made before it was recorded, and the `builtAt` of `populated.bin` and `poi.json`.
- **Full downloads, on purpose:** the datasets are always downloaded in full (3.4 GB, 4.7 GB and 0.9 GB), which is fine at once a week. EDSM's 7-day dump and Spansh's 1-day dump would allow incremental updates, but appending to SQLite and inserting into existing tiles isn't worth it at that pace.

## Limits

- **Build memory:** about 2.6 GiB at peak, most of it the 16-byte points (1.5 GiB), the boxel table (0.6 GiB) and the rows' new numbers (0.4 GiB). Going lower means building the octree out of core: spilling points to disk and shuffling them there. That isn't done.
- **Catalogue size:** the packed points allow up to 536M systems. A larger dump stops with an error naming the limit.
