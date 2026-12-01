# System map: design

Date: 2026-11-30. Status: approved 2026-11-30; orbit conventions verified 2026-12-01.

## Intent

The app has a galaxy map. Elite: Dangerous gives the player a galaxy map and a
system map; this adds the second. A **System map** button in the selected
system's details switches the main view to an orrery of that system: every
star, planet, moon and station, at true distances, where they are now.

The point is manoeuvring: seeing where bodies and stations are relative to
one another and how far apart, so a trip between them can be pictured before
flying it. Distances are measured from whatever you pick, starting with the
system's main star.

## Goals

- One click from a system's details to its system map, and one back to the
  galaxy exactly where you left it.
- True distances, in light-seconds, in 3D: orbit inclinations kept, since a
  moon well above the plane is a different trip from one in it.
- Bodies placed where they are now, computed from their orbits.
- Every station placed with the body it orbits or stands on.
- Pick an anchor (the main star until you pick); hovering anything else shows
  a line to it and the distance.
- A list of every body and station in the pane, with each one's distance
  from the anchor, working hand in hand with the map.
- Light on the GPU: the app runs next to the game.

## Non-goals

- No time controls (scrubbing or speeding up orbits). Orbits take days; the
  picture barely moves in a session.
- No true station orbits. No source gives them; a station is drawn with its
  body and distances to it are the body's (see Stations).
- No commander position in the system (the journal's drop-out, docking and
  approach events). Possible later; not now.
- No route or travel-time estimates.
- No journal Scan events as a data source. With online lookups switched off
  the system map has nothing to draw, and says so.
- Body details beyond what the hover label needs (materials, signals,
  atmospheres) stay out.

## Anti-goals

- Scaling distances (log or schematic) to make things fit. If the distances
  aren't true, the feature has failed whatever it looks like.
- Presenting a guess as data. Inferred station placement and approximate
  positions are marked as such.
- Slowing the galaxy map, or holding the GPU at full rate while nothing moves.

## What was checked

Spansh (`/api/system/{id64}`, used for details today) lists bodies without
orbits. The data is elsewhere:

- **Spansh dump**, `https://spansh.co.uk/api/dump/{id64}`, camelCase, wrapped
  in `{"system": {...}}`. Every body has `bodyId`, `parents`
  (`[{"Planet": 3}, {"Star": 0}]`, nearest first; `"Null"` is a barycentre),
  `semiMajorAxis` (AU), `orbitalEccentricity`, `orbitalInclination`,
  `argOfPeriapsis`, `ascendingNode`, `meanAnomaly` (degrees),
  `orbitalPeriod` (days, negative for retrograde, e.g. Triton), and
  `timestamps.meanAnomaly`: the time the mean anomaly is for. Barycentres are
  listed as bodies of type `Barycentre` with their own orbits. Stars have
  `solarRadius` and `belts`; planets `radius` (km) and `rings`; ring and
  belt radii are in metres. `mainStar: true` marks the main star.
  `distanceToArrival` (ls) comes with `timestamps.distanceToArrival`.
  Surface ports and settlements are listed under their body with latitude
  and longitude. Orbital stations, megaships and fleet carriers are listed at
  system level with only `distanceToArrival` and `updateTime`: **the dump
  doesn't say which body they orbit.**
- Sizes: Sol 1.9 MB as JSON (288 KB gzipped on the wire), Colonia 2.6 MB,
  HIP 49987 2.9 MB, an unvisited single-star system under 1 KB. Nearly all
  of it is market, outfitting and shipyard listings; without them the
  largest seen was 198 KB (Colonia, 171 fleet carriers).
- **EDSM**, `api-system-v1/bodies`: the same orbital elements except
  `meanAnomaly` and `ascendingNode`, and no barycentre entries (parents still
  name them). Radii in km, ring radii in km, `updateTime` as
  `2026-11-28 10:52:12`. `api-system-v1/stations` gives each station's
  `body` (`{"id", "name"}`) when EDSM knows it: Daedalus → Earth, Burnell
  Station → Ariel; megaships have none. The `id` is EDSM's own record id, not
  the game's `bodyId`, so stations are matched to bodies by name.
- EDSM bodies also carry `axialTilt`; without `meanAnomaly` and
  `ascendingNode` its positions can only be approximate.

## Approaches considered

Data had one sensible route: fetch per system on demand, as details do. The
whole-galaxy Spansh dump is 125 GB compressed.

For drawing, two were real:

- **A. A second mode of the existing 3D view** (chosen). One canvas and one
  WebGL context switch between the galaxy and the system map. Reuses the
  render loop with its idle rate, keyboard flight, CPU picking
  (`renderer/pick.ts`) and the DOM label layer. The galaxy camera is parked
  and restored exactly. Cost: `renderer/view.ts` gains a mode, and depth must
  cover about 1 to 1,000,000 ls.
