# Planet Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A planet mode under the system map: one planet or moon as a globe with its surface facilities at their coordinates, surface distances and bearings from an anchor, the commander's live position from `Status.json`, and the stations in orbit as a plain list.

**Architecture:** Rust carries surface-station coordinates from Spansh's dump and EDSM's station list through `galaxy_core::orrery` to `MapStation`, and a new `galaxy_core::status` module turns `Status.json` plus the journal's current commander into a `CommanderSurface`, which the Tauri journal watcher emits as `commander-surface`. The web view gets a third `View` mode (`planet`, a unit-sphere scene), a `PlanetLayer` that draws the globe, markers, arc and labels, a `PlanetList` for the pane, and a `PlanetMapUi` controller that `SystemMapUi` opens and closes; all surface maths sits in one import-free module, `ui/planet-format.ts`.

**Tech Stack:** Rust (serde, anyhow), Tauri 2, TypeScript, three.js 0.186, Vite, Node 22 (type stripping, for the maths check), Playwright (smoke check).

**Spec:** `docs/superpowers/specs/2026-12-03-planet-map-design.md`

## Global Constraints

- No new network requests. The planet map draws from the `SystemMap` the system map already holds; `Status.json` is read from the journal folder in Settings.
- Coordinates: latitude positive north, longitude positive east, decimal degrees. Globe position `(cos φ · sin λ, sin φ, cos φ · cos λ)`: north +Y, east to the right seen from outside.
- Distance: haversine with the body's radius (`radiusLs × 299,792.458` km), else `Status.json`'s `PlanetRadius` when the commander is on that body; no radius, no distances ("radius unknown").
- Bearing: `atan2(sin Δλ · cos φ₂, cos φ₁ · sin φ₂ − sin φ₁ · cos φ₂ · cos Δλ)`, as 0–359°.
- Formats: `412 km`, `1,240 km`, one decimal under 10 km (`4.2 km`), metres under 1 km (`850 m`); bearings `213°`; coordinates as the game's HUD shows them, signed decimals with an ASCII minus, 4 places (`-50.5409, -41.7654`).
- Coordinates are kept only for surface stations (link `surface`); EDSM's coordinates on orbital stations are dropped.
- Spansh cache key for the map moves to `bodies2:{id64}`; EDSM's map keys are unchanged.
- No TypeScript test runner, and none is added. Rust logic is unit-tested; `ui/planet-format.ts` has no runtime imports and only erasable TypeScript (no enums, no parameter properties), so `node` can run it directly for the Task 5 check (not committed).
- Colour is never the only cue: shape and text carry each facility kind. Colours come from the existing tokens and constants (`ACCENT`, `ICE`, `STATION_COLOUR`, `PIN_COLOUR.you`, `bodyColour`).
- CI gates (Windows): `pnpm --dir app build`, `cargo clippy --workspace --all-targets --locked -- -D warnings`, `cargo test --workspace --locked`.
- This container has no `webkit2gtk-4.1`, so the Tauri crate (`stellar-cartography`) may not build here. Task 0 tries to install it; if it can't, `app/src-tauri` changes are verified by CI after pushing, and the local gates are `cargo clippy -p galaxy-core --all-targets --locked -- -D warnings` and `cargo test -p galaxy-core --locked`.
- Commit messages in the house style (short imperative lines, e.g. "Planet map: ..."), ending with the session's attribution lines; no model names.

## Review Focus

1. **`Status.json` caught mid-write** (empty, or cut off): the last good position stays; nothing flickers to "no commander". Pinned in Task 3 (`read_errors_on_partial_files`) and Task 4 (watcher emits only on `Ok`).
2. **A body with no radius** (Spansh lacks `radius`, commander elsewhere): the globe draws, distances read "radius unknown", nothing is NaN. Pinned in Task 5 (`radiusKm` null) and the Task 10 smoke check.
3. **Facilities either side of ±180° longitude**: 179.9° and −179.9° are 0.2° apart, bearing 90°, and the arc takes the short way. Pinned in Task 5.
4. **Arc between the same point, or opposite points**: finite vertices, no NaN geometry; the same point gives no arc. Pinned in Task 5 (`greatCircle`).
5. **The commander elsewhere**: on another body, in another system, or jumped since the position: no marker, no "You" row, anchor not the commander. Pinned in Task 3 (`place` drops after a newer arrival) and Task 5 (`commanderOn`).

---

## File Structure

| File | Responsibility |
|---|---|
| `crates/galaxy-core/src/orrery/spansh.rs` | `RawStation` latitude/longitude; `StationRec.coords` for surface stations |
| `crates/galaxy-core/src/orrery/edsm.rs` | `StationBody` coordinates; `StationCoords`, `station_coords` |
| `crates/galaxy-core/src/orrery/mod.rs` | `StationRec.coords`, `MapStation.latitude/longitude`, `apply_edsm_coords` |
| `crates/galaxy-core/src/orrery/fixtures/*.json` | Surface stations gain `latitude`/`longitude` |
| `crates/galaxy-core/src/status.rs` | New: `Status.json` parsing, `CommanderSurface`, `place` |
| `crates/galaxy-core/src/journal.rs` | `Shutdown` event, `Reader.shutdown`, `Reader::current`, `JournalSource::surface` |
| `crates/galaxy-core/src/lib.rs` | `pub mod status;` and its doc bullet |
| `app/src-tauri/src/details.rs` | `bodies2:` key; EDSM coordinates merged into Spansh answers |
| `app/src-tauri/src/lib.rs` | `commander_surface` command; watcher emits `commander-surface` |
| `app/src/api.ts` | `MapStation` coordinates; `CommanderSurface` types, command and event |
| `app/src/ui/planet-format.ts` | New: surface maths and wording, no runtime imports |
| `app/src/renderer/system.ts` | Exports `SHAPE` (with `frame`) and `markerMaterial()` for reuse |
| `app/src/renderer/pins.ts` | Exports `pinSprite`, `sizePinSprite` |
| `app/src/renderer/view.ts` | `planet` mode, scene, enter/leave, render, keyboard mapping, `turnTo` |
| `app/src/renderer/planet.ts` | New: `PlanetLayer` (globe, grid, markers, pin, heading, arc, labels, picking) |
| `app/src/ui/planet-list.ts` | New: `PlanetList`, the Bodies tab in planet mode |
| `app/src/ui/planet-map.ts` | New: `PlanetMapUi` controller |
| `app/src/ui/system-map.ts` | Opens and closes the planet map; delegates input, frame and readout |
| `app/src/ui/system-list.ts` | Globe button on planet and moon rows |
| `app/src/ui/details.ts` | Header for three modes; `refreshHeader()` |
| `app/src/keys.ts` | `planetMap` action, B |
| `app/src/main.ts` | Wiring: layer, list, controller, surface events, keys, Esc, help |
| `app/src/style.css` | Planet list, globe button, planet labels |
| `README.md`, `CHANGELOG.md` | Docs |

