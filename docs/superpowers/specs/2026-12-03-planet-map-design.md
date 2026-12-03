# Planet map: design

Date: 2026-12-03. Status: approved 2026-12-03.

## Intent

The system map shows where bodies and stations are relative to one
another. One level down, a planet map shows one planet or moon as a globe
with its surface facilities (ports, outposts, settlements, construction
sites) where they stand, so the player can see how they are spread out and
how far apart they are before landing. The stations orbiting the body are
listed beside it. When the commander is on or over that body, they are on
the globe too, and distances can be measured from them.

Geography (terrain, craters, textures) is out of scope for now: the planet
is a plain sphere with a latitude/longitude grid.

## Goals

- From the system map, one step into any planet or moon's map, and one step
  back to the system map as it was.
- Every surface facility drawn at its latitude and longitude.
- Surface distances: pick an anchor and hover anything else for the
  great-circle distance in km, with the arc drawn on the globe.
- The commander on the globe, live, when they are on or near the body.
- The stations in orbit of the body as a plain list.
- Light on the GPU: the app runs next to the game.

## Non-goals

- No geography: no terrain, textures, heightmaps, craters or elevation.
- No day and night, no sun direction, no rotation phase.
- No positions for stations in orbit. No source gives them; they're a list,
  not drawn.
- No surface points of interest other than stations (biological and
  geological signals, crash sites, Guardian or Thargoid sites): no source
  gives their coordinates.
- No surface route planning, bookmarks, or travel-time estimates.
- No other commanders (friends, wing) on the globe.
- No commander position on the system map (still a non-goal there).

## Anti-goals

- Drawing stations in orbit at a made-up altitude or place. A guess shown
  as a position is a failure, as on the system map.
- Distances or bearings that disagree with the game's own (a mirrored globe,
  the wrong radius). If a player can't trust "412 km, bearing 213°" against
  the ship's compass, the feature has failed whatever it looks like.
- Slowing the galaxy or system maps, or holding the GPU at full rate while
  nothing moves.

## What was checked

Checked live on 2026-12-03:

- **Spansh dump** (`/api/dump/{id64}`, already fetched and cached by the
  system map): every surface station nested under a body has `latitude` and
  `longitude` (decimal degrees, signed). Sol 57 of 57, Colonia 64 of 64,
  Shinrarta Dezhra 51 of 51, HIP 49987 17 of 18 (the gap a Planetary
  Outpost). Types seen: `Planetary Port`, `Planetary Outpost`, `Settlement`,
  and none at all (11 of 18 in HIP 49987). At most 8 on one body in these
  systems.
- **EDSM** `api-system-v1/stations`: each station's `body` carries
  `latitude` and `longitude` beside `id` and `name` (Furukawa Enterprise,
  Mercury: −7.70397, −73.2029, matching Spansh). **EDSM gives coordinates
  for orbital stations too** (Daedalus at Earth: −82.8004, −22.5624); they
  mean nothing usable and are ignored.
- **The cache drops them.** `orrery::spansh::slim` keeps only the fields
  `RawStation` declares, and latitude and longitude aren't among them, so
  dumps cached by the system map today have none. The test fixtures were
  slimmed the same way. EDSM's station answer is cached whole
  (`map-stations:` keys), coordinates included.
- **Radius**: Spansh and EDSM give planets' `radius` in km; the model has it
  as `radius_ls`. The game's `Status.json` gives `PlanetRadius` in metres
  while the commander is near a body.
- **Commander position**: the game writes `Status.json` in the journal
  folder whenever the ship's status changes. While near a body (orbital
  cruise, glide, flight, landed, in the SRV or on foot) it carries
  `Latitude`, `Longitude`, `Altitude` (m), `Heading` (degrees),
  `BodyName` and `PlanetRadius`, with the `HasLatLong` flag (Flags bit 21)
  set. `Landed` is Flags bit 1, `InSRV` Flags bit 26, `OnFoot` Flags2
  bit 0. It has no system address; the journal's latest arrival says which
  system the commander is in. The app reads neither `Status.json` nor any
  surface event today.