- **B. A separate canvas for the system map.** Leaves the galaxy view
  untouched, but a second WebGL context costs GPU memory beside the game,
  keyboard and pointer handling has to be duplicated or shared, and WebView2
  is more prone to losing one of two contexts.

Dropped: a flat top-down 2D map (loses inclination, which manoeuvring needs);
drawing the system inside the galaxy scene at its coordinates (light-years
and light-seconds differ by about 3 × 10⁷, past float precision).

The user chose A.

## Design

### Data: backend

A new command, `system_map(id64, name, refresh)`, separate from
`system_details` so opening a system's details doesn't download its bodies.
It's called when the System map button is pressed, by the pane's ↻ while
the system map is shown (with `refresh`, alongside the details), and by the
periodic position update (below, served from the cache).

Lookup follows Settings → System details → source:

- **Spansh first** (the default): the Spansh dump for bodies and stations,
  plus EDSM's station list for which body each station orbits. If the dump
  fails or has no record, fall back to EDSM bodies and stations.
- **EDSM first**: EDSM bodies and stations; Spansh's dump if EDSM fails or
  has no record.
- **Off**: no requests; the map says lookups are off and points to Settings.

Caching reuses the details cache (`details-cache.sqlite`, table `remote`)
with its own keys so entries don't collide with the details answers (for
example key `bodies:{id64}` under source `spansh`, and EDSM's bodies and
stations stored together as one JSON object, as `EdsmBody` does for
details). The Spansh dump is stripped before it's stored: drop `market`,
`outfitting` and `shipyard` from every station, and body fields the map
doesn't use (`materials`, `signals`, compositions). Same freshness (an
hour), the same stale-copy fallback and the same `RemoteStatus` reporting
as details. Shared HTTP client and throttle (`Online::get`).

Parsing and maths live in `galaxy-core` (a new module, e.g.
`galaxy_core::orrery`), so they're unit-tested in Rust. The TypeScript side
only draws. The model, in light-seconds and seconds throughout:

- **Body**: `bodyId`, name, kind (star, planet, barycentre), subtype,
  `mainStar`, parent chain, radius (ls), rings/belts (inner and outer radius
  in ls, name, type), landable, `distanceToArrival`.
- **Orbit** (when known): semi-major axis, eccentricity, inclination,
  argument of periapsis, ascending node, mean anomaly and its epoch, period.
- **Station**: name, kind (readable, via `details::station_kind`), largest
  pad, MarketID, `distanceToArrival`, the body it belongs to, how that was
  found (`surface`, `edsm`, `inferred`, or none), and whether it's a fleet
  carrier.

The command returns, for a given time (now):

- each body's **position** in the system frame;
- each orbit as a drawable **ellipse**: centre, and the two semi-axis vectors
  `u`, `v`, so a point on it is `centre + u·cos θ + v·sin θ`. The centre
  moves with the parent's current position;
- each station's position (its body's), and the flags above;
- whether the positions are **approximate** (see EDSM below), and the
  remote statuses.

**Orbit conventions (verified).** The game doesn't publish them. The rules
below come from the research in [sdangit/orrery](https://github.com/sdangit/orrery)
(MIT; `docs/research/galactic-frame-followup.md`), re-derived here, not
copied, and checked against Spansh's dated `distanceToArrival` on 11 systems
(Sol, HIP 49987, Shinrarta Dezhra, Colonia, LHS 3558, Deciat, Achenar, Alpha
Centauri, Maia, Sagittarius A*, Merope): 261 bodies, worst error 0.028 ls
(Proxima Centauri), most under 0.002 ls. The plain textbook formula, by
contrast, is off by up to 3% on moons and 20% in binary systems.

- **Tree.** Each body's parent is the first entry of its `parents`. Spansh
  lists barycentres with empty `parents`; a barycentre's parent is the entry
  after it in any child's `parents`. The root (usually barycentre 0, often
  not listed; or a lone main star) has no orbit and sits at the origin.
- **Orbital basis** of a body, from its raw angles in degrees, all negated:
  `B = Rz(−Ω) · Rx(−i) · Rz(−ω)`, Ω the ascending node, i the inclination,
  ω the argument of periapsis.
- **Offset from the parent**: `F · B · [a(cos E − e), a·√(1−e²)·sin E, 0]`,
  where E solves Kepler's equation for `M = M0 + 360° · (t − epoch) / P`
  (P signed: negative runs backwards; epoch `timestamps.meanAnomaly`), and F
  is the frame inherited from the parent (below). 1 AU = 499.004784 ls.