---

### Task 0: Toolchain

**Files:** none.

- [ ] **Step 1: Frontend dependencies**

Run: `pnpm --dir app install --frozen-lockfile && pnpm --dir app typecheck`
Expected: install succeeds; typecheck passes on the untouched tree.

- [ ] **Step 2: Try to make the Tauri crate buildable here**

Run: `pkg-config --exists webkit2gtk-4.1 || (apt-get update && apt-get install -y libwebkit2gtk-4.1-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev librsvg2-dev)`, then `cargo check -p stellar-cartography --locked`.
Expected: `cargo check` passes. If the install or the check fails for want of system libraries, note it and use the fallback in Global Constraints for every `app/src-tauri` step.

- [ ] **Step 3: Baseline**

Run: `cargo test -p galaxy-core --locked`
Expected: all pass.

---

### Task 1: Surface coordinates through the orrery

**Files:**
- Modify: `crates/galaxy-core/src/orrery/spansh.rs` (`RawStation`, `station`), `crates/galaxy-core/src/orrery/edsm.rs` (`StationBody`, `parse`, new `StationCoords`, `station_coords`), `crates/galaxy-core/src/orrery/mod.rs` (`StationRec`, `MapStation`, `build`, new `apply_edsm_coords`)
- Modify: `crates/galaxy-core/src/orrery/fixtures/{sol,colonia,maia,shinrarta,hip49987}.json`
- Create (not committed): `$SCRATCH/coords/add_coords.py` (`$SCRATCH` = the session scratchpad)

**Interfaces:**
- Produces:
  - `StationRec.coords: Option<(f64, f64)>`: (latitude, longitude), set only when `surface_body` is set.
  - `MapStation.latitude: Option<f64>`, `MapStation.longitude: Option<f64>`: serialised as `latitude`/`longitude` (null when absent, not skipped), set only when `link == StationLink::Surface`.
  - `pub struct edsm::StationCoords { pub name: String, pub market_id: Option<u64>, pub latitude: f64, pub longitude: f64 }`.
  - `pub fn edsm::station_coords(stations: &str) -> anyhow::Result<Vec<StationCoords>>`: surface stations only (same `on_surface` test as `parse`), with both coordinates present.
  - `pub fn orrery::apply_edsm_coords(input: &mut SystemBodies, coords: &[edsm::StationCoords])`: fills `coords` for stations with `surface_body` set and `coords` empty, matching by MarketID when both have one, else by name (case-insensitive); never overwrites.

- [ ] **Step 1: Add coordinates to the fixtures**

Fetch the Spansh dumps for Sol (10477373803), Colonia (3238296097059), Maia (8216113749), Shinrarta Dezhra (3932277478106) and HIP 49987 (869521148275) into `$SCRATCH/coords/` (`curl -s -A StellarCartography https://spansh.co.uk/api/dump/<id64>`, 1 s apart). `add_coords.py` loads each fixture, and for every station nested under a body, copies `latitude` and `longitude` from the dump's station with the same `id` (when the dump has them). It writes back with `json.dump(..., indent=2, sort_keys=True)` plus a trailing newline. First run it with the copying switched off and confirm `git diff --stat` shows no change, so the rewrite itself is byte-identical. Run with `python3 -I`.
Expected: `git diff` shows only added `"latitude"`/`"longitude"` lines; Sol gains 57 pairs.

- [ ] **Step 2: Write the failing tests**

In `orrery/mod.rs` tests:

```rust
#[test]
fn surface_stations_carry_coordinates() {
    let m = build(&sol(), 1_796_000_000.0);
    let walz = m.stations.iter().find(|s| s.name == "Walz Depot").unwrap();
    assert_eq!((walz.latitude, walz.longitude), (Some(-50.540871), Some(-41.765411)));
    let surface = m.stations.iter().filter(|s| s.link == StationLink::Surface);
    assert!(surface.clone().count() > 0 && surface.into_iter().all(|s| s.latitude.is_some() && s.longitude.is_some()));
    assert!(m.stations.iter().filter(|s| s.link != StationLink::Surface).all(|s| s.latitude.is_none() && s.longitude.is_none()));
    let json = serde_json::to_value(&m).unwrap();
    let daedalus = json["stations"].as_array().unwrap().iter().find(|s| s["name"] == "Daedalus").unwrap();
    assert!(daedalus["latitude"].is_null(), "serialised as null, not left out");
}

#[test]
fn edsm_fills_missing_surface_coordinates_only() {
    let mut s = sol();
    let station = |s: &SystemBodies, n: &str| s.stations.iter().find(|x| x.name == n).unwrap().clone();
    let (walz, ehrlich, furukawa, daedalus) = (station(&s, "Walz Depot"), station(&s, "Ehrlich City"), station(&s, "Furukawa Enterprise"), station(&s, "Daedalus"));
    for st in s.stations.iter_mut().filter(|x| x.name == "Walz Depot" || x.name == "Furukawa Enterprise") {
        st.coords = None;
    }
    apply_edsm_coords(&mut s, &[
        edsm::StationCoords { name: "WALZ DEPOT".into(), market_id: None, latitude: 1.0, longitude: 2.0 },
        edsm::StationCoords { name: "renamed".into(), market_id: furukawa.market_id, latitude: 3.0, longitude: 4.0 },
        edsm::StationCoords { name: "Ehrlich City".into(), market_id: ehrlich.market_id, latitude: 9.0, longitude: 9.0 },
        edsm::StationCoords { name: "Daedalus".into(), market_id: daedalus.market_id, latitude: 5.0, longitude: 6.0 },
    ]);
    assert_eq!(station(&s, "Walz Depot").coords, Some((1.0, 2.0)), "by name");
    assert_eq!(station(&s, "Furukawa Enterprise").coords, Some((3.0, 4.0)), "by MarketID");
    assert_eq!(station(&s, "Ehrlich City").coords, ehrlich.coords, "never overwritten");
    assert_eq!(station(&s, "Daedalus").coords, None, "orbital stations get none");
    let _ = walz;
}
```

