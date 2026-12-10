# StellarCartography    <img src="app/public/favicon.ico">

<img src="docs/images/sc3.png">

Standalone galaxy map viewer for Elite: Dangerous. Intended for personal use, so YMMV


A desktop app (Tauri 2 + three.js) that renders every system in the EDSM
catalogue as a level-of-detail point cloud over a generated galaxy glow, set
against intergalactic space, with your commander's travel history read live
from the game's journal files.
It keeps its own copy of the catalogue, built from EDSM's nightly dump on first
run and rebuilt from Settings whenever you like. That's about 7 GB, which
Windows then compresses to about 3.5 GB on an NTFS drive.

## Layout

| Path | What |
| --- | --- |
| `crates/galaxy-core` | Shared Rust: id64 decoding, octree tile format, journal parser |
| `crates/ingest` | Library + CLI: EDSM dump → `galaxy.sqlite`, `tiles/`, `density.png`; Spansh dump → `populated.bin` (the app runs the same builds) |
| `app/` | Vite + TypeScript + three.js frontend |
| `app/src-tauri` | Tauri backend: serves tiles, system search, journal watcher, settings, catalogue builds |
| `data/` | Generated data (gitignored) |

## Prerequisites (Windows)

- Rust (stable, MSVC toolchain) and the Visual Studio 2022 C++ Build Tools
- Node.js 20+ and pnpm
- WebView2 (ships with Windows 10/11)

## Run the viewer

```bash
cd app
pnpm install
pnpm tauri dev
```

(In Windows PowerShell with the default script policy, use `pnpm.cmd` in place of `pnpm`.)

To debug by hand, run `debug.bat` (or double-click it). It starts the Vite dev
server in a window of its own and a debug build of the app in the current one,
with Rust backtraces on. When the app closes, press R to rebuild and restart it
while the dev server keeps running, or Q to stop both. In the app, Ctrl+Shift+I
opens the WebView2 dev tools (so does right-click → Inspect on a panel; the map
keeps right-click for panning).

A splash covers the window while the map loads in, with a line from Captain
Picard picked at random. It lifts once the opening view is drawn and the quote
has had time to be read; a click or a key press lifts it sooner.

On first run the app offers to **download and build** the catalogue (streams
about 3.4 GB from EDSM, nothing kept but the result; 10–15 minutes, plus
several minutes while Windows compresses it), or to **use an existing build**
folder. Later, Settings →
"Rebuild from EDSM…" refreshes it in the background while the map stays usable.
Once the catalogue, the map layers or the points of interest are over a week
old, a reminder offers to update them (Settings → Updates turns it off). Builds check free disk
space first.

The data folder is chosen in this order:
1. `STELLAR_DATA_DIR`, if set.
2. The folder saved in Settings.
3. A `data/` folder above the working directory or the executable. This is how a development checkout finds the repo's `data/`.
4. The app's own data folder, `%LOCALAPPDATA%\io.github.stellarcartography.viewer\data`.

The journal folder defaults to
`%USERPROFILE%\Saved Games\Frontier Developments\Elite Dangerous`. You can change it
in Settings, or override it with `ED_JOURNAL_DIR`. Settings are saved in
`%APPDATA%\io.github.stellarcartography.viewer\settings.json`.

## Keyboard

The map flies from the keyboard as well as the mouse. Every key can be
changed: press F1 (or Settings → Keyboard → "Change keys…"), click a key, then
press the new one. Esc cancels and Backspace clears it. Each action has two
keys. Giving an action a key another one had takes it from that one, and the
list says so. ↺ puts a row back to its defaults, and "Reset all keys" puts back
every row.

| Action | Keys |
| --- | --- |
| Move forward, back, left, right | W A S D, or the arrow keys |
| Move up, down (galactic north) | R, F, or Page Up, Page Down |
| Orbit left, right, up, down | Q, E, T, G |
| Zoom in, out | Z, X, or =, - |
| Jump to Sol, the whole galaxy, your commander, your home system, your squadron capital | 1 to 5 (C and Home also work for commander and home) |
| Galaxy glow, known systems, travel history, points of interest, plotted route, distant galaxies, galactic regions on/off | Shift+1 to Shift+7 |
| Search | / or Ctrl+F |
| Places open/closed | P |
| System map / galaxy map | M |
| Planet map / system map (on the system map, landable bodies) | B |
| Settings | Ctrl+, |
| The list of keys | F1 or Shift+/ |