- **Coordinate convention**: latitude positive north, longitude positive
  east, on a sphere. Third-party surface navigation tools compute bearings
  with the standard great-circle formulas from the game's own coordinates
  and match the in-game compass. The builder confirms this in the game
  before release (see Verification).

## Approaches considered

- **A. A globe as a sub-view of the system map** (chosen). The system map
  gains a planet mode: a unit sphere with a grid, facilities on it, the
  camera orbiting it. Reuses the system map's patterns (fixed-size markers,
  DOM labels with priorities, CPU picking, anchor and hover line, the
  Bodies tab), the view's camera parking, and the data already loaded.
- **B. Surface markers on the system map's own body**, shown when zoomed in
  far enough to see it at true size. Cheapest, and continuous, but the
  planet's labels compete with the system's, the surface sits thousands of
  ls from the scene origin in a light-second scene, and the system map's
  on-screen station offsets clash with markers on a surface. The globe
  gets buried in a mode built for another scale.
- **C. A flat latitude/longitude map** (equirectangular), with no far side
  to rotate round. Shows everything at once, but stretches the poles,
  splits the map at ±180°, and draws great-circle arcs as curves that are
  hard to read as straight-line courses. The system map is 3D; a flat
  planet would be the odd one out.

The user agreed to A. Dropping C over A is the designer's call; the user
can reverse it.

## Design

### Data: backend

- `orrery::spansh::RawStation` gains `latitude` and `longitude`, so `slim`
  keeps them. The Spansh dump's cache key moves from `bodies:{id64}` to
  `bodies2:{id64}` (and `bodies2:name:…`), so copies cached without
  coordinates aren't served, not even as stale copies offline.
- The EDSM parser reads `body.latitude` and `body.longitude`, for surface
  stations only (those `on_surface` already picks out).
- `StationRec` and `MapStation` gain `latitude` and `longitude` as
  `Option<f64>`, set only for surface stations (link `surface`). When the
  Spansh dump lacks them for a surface station and EDSM's station list has
  them for the same station (matched by MarketID, else name), EDSM's are
  used. A surface station with neither is listed as "location unknown" and
  not drawn.
- `MapBody` already carries `radius_ls`; the frontend converts it to km.
- Fixtures: re-trim at least Sol and Colonia from fresh dumps so the tests
  see coordinates, keeping the 0.05 ls orbit check passing. A test checks
  that every surface station in the Sol fixture has coordinates after
  parsing and that EDSM coordinates on an orbital station (Daedalus) are
  dropped.
- No new request: the planet map is drawn from the `SystemMap` the system
  map already holds.

### Commander position: backend

- A new `galaxy_core::status` module parses `Status.json` into
  `SurfacePosition { timestamp, body, latitude, longitude, altitude_m,
  heading, planet_radius_m, state }`, where `state` is `landed`, `srv`,
  `foot` or `flying`, from the flags. No `Latitude`, `Longitude` or
  `BodyName`: no position. The `HasLatLong` flag isn't required: on foot
  the game may leave the ship's flags clear while still giving
  coordinates. Unit-tested on sample files.