In `orrery/spansh.rs` tests: `slim` keeps them, `assert!(slim(include_str!("fixtures/sol.json")).unwrap().contains("\"latitude\""))`, and every station with `surface_body.is_some()` in the parsed Sol fixture has `coords.is_some()`, every one with `surface_body.is_none()` has `coords.is_none()`.

In `orrery/edsm.rs` tests:

```rust
#[test]
fn surface_stations_get_edsm_coordinates_orbital_ones_dont() {
    let stations = r#"{"name":"HIP 49987","stations":[
        {"name":"Planetary Construction Site: X","type":"Planetary Construction Depot","marketId":1,"body":{"id":137755,"name":"HIP 49987 AB 1 a","latitude":12.5,"longitude":-170.25},"distanceToArrival":2519},
        {"name":"Orbital Construction Site: Y","type":"Space Construction Depot","marketId":2,"body":{"id":137681,"name":"HIP 49987 AB 1","latitude":-82.8,"longitude":-22.56},"distanceToArrival":2524}]}"#;
    let s = parse(BODIES, stations).unwrap();
    assert_eq!(s.stations[0].coords, Some((12.5, -170.25)));
    assert_eq!(s.stations[1].coords, None);
    let c = station_coords(stations).unwrap();
    assert_eq!(c.len(), 1);
    assert_eq!((c[0].market_id, c[0].latitude, c[0].longitude), (Some(1), 12.5, -170.25));
    assert!(station_coords(STATIONS).unwrap().is_empty(), "Daedalus is orbital");
}
```

- [ ] **Step 3: Run them to see them fail**

Run: `cargo test -p galaxy-core --locked orrery`
Expected: compile errors (no `coords`, `latitude`, `StationCoords`, `station_coords`, `apply_edsm_coords`).

- [ ] **Step 4: Implement**

`RawStation` gains `latitude`/`longitude` (`Option<f64>`, `#[serde(default, skip_serializing_if = "Option::is_none")]`), and `station()` sets `coords` from both when `surface_body.is_some()`. `StationBody` gains the same two fields; `parse` sets `coords` only where it sets `surface_body`. Add `StationCoords`, `station_coords`, `apply_edsm_coords` per Interfaces. `build` copies `coords` into `MapStation.latitude/longitude` only for `StationLink::Surface`. Every existing `StationRec { .. }` literal gets `coords: None` where it has no source.

- [ ] **Step 5: Run the tests**

Run: `cargo test -p galaxy-core --locked && cargo clippy -p galaxy-core --all-targets --locked -- -D warnings`
Expected: all pass, the orbit verification included; no warnings.

- [ ] **Step 6: Commit**

```bash
git add crates/galaxy-core/src/orrery
git commit -m "Planet map: surface stations keep their coordinates"
```

---

### Task 2: Backend cache key and EDSM coordinates

**Files:**
- Modify: `app/src-tauri/src/details.rs` (`map_key`, `system_map` offline branch, `link_stations`, tests)

**Interfaces:**
- Consumes: `orrery::edsm::station_coords`, `orrery::apply_edsm_coords` (Task 1).
- Produces: no new API; `system_map` answers carry coordinates.

- [ ] **Step 1: Write the failing tests** (in `details.rs` tests)

- `map_ignores_copies_cached_before_coordinates`: store `spansh::slim(SINGLE)` under Spansh `"bodies:634010113794"` (the old key); `system_map(OnlineSource::Spansh, Some(634010113794), "Pyramio XY-A c2", false, true)` (offline) returns `bodies: None`.
- `map_fills_spansh_gaps_with_edsm_coordinates`: take `SOL`, remove `latitude` and `longitude` from Walz Depot with `serde_json::Value` edits, serve it for `/api/dump/`; serve `/api-system-v1/stations` with `{"name":"Sol","stations":[{"name":"Walz Depot","type":"Planetary Outpost","marketId":<Walz's id from SOL>,"body":{"id":11236,"name":"Mercury","latitude":-50.5,"longitude":-41.7},"distanceToArrival":173}]}`; the returned Walz Depot has `coords == Some((-50.5, -41.7))`, and Ehrlich City keeps its Spansh coordinates.
- Existing tests that store Spansh copies under `bodies:<id>` (`map_served_from_fresh_cache`, `map_offline_serves_any_cached_copy`, `map_prefers_a_stale_exact_copy_to_a_fresh_approximate_answer`) move to `bodies2:<id>`; `map_cache_keys_dont_collide_with_details` also asserts `online.cached(Source::Spansh, "bodies2:7").is_none()`.

- [ ] **Step 2: Run them to see them fail**

Run: `cargo test -p stellar-cartography --locked map_` (or skip to Step 4 and let CI run it, per Task 0)
Expected: the two new tests fail.

- [ ] **Step 3: Implement**

`map_key`: Spansh with an id64 → `bodies2:{id}`; EDSM unchanged (`bodies:{id}`, `bodies:name:{lower}`). In `link_stations`, after `apply_edsm_links`, parse `station_coords(&body)` and `apply_edsm_coords`; do the same in `system_map`'s offline branch where it applies cached links. Errors are logged and ignored, as the links' are. Update the doc comment of `map_key` to say why the Spansh key is `bodies2`.

- [ ] **Step 4: Run the tests**

Run: `cargo test -p stellar-cartography --locked && cargo clippy -p stellar-cartography --all-targets --locked -- -D warnings`
Expected: all pass. (Fallback: CI, after Task 4's push.)

- [ ] **Step 5: Commit**

```bash
git add app/src-tauri/src/details.rs
git commit -m "Planet map: cache dumps with coordinates under a new key, fill gaps from EDSM"
```

---

### Task 3: Commander position from Status.json

**Files:**
- Create: `crates/galaxy-core/src/status.rs`
- Modify: `crates/galaxy-core/src/lib.rs` (`pub mod status;`, doc bullet "[`status`]: the commander's position on a body, from `Status.json`."), `crates/galaxy-core/src/journal.rs`

**Interfaces:**
- Produces (in `galaxy_core::status`):
  - `pub const STATUS_FILE: &str = "Status.json";`
  - `pub enum SurfaceState { Landed, Srv, Foot, Flying }`: `Serialize`, `#[serde(rename_all = "lowercase")]`.
  - `pub struct StatusPosition { pub timestamp: String, pub body: String, pub latitude: f64, pub longitude: f64, pub altitude_m: f64, pub heading: Option<f64>, pub planet_radius_m: Option<f64>, pub state: SurfaceState }`: `Debug, Clone, PartialEq, Serialize`, camelCase.
  - `pub struct CommanderSurface { pub fid: String, pub name: String, #[serde(serialize_with = "crate::serialize_id64")] pub id64: Option<u64>, pub system: String, pub live: bool, pub position: StatusPosition }`: same derives, camelCase.
  - `pub fn parse(json: &str) -> anyhow::Result<Option<StatusPosition>>`: `Err` when the text isn't a JSON object (empty, cut off); `Ok(None)` when `Latitude`, `Longitude` or `BodyName` is missing. State: `Flags2 & 1` (OnFoot) → `Foot`; else `Flags & (1 << 26)` (InSRV) → `Srv`; else `Flags & (1 << 1)` (Landed) → `Landed`; else `Flying`. `Altitude` missing → 0.
  - `pub fn place(position: StatusPosition, track: &CommanderTrack, shutdown: Option<&str>) -> Option<CommanderSurface>`: `None` when the track has no jumps or its last jump's timestamp is later than the position's; `live` is false when `shutdown` is later than the position's timestamp. Timestamps compare as strings (the game's `…Z` form).