- **Inherited frame**: a child of body n gets
  `F_child = F_n · B_n · Rx(−axialTilt_n)` (axial tilt in radians as given;
  0 for barycentres). The orbit-less root passes on the identity, whatever
  its tilt.
- **Binary rule**: when a body's parent is a barycentre, look among that
  barycentre's children that are stars or barycentres for pairs (at least
  one a star) with the same period (within 1e-6 relative), eccentricity
  (within 1e-5), inclination and node (within 0.001°), and periapses 180°
  apart (within 0.001°). If there is exactly one such pair and the body
  isn't in it, multiply its frame by the basis B of the pair's lower-`bodyId`
  member before applying its offset (and before passing the frame on).
- Both the inherited frame and the binary rule are needed: without the
  rule, HIP 49987 and Shinrarta Dezhra are off by hundreds of ls; without
  the axial tilt, moons are off by up to 18 ls.
- Distances can't fix a global rotation or mirror image, so the map's "up"
  is the root's frame; that's enough for relative positions.

**Verification, required.** A Rust test runs the same comparison on
fixtures trimmed from Spansh dumps (at least Sol, HIP 49987, Shinrarta
Dezhra, Colonia and Maia): every body's computed distance from the main
star at its `timestamps.distanceToArrival` must be within 0.05 ls of
`distanceToArrival`, and the test reports the worst.