- **Whose and where**, decided in Rust so it's tested: `Status.json`
  belongs to whoever is playing, the journal's current commander (the
  reader's latest `Commander` event). The position is given that
  commander's FID, name and system id64 from their latest arrival
  (`FSDJump`, `CarrierJump`, `Location`), and dropped when that arrival is
  newer than the position (they've jumped since).
- **After the game closes** the file keeps its last position. The journal
  reader also notes `Shutdown`; once a `Shutdown` is newer than the
  position, it's flagged `live: false`, and shown as "last seen 18:42", not
  hidden: a commander who logged off on the surface is still there. (A
  crashed game writes no `Shutdown`; the position then stays live until
  the next login. Accepted.)
- The journal watcher, which already polls once a second, also reads
  `Status.json` from the journal folder (a file of under 1 KB) and emits
  `commander-surface` with the position, or `null`, whenever it changes.
- A command, `commander_surface()`, returns the latest for opening the
  planet map.
- The frontend shows it when the id64 is the system on show and
  `BodyName` matches the planet's name (case-insensitive).

### Surface maths: frontend

The globe works in latitude and longitude; the system map's light-second
positions aren't used here.

- **Position on the globe**: unit vector
  `(cos φ · sin λ, sin φ, cos φ · cos λ)` for latitude φ and longitude λ:
  north is +Y, and longitude increases to the right seen from outside, as
  east does.
- **Distance**: haversine, `R · 2 · asin(√(sin²(Δφ/2) + cos φ₁ · cos φ₂ ·
  sin²(Δλ/2)))`, with R the body's radius from the source, or
  `PlanetRadius` from `Status.json` when the source has none. No radius: no
  distances ("radius unknown").
- **Bearing** (designer's call, beside the distance): the initial
  great-circle bearing from the anchor,
  `atan2(sin Δλ · cos φ₂, cos φ₁ · sin φ₂ − sin φ₁ · cos φ₂ · cos Δλ)`,
  as 0–359°, which is what the game's compass reads.
- **Format**: distances in km (`412 km`, `1,240 km`; one decimal under
  10 km, metres under 1 km); bearings `213°`; coordinates as the game's HUD
  shows them, signed decimals (`−50.5409, −41.7654`).
- The project has no TypeScript test runner. These formulas live in one
  small module (e.g. `ui/planet-format.ts`) and are checked against
  hand-worked values during the build (see Verification).

### Drawing: frontend

- **View**: a third mode, `planet`. Entering parks the system-map camera
  (position, target, near, far, distance limits) as `enterSystem` parks the
  galaxy's; leaving restores it exactly. The planet scene is drawn alone
  straight onto the canvas, like the system scene. World units are planet
  radii: the sphere has radius 1, so precision isn't an issue.
- **Camera**: orbit controls round the centre, zoom limited from just above
  the surface to a few radii out, north up (no roll). Keyboard flight's
  orbit and zoom keys work; there's nowhere to fly to, so the move keys
  orbit too (A/D round, W/S and R/F up and down).
  On entry the camera looks at the commander if they're on the globe,
  otherwise the facilities' average direction, otherwise latitude 0,
  longitude 0, from about 3 radii out.
- **Globe**: an unlit sphere in the planet colour the system map uses for
  the body (`bodyColour`), a hairline grid every 30° in the line colour of
  the design system, the equator and the 0° meridian a little brighter, and
  the poles marked N and S.
- **Markers**: fixed size on screen, like the system map's. Ports and
  outposts as squares (as stations are on the system map), settlements as
  smaller squares, construction sites as an outlined square, facilities
  without a type as settlements; the label and the list name the kind,
  so shape and text carry it, never colour alone. The commander as the
  galaxy map's commander pin, with an arrow for `Heading` while the
  position is live.
- **Far side**: markers and labels behind the globe are hidden and can't
  be picked (test each against the sphere: its direction from the centre
  against the camera's).
- **Labels**: names in the DOM label layer, never overlapping: commander
  first, then ports, outposts, settlements, construction sites.
- **Arc**: hovering something with an anchor set draws the great-circle arc
  from the anchor to it, just above the surface, with the distance and
  bearing at its middle.
- **Picking**: CPU projection, as the system map does.
- **Backdrop**: the system map's sky can stay behind the globe (it's
  already built for the system); the builder may leave it out if it costs
  anything noticeable.

### The planet list

In planet mode, the pane's **Bodies** tab lists the planet:

```
 MERCURY                  [System map] ↻ ×
 Sol · 2,440 km radius
 Bodies | Details
 ─────────────────────────────────────────
 ◆ You (landed)            anchor
 Surface (3)
   ▣ Walz Depot     Planetary outpost (M)   412 km  213°
   ▣ Ehrlich City   Planetary port (L)    1,240 km   88°
   ▪ Furukawa Ent.  Planetary outpost (M)   960 km  301°
 In orbit (1)
   ▣ Daedalus       Orbis starport (L)    near Mercury, inferred
```

- **Surface**: every surface facility, nearest to the anchor first (by name
  without an anchor), with distance and bearing; "location unknown" for
  those with no coordinates, at the end.
- **In orbit**: every station the system map ties to this body (`edsm` or
  `inferred`; fleet carriers only with the Fleet carriers checkbox on), with
  its kind, largest pad and how it was tied ("near Mercury, inferred from
  distance", as the system map says it). No distances, not drawn. Rows are
  plain: no hover or click actions.
- **Commander**: a row at the top while their position is shown, with how
  they're there (landed, in the SRV, on foot, flying at 12 km) and "last
  seen 18:42" when the position is old.
- Click a surface row or the commander's: it becomes the anchor.
  Double-click: the camera turns to face it. Hover: the arc and highlight
  on the globe. Clicking or hovering on the globe highlights the row and
  scrolls it into view. Same keyboard use as the system list (Tab, Enter,
  Shift+Enter).
- A planet with no surface facilities and no commander shows the globe and
  "No surface facilities recorded."

### Interaction

- **Into the planet map**, from the system map, for any planet or moon
  (not stars or barycentres):
  - the pane header's **Planet map** button, beside **Galaxy map**, for the
    anchor body (disabled while the anchor is a star or a station; a
    station's body counts for surface stations);
  - a small globe button on each planet and moon row in the Bodies list;
  - a new key, **B** by default ("Planet map / system map", group Panels,
    changeable like the rest), for the anchor body.
- **Back**: the header button, which reads **System map** in planet mode;
  B; or Esc. Esc steps back one level at a time: planet map, system map,
  galaxy, then closes the details. M from the planet map goes straight to
  the galaxy.
- B does nothing outside the system map.
- Choosing another system leaves both maps for the galaxy, as now. If a
  refresh comes back without the planet, the view goes back to the system
  map.
- **Anchor** (designer's call): the commander when they're on the globe;
  otherwise none until a facility is clicked, and the list then says
  "Click a facility to measure from it."
- **Hover label**: name, kind, distance and bearing from the anchor,
  coordinates: "Walz Depot · Planetary outpost (M) · 412 km at 213° from
  you · −50.5409, −41.7654".
- **Readout** (bottom left): body and system, radius, anchor, the
  commander's coordinates, state and altitude when shown, and the camera's
  height above the surface in km.
- The pane's ↻ refreshes the system map's data as it does there; the planet
  redraws from the new answer. The system map's minute update carries on
  underneath, so going back shows it current.
- Live commander updates move the marker, the list's distances and an
  open arc, no more than once a second.
- The Layers panel in planet mode shows the system map's **Fleet carriers**
  checkbox (it governs the In orbit list).

## Verification

- Rust tests: coordinates parsed from both sources and kept through `slim`;
  EDSM's coordinates on orbital stations dropped; `Status.json` parsing for
  landed, SRV, on foot, flying, and no position; a position dropped after a
  newer arrival, and flagged not live after a newer `Shutdown`.
- Surface maths checked by hand against worked values: a quarter-circle on
  a unit sphere (equator, 0° to 90° E: πR/2, bearing 90°), due north
  (bearing 0°), and one real pair (Walz Depot to Ehrlich City on Mercury).
- In the game, before release: one landed check that the planet map's
  distance and bearing to a settlement match the ship's or SRV's
  navigation readout. This catches a mirrored globe or a sign error, which
  the tests can't.

## Constraints

- Tauri 2, three.js 0.186, TypeScript; Rust workspace (`galaxy-core`,
  `ingest`, the Tauri backend). No TypeScript test runner: logic worth
  testing goes in Rust where it can.
- CI (Windows): frozen-lockfile install, typecheck and build, clippy with
  `-D warnings`, Rust tests.
- Requests: none new. `Status.json` is read only from the journal folder in
  Settings.
- The design system in `style.css` governs buttons, rows and readouts; colour
  is never the only cue for a category.
- README (a "Planet map" section after "System map", the new key in the
  keyboard table) and CHANGELOG ("Unreleased") are updated.

## Left to the builder

- Module and type names; how the planet mode sits in `View` and the system
  map's UI (one controller or two).
- Marker sizes, label spacing, the grid's brightness, the camera's zoom
  limits and entry distance, the heading arrow's look.
- Fixture systems beyond Sol and Colonia.
- How `Status.json` changes are detected (timestamp or content).