- Produces (in `galaxy_core::journal`):
  - `Event::Shutdown { timestamp: String }` (add `"\"Shutdown\""` to `INTERESTING`).
  - `Reader.shutdown: Option<String>`: the latest `Shutdown` timestamp (pub).
  - `pub fn Reader::current(&self) -> Option<&CommanderTrack>`: the track of the latest `Commander`/`LoadGame`.
  - `pub fn JournalSource::surface(&mut self) -> anyhow::Result<Option<CommanderSurface>>`: reads `dir/Status.json`. A missing file → `Ok(None)`; `parse` errors → `Err`; no current commander → `Ok(None)`; otherwise `place(position, current, reader.shutdown)`.

- [ ] **Step 1: Write the failing tests**

In `status.rs`:

```rust
const LANDED: &str = r#"{ "timestamp":"2026-12-03T18:42:10Z", "event":"Status", "Flags":18874382, "Flags2":0, "Latitude":-50.540871, "Longitude":-41.765411, "Heading":213, "Altitude":0, "BodyName":"Mercury", "PlanetRadius":2439700.0 }"#;
const SRV: &str = r#"{ "timestamp":"2026-12-03T18:43:00Z", "event":"Status", "Flags":69206016, "Flags2":0, "Latitude":-50.5, "Longitude":-41.7, "Heading":90, "Altitude":0, "BodyName":"Mercury", "PlanetRadius":2439700.0 }"#;
const FOOT: &str = r#"{ "timestamp":"2026-12-03T18:44:00Z", "event":"Status", "Flags":0, "Flags2":17, "Latitude":-50.5, "Longitude":-41.7, "Heading":10, "BodyName":"Mercury", "PlanetRadius":2439700.0 }"#;
const FLYING: &str = r#"{ "timestamp":"2026-12-03T18:45:00Z", "event":"Status", "Flags":18874368, "Flags2":0, "Latitude":-49.0, "Longitude":-40.0, "Heading":180, "Altitude":12000, "BodyName":"Mercury", "PlanetRadius":2439700.0 }"#;
const IN_SPACE: &str = r#"{ "timestamp":"2026-12-03T18:46:00Z", "event":"Status", "Flags":16777216, "Flags2":0 }"#;

#[test]
fn states_from_flags() {
    let p = parse(LANDED).unwrap().unwrap();
    assert_eq!((p.state, p.body.as_str(), p.latitude, p.heading, p.planet_radius_m), (SurfaceState::Landed, "Mercury", -50.540871, Some(213.0), Some(2439700.0)));
    assert_eq!(parse(SRV).unwrap().unwrap().state, SurfaceState::Srv);
    let foot = parse(FOOT).unwrap().unwrap();
    assert_eq!((foot.state, foot.altitude_m), (SurfaceState::Foot, 0.0));
    let flying = parse(FLYING).unwrap().unwrap();
    assert_eq!((flying.state, flying.altitude_m), (SurfaceState::Flying, 12000.0));
}

#[test]
fn no_position_away_from_a_body() { assert_eq!(parse(IN_SPACE).unwrap(), None); }

#[test]
fn read_errors_on_partial_files() {
    assert!(parse("").is_err());
    assert!(parse(r#"{ "timestamp":"2026-12-03T18:4"#).is_err());
}

fn track(jumps: &[(&str, &str, u64)]) -> CommanderTrack {
    let jumps = jumps
        .iter()
        .map(|(t, system, id64)| Jump { timestamp: (*t).into(), kind: "FSDJump".into(), system: (*system).into(), id64: Some(*id64), pos: [0.0; 3] })
        .collect();
    let mut t = CommanderTrack::default();
    (t.fid, t.name, t.jumps) = ("F1".into(), "Test".into(), jumps);
    t
}

#[test]
fn placed_with_the_current_commanders_system() {
    let sol = track(&[("2026-12-03T18:00:00Z", "Sol", 10477373803)]);
    let p = || parse(LANDED).unwrap().unwrap();
    let s = place(p(), &sol, None).unwrap();
    assert_eq!((s.id64, s.system.as_str(), s.live, s.fid.as_str()), (Some(10477373803), "Sol", true, "F1"));
    assert!(!place(p(), &sol, Some("2026-12-03T19:00:00Z")).unwrap().live, "the game closed since");
    assert!(place(p(), &sol, Some("2026-12-03T17:00:00Z")).unwrap().live);
}

#[test]
fn dropped_after_a_newer_arrival() {
    let p = || parse(LANDED).unwrap().unwrap();
    let jumped = track(&[("2026-12-03T18:00:00Z", "Sol", 10477373803), ("2026-12-03T18:50:00Z", "Colonia", 3238296097059)]);
    assert_eq!(place(p(), &jumped, None), None);
    assert_eq!(place(p(), &track(&[]), None), None);
}
```

(`CommanderTrack` has a private field, so the helper assigns the public ones on a default value rather than using struct-update syntax.)