Moves keep to the galactic plane whichever way the camera looks, and their
speed scales with how far out you are. Keys work on the physical key, so WASD
stays in the same place on AZERTY and other layouts, and the list names keys
as your layout prints them. Keys do nothing while you type in a box, and only
the Settings and key-list keys work while one of those is open. Changed keys
are saved in settings.json under `keys`.

## Map layers

Layers → **Colour systems by** draws every populated system as a coloured dot
over the stars, which dim to make room:
- **Population**: one blue ramp, log scale from 1 thousand to 10 billion; bigger dots are more populous.
- **Allegiance**, **Government**, **Economy** and **Powerplay power**: up to three
  values in colour at once, everything else grey. Click a legend row to colour or
  grey it; the choice is saved. In the Powerplay layer, Fortified systems are drawn
  bigger and Strongholds biggest.
- **Security** and **Powerplay state**: one hue in steps, lowest darkest. Click a
  legend row to hide or show that level.
- **Minor faction**: find a faction by name to see every system it's in, coloured
  by influence, with the systems it controls drawn bigger.
- **Star class**: each system's main star, hottest to coolest: O, B, A and F in
  blue steps, then G, K, M and brown dwarfs in orange steps, the way the
  classes look in game. Giants count as their letter. Star types off that
  sequence (neutron stars, white dwarfs, black holes, Wolf-Rayet, carbon
  stars, T Tauri and so on) are grey and drawn bigger. Click a legend row to
  hide or show a class; hover a dot for the exact type. Populated-system data
  downloaded before this layer existed has no star types: the layer offers an
  update.

Hovering a dot shows the system and its value; clicking it opens the system's
details. Only three colours are used at a time because, with dots side by side,
more than three hues can't all be told apart by colour-blind viewers.