**EDSM fallback.** EDSM has no mean anomaly, ascending node or barycentre
entries. Bodies are placed at periapsis with the node at 0°, and a
barycentre it names but doesn't list sits at its parent's position. The
answer is flagged approximate and the map says so ("Positions approximate:
EDSM has no orbital positions").

**Bodies without orbits** (a body only partly scanned): placed on the plane
at their `distanceToArrival` from the main star, at a fixed angle, and
flagged; drawn hollow, with "position unknown" in their hover label. A
system with only its main star shows that star and "No other bodies
recorded".

### Stations

- **Surface ports and settlements**: on their body (from the Spansh dump's
  nesting, or EDSM's `body`).
- **Orbital stations and megaships**: compute every body's distance from
  the main star at the station's `updateTime`; the candidates are the bodies
  within 5 ls of the station's `distanceToArrival`. If EDSM names a body for
  the station and it is a candidate, use it (`edsm`); otherwise the nearest
  match (`inferred`). EDSM's link alone is not trusted: in Sol it puts
  Daedalus at Earth while Spansh's fresh distance (171.9 ls) puts it at
  Mercury. A station with no distance uses EDSM's body if there is one, and
  is otherwise drawn at the main star, marked "position unknown". A station is drawn with its body. No source gives
  station orbits, so it's placed at its body and offset a few pixels on
  screen to keep it clickable. Distances to and from it are its body's and
  are shown with "≈" and "at <body>".
- Inferred placements say so in the hover label ("near Earth, inferred from
  distance").
- **Fleet carriers**: placed the same way; hidden by default (a toggle, see
  UI).

### Drawing: frontend

`View` gets a mode: galaxy or system. In system mode it renders the system
scene straight to the canvas: no tone mapping, glow or star targets, so it's
cheaper than the galaxy. The galaxy camera position, target, near and far
are saved on entry and restored on exit. The idle frame rate rules are
unchanged; positions update every 60 seconds (one `system_map` call served
from the cache, then `view.wake()`).

- **Units and depth**: world units are light-seconds. Don't turn on
  `logarithmicDepthBuffer` for the shared renderer (the galaxy's shaders
  don't support it); set near and far from the camera distance each frame.
  Keep the scene centred on the orbit target (shift positions by it), so
  float precision holds close to bodies hundreds of thousands of ls out.
- **Markers**: fixed size on screen, so everything stays visible at true
  distances. Stars coloured by class, with the star-class layer's colours and
  classing (`overlays.ts`: `starClass`, `STAR_SEQUENCE`); planets and moons one muted colour,
  slightly smaller for moons; stations as small squares (the pad-letter
  colours aren't needed). Once a body's true radius is bigger on screen than
  its marker, draw it at true size.
- **Orbits**: hairline ellipses from the backend's `centre/u/v`, in the line
  colour of the design system; an orbit fades out when it's only a few
  pixels across, so a planet's moons don't smear at system scale.
- **Rings and belts**: translucent bands in the equatorial plane of the body
  they belong to: the frame its children inherit (see Orbit conventions),
  which includes its axial tilt.
- **Labels**: names as DOM labels in the existing label layer, like the
  galaxy's region and marker labels. They never overlap: stars first, then
  planets, then moons, then stations; ones that lose are hidden until zooming
  makes room.
- **Picking**: CPU projection as `renderer/pick.ts` does, over bodies and
  visible stations.

### Body and station list

The pane's **Bodies** tab, while the system map is shown:

```
 SOL                          [Galaxy map] ↻ ×
 Bodies | Details          Orbit | Distance
 ─────────────────────────────────────────────
 ◎ Sol            G star            anchor
   ○ Mercury      Metal-rich      193.4 ls
       ▣ Walz Depot   outpost  M    193.4 ls
       Settlements (6)  ▸
   ○ Earth        Earth-like      499.1 ls
       ▣ Abraham Lincoln  Orbis L  ≈ 499.1 ls
     ○ Moon       Rocky           500.2 ls
 ...
```

- **Orbit** order (default): a tree in the order the bodies orbit (by
  `bodyId`), stars at the top level, moons under their planet, stations
  under the body they belong to. Barycentres get no row; their members sit
  at the barycentre's level. Settlements are folded into "Settlements (n)"
  under their body, opened with a click. Fleet carriers appear only with
  the Fleet carriers checkbox on, under their body like other stations.
- **Distance** order: one flat list, nearest to the anchor first; each row
  then says what it orbits ("Earth · Moon") instead of being indented.
- Each row: a glyph matching the map's marker, the name shortened the way
  the game does ("Sol A 1 a" in system "Sol" shows as "A 1 a"; full name on
  hover), the subtype or station type, the largest pad for stations, and
  the distance from the anchor in the units the map uses, with "≈" for
  stations. Bodies without an orbit and inferred stations carry the same
  marks as on the map.
- The anchor's row is highlighted and reads "anchor".
- **Click** a row: it becomes the anchor. **Double-click**: the camera flies
  to it. **Hover** a row: the object is highlighted on the map and the
  anchor line drawn to it, as hovering the map does.
- Clicking or hovering on the map highlights its row and scrolls it into
  view.
- Distances update with the 60-second position update and whenever the
  anchor changes; the order chosen stays for the session.
- While the bodies load or fail, the tab shows the same message as the map.

### Interaction

- The details pane's header gets a **System map** button beside ↻ and ×
  while the galaxy is shown; it reads **Galaxy map** while the system map is
  shown. While the system map is shown, the pane has two tabs under its
  header: **Bodies** (shown on entry) and **Details** (the details as now).
- Entering: the camera frames the whole system from above at an angle;
  while the bodies load, the map shows the main star's name and "Loading
  bodies…"; on failure, the error and "Try again", as details do.
- **Anchor**: the main star to start with, marked with a ring. Click a body
  or station to make it the anchor. Hovering anything else draws a line from
  the anchor to it with the distance at its middle, and the hover label
  gives the name, type and distance ("Abraham Lincoln · Orbis starport ·
  ≈ 507 ls from Sol · at Earth"). Distances ≥ 1 ls in ls (two decimals
  under 10), under 1 ls in km.
- **Double-click** flies the camera to the object, as the galaxy does with a
  selection.
- The bottom-left readout shows the anchor, the range in ls, and
  "positions as of <time>".
- **Leaving**: the Galaxy map button, Esc (Esc leaves the system map first;
  a second Esc closes the details as now), or a new key, **M** by default,
  that toggles the map for the selected system (added to `keys.ts`, group
  "Panels", changeable like the rest).
- Choosing another system (search, places, jump buttons 1 to 5) leaves the
  system map and goes to the galaxy as now. Opening that system's map is
  one more click.
- Keyboard flight works the same in the system map, along the system's
  orbital plane.
- The Layers panel, while the system map is shown, hides the galaxy layers
  and shows one checkbox, **Fleet carriers** (off by default, saved in view
  settings). Shift+1 to Shift+7 still switch the galaxy layers, unseen until
  you go back.

## Constraints

- Tauri 2, three.js 0.186, TypeScript; Rust workspace with `galaxy-core`,
  `ingest`, the Tauri backend. No TypeScript test runner: logic worth
  testing goes in Rust.
- CI (Windows): frozen-lockfile install, typecheck and build, clippy with
  `-D warnings`, Rust tests.
- README credits sdangit/orrery's research for the orbit conventions, in
  "Data and credits".
- Requests follow the existing etiquette: the shared user agent, 250 ms gap
  per site, one-hour cache.
- The design system in `style.css` (LCARS frame, Elite hairlines) governs the
  button and readouts; colour is never the only cue for a category (shape
  and label carry it too), as in the rest of the map.
- README (a "System map" section after "System details", the new key in the
  keyboard table) and CHANGELOG (an "Unreleased" entry) are updated.

## Left to the builder

- Module and type names; where the mode switch sits inside `View`.
- Fixture systems beyond Sol and HIP 49987, trimmed from live answers as the
  existing tests do.
- Exact marker sizes, label spacing, fade thresholds and the framing on
  entry; the list's spacing and glyphs within the design system.
- How the 60-second update avoids rebuilding geometry that hasn't changed.