In `journal.rs` tests: a journal with `COMMANDER`, `LOCATION` and `{ "timestamp":"2026-10-01T20:00:00Z", "event":"Shutdown" }` → `reader.current().unwrap().fid == "F1234"` and `reader.shutdown.as_deref() == Some("2026-10-01T20:00:00Z")`. A `JournalSource` over a temp dir with that journal and `Status.json` = `LANDED` (timestamp later than `LOCATION`): `surface()` gives `Ok(Some(_))` with `id64 == Some(10477373803)` and `live == false` only if the shutdown is later than the position (here it isn't: `live == true`). With `Status.json` cut off: `surface()` is `Err`. With no `Status.json`: `Ok(None)`.

- [ ] **Step 2: Run them to see them fail**

Run: `cargo test -p galaxy-core --locked status journal`
Expected: compile errors.

- [ ] **Step 3: Implement** per Interfaces. `parse` uses a private serde struct with `Option` fields; `Shutdown` handling in `Reader::read_from` keeps the later timestamp.

- [ ] **Step 4: Run the tests**

Run: `cargo test -p galaxy-core --locked && cargo clippy -p galaxy-core --all-targets --locked -- -D warnings`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add crates/galaxy-core/src/status.rs crates/galaxy-core/src/lib.rs crates/galaxy-core/src/journal.rs
git commit -m "Planet map: the commander's surface position from Status.json"
```

---

### Task 4: Backend event, command and API types

**Files:**
- Modify: `app/src-tauri/src/lib.rs` (`spawn_journal_watcher`, new `commander_surface` command, `invoke_handler`), `app/src/api.ts`

**Interfaces:**
- Consumes: `JournalSource::surface`, `CommanderSurface` (Task 3); `MapStation` coordinates (Task 1).
- Produces:
  - Tauri command `commander_surface() -> CmdResult<Option<CommanderSurface>>`: `None` without a journal source, and on `Err`.
  - Event `commander-surface` with payload `Option<CommanderSurface>`, emitted by the watcher when the value differs from the last one emitted (first poll included); an `Err` from `surface()` emits nothing.
  - `api.ts`: `MapStation.latitude: number | null; longitude: number | null`; `export type SurfaceState = "landed" | "srv" | "foot" | "flying"`; `export interface StatusPosition { timestamp: string; body: string; latitude: number; longitude: number; altitudeM: number; heading: number | null; planetRadiusM: number | null; state: SurfaceState }`; `export interface CommanderSurface { fid: string; name: string; id64: string | null; system: string; live: boolean; position: StatusPosition }`; `export const commanderSurface = () => invoke<CommanderSurface | null>("commander_surface")`; `export function onCommanderSurface(handler: (s: CommanderSurface | null) => void): Promise<UnlistenFn>`.

- [ ] **Step 1: Implement the command and the watcher change.** In the watcher, call `s.surface()` while the lock is held, emit after it's released, alongside the carrier events.

- [ ] **Step 2: Implement the `api.ts` additions.**

- [ ] **Step 3: Verify**

Run: `pnpm --dir app typecheck` and `cargo clippy -p stellar-cartography --all-targets --locked -- -D warnings` (or the fallback).
Expected: pass.

- [ ] **Step 4: Commit and push** (so CI checks Tasks 2 and 4 when the Tauri crate can't build here)

```bash
git add app/src-tauri/src/lib.rs app/src/api.ts
git commit -m "Planet map: send the commander's surface position to the map"
git push -u origin claude/funny-cerf-ux9f1i
```

If CI is the check, read its result with `gh api repos/coyoteware/StellarCartography/commits/$(git rev-parse HEAD)/check-runs` once it has had time to run (around 15 minutes), and fix any failure before Task 9.

---

### Task 5: Surface maths

**Files:**
- Create: `app/src/ui/planet-format.ts`
- Create (not committed): `$SCRATCH/planet-check.mts`

**Interfaces:**
- Consumes: types only (`import type`) from `../api` (`CommanderSurface`, `MapBody`).
- Produces (all exported; no runtime imports):
  - `type LatLon = { lat: number; lon: number }`; `type Vec = [number, number, number]`
  - `type FacilityClass = "port" | "outpost" | "settlement" | "construction"`
  - `const KM_PER_LS = 299_792.458`
  - `surfaceVector(p: LatLon): Vec`: the globe position formula.
  - `surfaceDistanceKm(a: LatLon, b: LatLon, radiusKm: number): number`: haversine.
  - `bearingDeg(a: LatLon, b: LatLon): number`: in [0, 360).
  - `greatCircle(a: LatLon, b: LatLon, segments: number): Vec[]`: `segments + 1` unit vectors from a to b along the short way. Identical points give `[a, a]`; antipodal points go through the point 90° along the meridian from a. All finite.
  - `headingVector(p: LatLon, headingDeg: number): Vec`: unit tangent, `N·cos h + E·sin h` with `N = (−sin φ sin λ, cos φ, −sin φ cos λ)`, `E = (cos λ, 0, −sin λ)`.
  - `formatSurfaceDistance(km: number): string`; `formatBearing(deg: number): string`; `formatLatLon(p: LatLon): string` (per Global Constraints).
  - `facilityClass(kind: string | null): FacilityClass`: `"Planetary port"` → port, `"Planetary outpost"` → outpost, `"Construction site"` → construction, anything else (`"Settlement"`, null, unknown) → settlement.
  - `commanderOn(s: CommanderSurface | null, id64: string | null, bodyName: string): boolean`: same id64 (both non-null) and body name equal ignoring case.
  - `radiusKm(body: MapBody, here: CommanderSurface | null): number | null`: `body.radiusLs × KM_PER_LS`, else `here.position.planetRadiusM / 1000`, else null.
  - `stateText(s: CommanderSurface): string`: `"landed"`, `"in the SRV"`, `"on foot"`, `"flying at 12 km"` (altitude via `formatSurfaceDistance(altitudeM / 1000)`).
  - `hoverText(target: { name: string; kind: string; at: LatLon }, anchor: { name: string; at: LatLon; you: boolean } | null, same: boolean, radius: number | null): string`: `"Walz Depot · Planetary outpost (M) · 2,011 km at 233° from Ehrlich City · -50.5409, -41.7654"`; `"from you"` when the anchor is the commander; `"measuring from here"` when `same`; `"radius unknown"` in place of the distance when `radius` is null; no distance part without an anchor.

- [ ] **Step 1: Write the check script** `$SCRATCH/planet-check.mts`, importing the module by absolute path with its `.ts` extension, using `node:assert/strict`, with `near(a, b, eps)`:

```ts
const R = 2439.7, walz = { lat: -50.540871, lon: -41.765411 }, ehrlich = { lat: -53.810902, lon: -123.199539 }, furukawa = { lat: -7.70397, lon: -73.202888 };
near(surfaceDistanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 90 }, 1), Math.PI / 2, 1e-12);
near(bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: 90 }), 90, 1e-9);
near(bearingDeg({ lat: 0, lon: 0 }, { lat: 10, lon: 0 }), 0, 1e-9);
near(bearingDeg({ lat: 10, lon: 0 }, { lat: 0, lon: 0 }), 180, 1e-9);
near(bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: -90 }), 270, 1e-9);
near(surfaceDistanceKm({ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 }, 1), 0.2 * Math.PI / 180, 1e-12);
near(bearingDeg({ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 }), 90, 1e-6);
near(surfaceDistanceKm(walz, ehrlich, R), 2011.2, 0.05); near(bearingDeg(walz, ehrlich), 232.7, 0.05);
near(surfaceDistanceKm(walz, furukawa, R), 2135.2, 0.05); near(bearingDeg(walz, furukawa), 317.7, 0.05);
assert.deepEqual(surfaceVector({ lat: 0, lon: 0 }).map((v) => +v.toFixed(12)), [0, 0, 1]);
assert.ok(surfaceVector({ lat: 0, lon: 90 })[0] > 0.999, "east is +x: to the right seen from outside");
const e = headingVector({ lat: 0, lon: 0 }, 90); assert.ok(e[0] > 0.999, "heading 90 points east");
const n = headingVector({ lat: 0, lon: 0 }, 0); assert.ok(n[1] > 0.999, "heading 0 points north");
for (const pts of [greatCircle(walz, walz, 64), greatCircle({ lat: 0, lon: 0 }, { lat: 0, lon: 180 }, 64), greatCircle({ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 }, 8)])
  assert.ok(pts.flat().every(Number.isFinite));