The layers come from [Spansh](https://spansh.co.uk)'s
`galaxy_populated.json.gz`: the only dump that names each system's controlling
power. EDSM's Powerplay dump lists the powers present without saying which one
controls. The dump is about 4.7 GB. The app streams it, keeps about 17 MB as
`populated.bin` in the data folder, and needs about 5 minutes (mostly download).
The layers panel offers the first download. Settings → "Update from Spansh…"
refreshes it whenever you like (Powerplay moves weekly). Catalogue rebuilds don't
touch it.

## Galactic regions

Layers → **Galactic regions** (Shift+7) draws the galaxy's 42 codex regions
like the galaxy map's atlas in game: their edges as hairlines on the galactic
plane, and each region's name inside it, set like the map's other labels and
the same size at any zoom. Where two would overlap, the region the view is
centred on keeps its name, then the regions with more room. Names draw under
the markers and pins. The edges are smoothed out of the region map's 49 ly
steps, staying within about 50 ly of where the game puts them, and fade out
towards the map's rim and when the view is level with the plane.

The readout in the bottom-left corner names the region the view is centred
on, and a system's details list the region it's in, whether or not the layer
is on. Regions are columns through the plane, so height makes no difference.
They're named from the system's coordinates, as the game does when you jump
in; the journal and codex use the corner of the system's boxel, which can
differ within a boxel's width of an edge.

With the layer on, **Mapping Project names** (ticked unless you untick it)
adds the [Galactic Mapping Project](https://www.edsm.net/en/galactic-mapping)'s
64 names for parts of the galaxy, which explorers drew before the game had
regions of its own: the Abyssal Plain, Mare Desperationis, the Local Bubble
and so on. They're smaller and dimmer than the codex names and give way to
them: each has a few spots along its region and moves to a free one when the
first is taken.

The codex map comes from klightspeed's
[EliteDangerousRegionMap](https://github.com/klightspeed/EliteDangerousRegionMap)
(MIT): a 49 ly grid traced by following the region edges in game. The Mapping
Project's names and outlines come from EDSM's galactic mapping data
(`app/src/data/gmp-regions.json`). Both ship with the app, so there's nothing
to download.

## Points of interest

**Places**, under the search box, is a directory of notable systems, and
Layers → **Points of interest** draws them on the map as markers with name
labels close up:
- **Guardian sites** and **Thargoid sites**: every system where players have
  reported Guardian ruins, structures or beacons, or Thargoid structures,
  spires or barnacles in the codex. Systems known only from things found at
  sites (data logs, barbs) are included when they were reported after the
  codex's first weeks, when entries could be credited far from where they
  were found.
- **Carrier hubs**: systems with 10 or more fleet carriers seen in the last 30
  days, where players gather. Bigger markers mean more carriers.
- **Mysteries**, **outposts and megaships** (DSSA and other support carriers
  included), **nebulae**, **stellar phenomena**, **planets and life**, and
  **sights and history**, from the Galactic Exploration Catalog and EDSM's
  Galactic Mapping Project. **Planetary nebulae** (about 5,900 catalogue
  entries) start hidden.

Each category has its own marker shape, all in one colour, so none depends on
telling colours apart. Click a category to show or hide it, both in the list and
on the map. The list is sorted by distance from your commander, and the filter
matches names, systems and kinds ("guardian structure", "megaship"). The search
box finds places too. Clicking a place or a marker flies there and opens the
system, whose details list the places in it.

The places come from four files EDAstro publishes. Places → Download (or
Settings → Points of interest) streams about 900 MB, almost all of it codex
reports, keeps about 2 MB as `poi.json` in the data folder, and takes a few
minutes. Engineers aren't included: no community dataset publishes them.

## System details

Clicking a star opens a panel with what's known about the system:
- population, government, economy and security;
- Powerplay: the controlling power and its state, control progress and
  reinforcement/undermining, or each power's progress in an unoccupied system;
- minor factions, with influence, states, and any war or election;
- points of interest in the system;
- stations, with type, largest pad, distance and notable services;
- the main star and body count, and your own visits.

Each section says where it came from and how old it is:
- **Your journals** cover the systems you've visited, as they were when you were there.
- **[Spansh](https://spansh.co.uk)'s system API** covers any system and is the default online source.
- **[EDSM](https://www.edsm.net)'s APIs** are the fallback. EDSM has no Powerplay or landing pad data.

Whichever source saw a section last wins. Online answers are cached for an hour
in `%LOCALAPPDATA%\io.github.stellarcartography.viewer\details-cache.sqlite`.
Settings → System details switches the online source, or turns lookups off
(journal only).

The panel sits under the layers on the right. Drag its top bar to move it
anywhere on the map, and double-click the bar to put it back. Where you leave
it is remembered.

## System map

**System map** in a system's details (or M) swaps the galaxy for an orrery
of that system: every star, planet and moon, and the stations, in 3D at
their true distances in light-seconds, where they are now. Moons sit at
their real distance from their planet, so zoom in to tell them apart
(stations are drawn at their body, see below); markers keep their size on
screen, and a body is drawn at its true size once it's that close. Orbits, rings and belts are drawn in their
own planes, tilts included. Planets and moons are coloured by type (rocky,
icy, metal-rich, water and Earth-like worlds, gas giants by class) and lit
from their star, so up close they show their phases; rings are tinted by
type. **Galaxy map**, M or Esc goes back to the galaxy exactly where you
left it; choosing another system does too.

Behind the orrery is the Milky Way as it would look from that part of the
galaxy. Skies come in bands, not one per system: five by distance from the
core (0–5, 5–15, 15–25, 25–35 and 35+ kly), and by how far the core sits
above or below the plane in the sky, in 5° steps up to 30°. The core is in
its real direction. The game doesn't say how a system is turned relative to
the galaxy, so the system map takes the galaxy map's axes, with the galactic
plane along the orrery's. The sky is a generic model galaxy (disc, spiral
arms, bulge, dust lane, stars), drawn by the app the first time a band is
needed, not Elite's own galaxy shape. Opening the map keeps the galaxy map's
heading and a low angle, so the band of the Milky Way is in view; the
readout shows the distance to the core and the band.

Distances are measured from an anchor, the main star to start with. Hover
anything for a line to it and the distance; click something to measure from
it instead; double-click to fly there. The details pane gets two tabs:
**Bodies** lists every body and station with its distance from the anchor,
either as the system's tree (**Orbit**, stations under their body,
settlements folded) or nearest first (**Distance**), and works the same way
as the map (hover, click, double-click; or Tab to a row, where Enter
measures from it and Shift+Enter flies there), and says at the bottom where
the bodies came from and how old they are; **Details** is the usual panel.
Layers → **Fleet carriers** shows them on the map and in the list (off to
start with: busy systems have hundreds). Positions are brought up to date
every minute.

No source gives station orbits, so a station is drawn with its body and its
distances are the body's, marked "≈". Surface ports and settlements are on
their body. For orbital stations the map takes the body whose distance from
the arrival star matches the station's, using EDSM's word on which body it
orbits to settle close calls (a planet or one of its moons); the hover label
says when the body was inferred.

The bodies come from [Spansh](https://spansh.co.uk)'s per-system dump, with
EDSM's bodies list as the fallback, following Settings → System details (and
nothing when online lookups are off). EDSM doesn't say where along its orbit
each body is, so a map from EDSM alone is marked approximate; so are bodies
Spansh only has from scans older than the game's reporting of it, drawn at
the closest point of their orbit and marked "≈". Answers are
cached for an hour with the system details, without the dump's market
listings. The game doesn't publish how its orbital elements combine; the
conventions here (all angles negated, each body's moons in its own tilted
frame, circumbinary orbits in the binary's plane) follow
[sdangit/orrery](https://github.com/sdangit/orrery)'s research. Checked
against Spansh's recorded arrival distances across 11 systems and 261
bodies, the worst was 0.028 ls out; the tests hold five of those systems to
within 0.05 ls.

## Planet map

From the system map, a landable planet or moon opens as a globe: **Planet
map** in the details pane (for the anchor, or the body a surface station
stands on), the small globe button on its row in the Bodies list, or B.
Stars, gas giants and other bodies you can't land on don't offer it; a body
the sources don't mark landable but that has a surface station, or that
you're on, offers it all the same.
**System map**, B or Esc goes back to the system map as you left it; Esc
again goes on to the galaxy, and M goes straight there.

The globe takes the body's colour from its type, as on the system map, and
is lit from over your shoulder: the game doesn't say how far a body has
turned, so there's no day and night side. A grid runs every 30° (the
equator and the 0° meridian brighter; dark on pale icy bodies) with N and S
at the poles, and any rings lie in the equator's plane at their true size.
There's no geography yet, no terrain or craters. Surface facilities sit at their
latitude and longitude, as squares for ports and outposts, smaller squares
for settlements and an outlined square for construction sites; the label and
the list name the kind. What's on the far side is hidden and can't be
picked.

Distances and bearings are measured over the surface from an anchor, as the
game's compass reads them: 0° north, 90° east. Hover a facility for its
kind, the great-circle distance and bearing from the anchor and its
coordinates (as the HUD shows them), with the arc drawn over the surface;
click one to measure from it; double-click to turn the globe to face it.
Distances use the body's radius from Spansh or EDSM, or the game's while
you're on the body; with neither, there are no distances ("radius unknown").

When the game says you're on or over that body (`Status.json` in the journal
folder), you're on the globe as the commander pin, with an arrow for your
heading, and the anchor to start with; the list says whether you're landed,
in the SRV, on foot or flying, and at what height. The position follows you
live, once a second at most. Once the game has closed, the pin stays where
you were, "last seen" at that time; after a jump it goes.

The Bodies tab lists the planet: you first, then **Surface** (every
facility, nearest the anchor first, with distance and bearing; those with no
known coordinates at the end) and **In orbit** (the stations the system map
puts round this body, with how they were placed). Stations in orbit are
listed, not drawn. Layers → **Fleet carriers** governs carriers in that
list. The same keys work as in the system map's list.

Coordinates come with the system map's answer: Spansh's dump gives them for
surface ports and settlements, and EDSM's station list fills any gaps. No
new request is made.

## Jump buttons

Home and Squadron, under the search box (keys 4 and 5), fly to systems you
choose in Settings → Jump buttons: type a name and pick it from the list. Each
button shows once it has a system; Clear hides it again. The choice is saved
in settings.json under `homeSystem` and `squadronSystem`. Both systems get a
lilac pin on the map (a house for home, a shield for the squadron).

## Build the galaxy data from the command line

The same build is available as a CLI, from the repository root:

```bash
cargo run --release -p ingest -- --out data
```

For a quick development dataset, `--limit 2000000` stops after the first 2M
records. `--sphere x,y,z,radius` keeps only systems inside a sphere, and
`--input file.json.gz` reads a local copy instead of downloading. On Windows
the finished catalogue is compressed with LZX (NTFS only); `--no-compress`
skips that.

`--populated` builds `populated.bin` for the map layers from Spansh instead
(`--input` and `--limit` work there too):

```bash
cargo run --release -p ingest -- --populated --out data
```

`--poi` builds `poi.json` for the points of interest from EDAstro. With
`--input folder`, it reads local copies named `gec.json`, `edsmPOI.csv`,
`fleetcarriers.csv` and `codex-data.csv`:

```bash
cargo run --release -p ingest -- --poi --out data
```

`--maps` redraws `density.png` and `coverage.png` from the `galaxy.sqlite`
already in `--out`, without downloading anything (about a minute):

```bash
cargo run --release -p ingest -- --maps --out data
```

## Installer

```bash
cd app
pnpm tauri build
```

This produces an unsigned per-user installer at
`target/release/bundle/nsis/StellarCartography_<version>_x64-setup.exe`. The
installed app won't find the repo's `data/` by itself: on first run, choose
"Already built? → Choose folder…" and pick the repository (or its `data` folder).

## Tests

GitHub Actions ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs on
Windows for every push and pull request: a frozen-lockfile install, a
typecheck and build of the frontend, then clippy and the Rust tests. Pushes to
`main` and version tags also build the installer and attach it to the run as
an artifact (kept 14 days); for any other branch, start the workflow from the
Actions tab with "Run workflow". A version tag's run also drafts its GitHub
release (see Releases).

The same pipeline runs locally with

```bash
scripts\ci.cmd
```

Add `--installer` to also build the Windows installer (`pnpm tauri build`);
the setup exe lands in `target\release\bundle\nsis\`.

Individual checks:

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
pnpm --dir app typecheck
```

## Releases

1. Set the version in `Cargo.toml`, `app/package.json` and
   `app/src-tauri/tauri.conf.json` (and let Cargo update `Cargo.lock`), date
   the changelog's section, and write the release notes as
   `docs/releases/<version>.md`.
2. Commit that as "Release <version>" on `main`, tag it `v<version>`, and push
   both.
3. The tag's workflow run tests the tag, builds the installer and drafts a
   GitHub release titled for the version, with the notes and the installer
   attached. Look it over on GitHub and publish it.

For a tag pushed before the workflow drafted releases, run it from the
Actions tab with "release" set to the tag.

## Data and credits

- System catalogue: [EDSM](https://www.edsm.net) nightly dump `systemsWithCoordinates.json.gz`.
- System details: [Spansh](https://spansh.co.uk) and [EDSM](https://www.edsm.net) APIs, looked up per system on demand.
- System map: Spansh's per-system dump and EDSM's bodies and stations APIs, looked up per system on demand. The orbit conventions follow the research in [sdangit/orrery](https://github.com/sdangit/orrery) (MIT).
- Planet map: surface facilities' coordinates from Spansh's per-system dump, gaps filled from EDSM's station list; the commander's position from the game's `Status.json`.
- Map layers: [Spansh](https://spansh.co.uk) dump `galaxy_populated.json.gz`.
- Points of interest: [EDAstro](https://edastro.com)'s Galactic Exploration
  Catalog, its copy of EDSM's Galactic Mapping Project, its fleet carrier list
  and its codex reports, all gathered by players.
- Galactic regions: klightspeed's
  [EliteDangerousRegionMap](https://github.com/klightspeed/EliteDangerousRegionMap),
  MIT licensed (see `app/src/data/region-map.LICENSE`), and the
  [Galactic Mapping Project](https://www.edsm.net/en/galactic-mapping)'s region
  names and outlines from EDSM, drawn by the project's explorers.
- The galaxy glow ray-marches a density map built from id64 boxel indices. The
  idea comes from [spansh/elite-galaxy-map](https://github.com/spansh/elite-galaxy-map);
  the shader and data here are our own.
- The intergalactic sky is generated: a fixed-seed sky of distant galaxies
  in clusters and filaments, with no foreground stars. Andromeda, Triangulum
  and the Magellanic Clouds are placed from their published positions and
  distances.
- Elite: Dangerous is © Frontier Developments plc. This project is not
  affiliated with or endorsed by Frontier.