near(greatCircle({ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 }, 8)[4][2], -1, 1e-5); // the short way: midpoint at lon 180
assert.equal(greatCircle(walz, walz, 64).length, 2, "the same point: no arc to draw");
assert.equal(formatSurfaceDistance(412.4), "412 km"); assert.equal(formatSurfaceDistance(1240), "1,240 km");
assert.equal(formatSurfaceDistance(4.24), "4.2 km"); assert.equal(formatSurfaceDistance(0.85), "850 m");
assert.equal(formatBearing(232.7), "233°"); assert.equal(formatBearing(359.6), "0°");
assert.equal(formatLatLon(walz), "-50.5409, -41.7654");
assert.equal(facilityClass("Planetary port"), "port"); assert.equal(facilityClass(null), "settlement"); assert.equal(facilityClass("Construction site"), "construction");
// commanderOn: true for same id64 and "mercury" vs "Mercury"; false for another id64, another body, or a null id64.
// radiusKm: body with radiusLs → km; body without, commander here with planetRadiusM 2439700 → 2439.7; neither → null.
// hoverText: the Walz example above; "from you"; "measuring from here"; "radius unknown".
console.log("planet-format ok");
```


- [ ] **Step 2: Run it to see it fail**

Run: `node $SCRATCH/planet-check.mts`
Expected: fails to import (`planet-format.ts` doesn't exist).

- [ ] **Step 3: Implement `app/src/ui/planet-format.ts`** per Interfaces. `greatCircle` interpolates with slerp; for antipodal points it goes via `surfaceVector({ lat: a.lat + 90 … })` (rotate along a's meridian), for identical points it returns `[v, v]`.

- [ ] **Step 4: Run the check and the typecheck**

Run: `node $SCRATCH/planet-check.mts && pnpm --dir app typecheck`
Expected: `planet-format ok`; typecheck passes.

- [ ] **Step 5: Commit**

```bash
git add app/src/ui/planet-format.ts
git commit -m "Planet map: surface distances, bearings and wording"
```

---

### Task 6: View planet mode and shared markers

**Files:**
- Modify: `app/src/renderer/view.ts`, `app/src/renderer/system.ts`, `app/src/renderer/pins.ts`

**Interfaces:**
- Produces:
  - `view.ts`: `export type ViewMode = "galaxy" | "system" | "planet"`; `readonly planet = new THREE.Scene()`; `enterPlanet(): void` (only from `system`: parks the system camera, i.e. position, target, near, far, min/max distance, `enablePan`, `zoomToCursor`, then sets min 1.02, max 8, pan off, zoom-to-cursor off, target at the origin); `leavePlanet(): void` (restores exactly, mode back to `system`); `turnTo(direction: THREE.Vector3, duration = 0.9): void` (animates the camera round the target to look from `direction`, keeping its distance, cancelled by input as flights are). Render: in `planet` mode, `near = max((dist − 1.01) × 0.5, 1e-5)`, `far = dist + 2`, clear to `SYSTEM_BACKGROUND`, render `this.planet` straight to the canvas. The system map's sky isn't drawn behind the globe (the spec leaves it optional; the planet scene stays one draw of a sphere, lines and points). Keyboard drive in `planet` mode: no target movement; `right` adds to orbit-right, `forward` and `up` add to orbit-up; zoom as now.
  - `system.ts`: `export const SHAPE = { dot: 0, square: 1, diamond: 2, ring: 3, frame: 4 } as const` (frame: an outlined square, `abs(sdBox(p, vec2(0.42))) - 0.12`); `export function markerMaterial(): THREE.ShaderMaterial` (the existing shader and uniforms, `depthTest: false`); `export const ACCENT`, `export const ICE`. `SystemLayer` uses `markerMaterial()`; no behaviour change.
  - `pins.ts`: `export function pinSprite(kind: PinKind): THREE.Sprite` (the unstacked pin texture, centred on its anchor as `PinSet` does, `depthTest: false`); `export function sizePinSprite(sprite: THREE.Sprite, camera: THREE.PerspectiveCamera, height: number): void` (one drawing unit = one CSS pixel, as `PinSet.update`). `PinSet` uses them.

- [ ] **Step 1: Implement.**

- [ ] **Step 2: Verify**

Run: `pnpm --dir app typecheck && pnpm --dir app build`
Expected: pass. The galaxy map and system map are unchanged (checked in Task 10's smoke run).

- [ ] **Step 3: Commit**

```bash
git add app/src/renderer/view.ts app/src/renderer/system.ts app/src/renderer/pins.ts
git commit -m "Planet map: a planet mode in the view, shared marker and pin helpers"
```

---

### Task 7: PlanetLayer

**Files:**
- Create: `app/src/renderer/planet.ts`
- Modify: `app/src/style.css` (`.planet-label`, pole labels)

**Interfaces:**
- Consumes: `markerMaterial`, `SHAPE`, `ACCENT`, `ICE`, `STATION_COLOUR`, `MapKey` (system.ts); `pinSprite`, `sizePinSprite`, `PIN_COLOUR` (pins.ts); `surfaceVector`, `greatCircle`, `headingVector`, `LatLon`, `FacilityClass` (planet-format.ts); `projector` (pick.ts).
- Produces:
  - `export type PlanetKey = "cmdr" | MapKey`
  - `export interface PlanetPoint { key: PlanetKey; name: string; at: LatLon; cls: FacilityClass | "commander"; heading: number | null }`
  - `export class PlanetLayer { readonly object: THREE.Group; constructor(labelRoot: HTMLElement); set(points: PlanetPoint[], globeColour: string): void; setAnchor(key: PlanetKey | null): void; setHover(key: PlanetKey | null, text: string | null): void; pick(camera, width, height, x, y, radius): PlanetKey | null; directionOf(key: PlanetKey): THREE.Vector3 | null; update(camera, width, height, pixelRatio): void; clear(): void }`

Drawing, from the spec's Drawing section: an unlit sphere (radius 1, `globeColour`, writes depth); a grid at radius 1.001 every 30° (latitudes −60…60, meridians every 30°), depth-tested, line colour at low opacity, the equator and 0° meridian brighter; "N" and "S" DOM labels at the poles when facing the camera. Markers at radius 1.003 with `markerMaterial()`: ports and outposts `SHAPE.square` 9 px, settlements `SHAPE.square` 7 px, construction sites `SHAPE.frame` 8 px, all `STATION_COLOUR`; the commander as `pinSprite("you")` sized per frame, plus a heading line (`ICE`, about 24 CSS px long, from `headingVector`) when `heading` isn't null. The anchor ring (`SHAPE.ring`, 24 px, accent) as on the system map. The hover arc from `greatCircle(anchor, hovered, 64)` at radius 1.004, depth-tested, `ICE`, with `text` in a DOM label at its middle vertex. A point faces the camera when `p · c > 1.003` (c the camera position, p its marker position): markers that don't face it get size 0 each frame, no label, and can't be picked; the pin and heading line hide too. Labels: DOM, in the label root, rank commander 0, port 1, outpost 2, settlement 3, construction 4, anchor and hovered always shown, none overlapping (the system map's placement rule).

- [ ] **Step 1: Implement.**

- [ ] **Step 2: Verify**

Run: `pnpm --dir app typecheck`
Expected: pass. (Drawn in Task 10's smoke run.)

- [ ] **Step 3: Commit**

```bash
git add app/src/renderer/planet.ts app/src/style.css
git commit -m "Planet map: the globe, facilities, commander and arc"
```

---

### Task 8: PlanetList

**Files:**
- Create: `app/src/ui/planet-list.ts`
- Modify: `app/src/style.css` (sections, rows reuse `.srow`)

**Interfaces:**
- Consumes: `PlanetKey` (planet.ts); `FacilityClass` (planet-format.ts); `h` (dom.ts); `STATION_COLOUR` (system.ts); `PIN_COLOUR` (pins.ts).
- Produces:
  - `export interface SurfaceRow { key: PlanetKey; name: string; kind: string; cls: FacilityClass | "commander"; distance: string | null; bearing: string | null; located: boolean }`
  - `export interface OrbitRow { name: string; kind: string; place: string }`
  - `export interface PlanetListModel { commander: SurfaceRow | null; surface: SurfaceRow[]; orbit: OrbitRow[]; anchor: PlanetKey | null; note: string | null }`: rows already in display order (the controller sorts).
  - `export class PlanetList { readonly root: HTMLElement; constructor(root: HTMLElement, deps: { onAnchor: (key: PlanetKey) => void; onFace: (key: PlanetKey) => void; onHover: (key: PlanetKey | null) => void }); render(model: PlanetListModel): void; highlight(key: PlanetKey | null, scroll: boolean): void; message(text: string): void }`

Layout per the spec's list sketch: the commander row first (glyph in `PIN_COLOUR.you`), then "Surface (n)" with its rows, then "In orbit (n)" with plain rows (no listeners, no tabindex). Surface and commander rows: glyph by class (square, small square, outlined square), name, kind, then distance and bearing, or "anchor" on the anchor's row, "location unknown" when not located. Listeners and keyboard as `SystemList.rowElement` (click anchors, double-click faces, hover and focus highlight, Enter and Shift+Enter); keyboard focus survives a re-render. `note` shows above the sections ("Click a facility to measure from it.", "No surface facilities recorded.", "radius unknown: no distances").

- [ ] **Step 1: Implement.**

- [ ] **Step 2: Verify**

Run: `pnpm --dir app typecheck`
Expected: pass.

- [ ] **Step 3: Commit**

```bash
git add app/src/ui/planet-list.ts app/src/style.css
git commit -m "Planet map: the planet's list of facilities and stations in orbit"
```

---

### Task 9: PlanetMapUi and wiring

**Files:**
- Create: `app/src/ui/planet-map.ts`
- Modify: `app/src/ui/system-map.ts`, `app/src/ui/system-list.ts`, `app/src/ui/details.ts`, `app/src/keys.ts`, `app/src/main.ts`, `app/src/style.css` (globe button)

**Interfaces:**
- Consumes: everything from Tasks 4–8.
- Produces:
  - `export class PlanetMapUi` with deps `{ view: View; layer: PlanetLayer; list: PlanetList; hoverLabel: HTMLElement; carriers: () => boolean }` and: `get active(): boolean`; `get bodyId(): number | null`; `get listRoot(): HTMLElement`; `enter(system: SystemInfo, map: SystemMap, bodyId: number): void`; `leave(): void`; `update(map: SystemMap): boolean` (false when the body is gone); `setCommander(s: CommanderSurface | null): void` (kept while inactive too); `setCarriers(): void`; `hover(x, y)`, `clearHover()`, `listHover(key: PlanetKey | null)`, `click(x, y)`, `dblclick(x, y)`, `setAnchor(key: PlanetKey)`, `face(key: PlanetKey)`, `frame()`, `hudLines(): string[]`, `title(): { name: string; tagline: string } | null` (`"Mercury"`, `"Sol · 2,440 km radius"`).
  - `SystemMapUi` deps: `onModeChange: (mode: ViewMode) => void` (replaces the boolean); new `planet: PlanetMapUi`. New members: `get planetActive(): boolean`; `planetFor(key: MapKey | null): number | null` (a planet or moon's body id for a body key, or for a surface station's key; else null); `openPlanet(bodyId: number): void`; `closePlanet(): void`; `togglePlanet(): void` (closes, or opens for the anchor); `back(): void` (closes the planet, else leaves); `setCommanderSurface(s: CommanderSurface | null): void`. Existing `hover`, `clearHover`, `click`, `dblclick`, `frame`, `hudLines`, `setCarriers` delegate to the planet while it's open; `leave()` closes it first; `apply()` passes new maps to `planet.update` and closes it when that returns false; `setAnchor` calls `panel.refreshHeader()`.
  - `SystemList` deps: new `onPlanet: (bodyId: number) => void`; planet and moon rows get a `button.planet-open` (aria-label `Planet map of <name>`, title "Planet map"), whose click doesn't reach the row.
  - `PanelDeps`: `mapShown` becomes `mapMode: () => ViewMode`; new `onPlanetToggle: () => void`, `planetAvailable: () => boolean`, `planetTitle: () => { name: string; tagline: string } | null`. `SystemPanel.refreshHeader(): void` swaps only the header element. Header buttons: galaxy `[System map]`; system `[Planet map] [Galaxy map]`, Planet map disabled unless `planetAvailable()`; planet `[System map] [Galaxy map]`, title and tagline from `planetTitle()`.
  - `keys.ts`: `{ id: "planetMap", group: "Panels", label: "Planet map / system map", keys: ["KeyB", ""] }` after `systemMap`.

Behaviour from the spec's Interaction and Commander sections: entry frames the camera about 3 radii out, facing the commander if `commanderOn`, else the facilities' mean direction, else (0, 0); anchor starts at the commander when on the globe, else none; the anchor falls back to none if its facility goes; live updates (one per `commander-surface`, at most once a second) redraw the pin, list distances and open arc; the commander's `PlanetPoint.heading` is the position's heading only while `live`, else null; "last seen HH:MM" on the commander row when `live` is false; double-click and Shift+Enter call `view.turnTo`; the In orbit list holds stations with `body === bodyId` and link `edsm` or `inferred`, fleet carriers only when `carriers()`, place text from `stationPlace`. Readout lines: `body    Mercury (Sol)`, `radius  2,440 km` (or `unknown`), `height  <camera height above the surface>`, `anchor  <name>` when set, `cmdr    -50.5409, -41.7654 · landed` when on the globe.

main.ts: create `PlanetLayer($("poi-labels"))` into `view.planet`, `PlanetList`, `PlanetMapUi`; pass `planet` to `SystemMapUi`; `onModeChange(mode)` toggles `system-mode` for `system` and `planet`, keeps the system layers panel, and updates help (`PLANET_HELP = "Drag to turn the planet · scroll to zoom · click to measure from · double-click to face"`); fetch `commanderSurface()` at start and subscribe with `onCommanderSurface`, both feeding `systemMapUi.setCommanderSurface`; `keyboard.on("planetMap", () => systemMapUi.active && systemMapUi.togglePlanet())`; the Esc capture handler calls `systemMapUi.back()`; `onFrame` runs the system map's branch for `system` and `planet`; `systemList`'s `onPlanet` opens the planet. M still goes straight to the galaxy.

- [ ] **Step 1: Implement `PlanetMapUi`.**
- [ ] **Step 2: Implement the `SystemMapUi`, `SystemList`, `SystemPanel` and keys changes.**
- [ ] **Step 3: Wire `main.ts`.**
- [ ] **Step 4: Verify**

Run: `pnpm --dir app typecheck && pnpm --dir app build`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add app/src
git commit -m "Planet map: open a planet or moon from the system map"
```

---

### Task 10: Docs, smoke check, gates

**Files:**
- Modify: `README.md`, `CHANGELOG.md`
- Create (not committed): `$SCRATCH/smoke/smoke.mjs`, `$SCRATCH/smoke/fixtures/*.json`

- [ ] **Step 1: Docs.** README: a "Planet map" section after "System map": opening it (Planet map button, the globe button on a row, B), Esc and M, the globe and grid, facility markers and their kinds, surface distances and bearings from an anchor, the commander from `Status.json` (live, or last seen), stations in orbit listed not drawn, no geography; add B to the keyboard table after M; in "Data and credits", surface coordinates from Spansh's dump and EDSM's station list. CHANGELOG: an `## Unreleased` section with a **Planet map** entry in the house style of 0.4.0's.

- [ ] **Step 2: Smoke check with a mocked backend.** Produce the `system_map` JSON for Sol from the fixture with a throwaway `#[test] #[ignore]` that prints `serde_json::to_string(&build(...))` (delete it after). Copy it with Mercury's `radiusLs` set to null as a second fixture. `smoke.mjs`: start `pnpm --dir app dev` (port 1420), launch Playwright Chromium, `addInitScript` defining `window.__TAURI_INTERNALS__` that answers `get_settings` (defaults), `dataset_info` (`{state:"missing", dir:""}`), `system_details` (empty), `search_systems` (Sol), `system_map` (the fixture), `commander_surface` (Mercury, Walz Depot's coordinates, `id64` "10477373803", `live: true`, state `landed`), and `null` otherwise. Hide `#setup` if it covers the panels. Then assert:
  - search Sol, System map, click Mercury's row, then **Planet map**: the Bodies tab shows "You (landed)" first with "anchor", then "Surface (3)" with Ehrlich City reading "2,011 km" and "233°"; the header reads "Mercury";
  - "In orbit" lists Daedalus with "inferred";
  - hovering Ehrlich City's row shows the arc label containing "2,011 km";
  - with `commander_surface` answering another `id64`: no "You" row, and the note "Click a facility to measure from it.";
  - with the no-radius fixture and no commander: rows read no distances and the note says "radius unknown";
  - Esc returns to the system map (Bodies list of the system, the system camera as it was: compare `view.camera.position` before and after via a `window.__view` debug handle if one exists, else the HUD's `range` line); a second Esc returns to the galaxy; from the planet map, M goes straight to the galaxy;
  - B toggles the planet map for the anchor;
  - no console errors.
  Take a screenshot of the planet map at deviceScaleFactor 2 for the user.

Run: `node $SCRATCH/smoke/smoke.mjs`
Expected: all assertions pass; screenshot written.

- [ ] **Step 3: Gates**

Run: `pnpm --dir app build && cargo clippy --workspace --all-targets --locked -- -D warnings && cargo test --workspace --locked` (or the galaxy-core-only fallback plus CI)
Expected: all pass.

- [ ] **Step 4: Commit and push**

```bash
git add README.md CHANGELOG.md
git commit -m "Document the planet map"
git push -u origin claude/funny-cerf-ux9f1i
```

Then confirm CI's check runs on the pushed commit pass (`gh api repos/coyoteware/StellarCartography/commits/<sha>/check-runs`).

- [ ] **Step 5: In-game check (the user).** Landed near a settlement, compare the planet map's distance and bearing to it with the ship's or SRV's navigation readout. A mismatch in bearing by mirror (e.g. 233° vs 127°) means the east axis is flipped.
