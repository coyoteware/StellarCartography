# System Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A System map mode: from a system's details, switch the main view to a true-scale 3D orrery of that system's bodies and stations, positioned for now, with distances from a chosen anchor and a body/station list in the pane.

**Architecture:** Rust (`galaxy-core::orrery`) parses Spansh's per-system dump and EDSM's bodies/stations, builds the body tree, computes every position and orbit ellipse for a given time with the verified conventions, links stations to bodies, and orders the list. The Tauri backend fetches and caches the raw answers like system details do and exposes one command, `system_map`. The web view adds a second mode to `View` that renders a system scene into the same canvas, a `SystemLayer` that draws markers, orbits, rings, labels and the anchor line, and a `SystemMapUi` controller tying the map, the pane's Bodies tab, keys and HUD together.

**Tech Stack:** Rust (serde, anyhow, rusqlite, reqwest via the existing `Online`), Tauri 2, TypeScript, three.js 0.186, Vite.

**Spec:** `docs/superpowers/specs/2026-11-30-system-map-design.md`

## Global Constraints

- Distances are true, in light-seconds; never log-scaled or schematic. 1 AU = 499.004784 ls; 1 ls = 299,792.458 km.
- Orbit conventions exactly as the spec's "Orbit conventions (verified)" section; the verification test (Task 2) must pass at ≤ 0.05 ls per body.
- Lookups follow `Settings.details_source` (`OnlineSource::Spansh | Edsm | Off`); `Off` makes no request.
- Cache: the existing `details-cache.sqlite` `remote` table, one-hour freshness (`FRESH`), stale copy on failure, `RemoteStatus` per site; the shared `Online::get` (user agent, 250 ms gap per site).
- Store the Spansh dump slimmed (only the fields the map parses), never the 1–3 MB raw answer.
- No TypeScript test runner exists; logic worth testing goes in Rust. TS is verified by `pnpm --dir app typecheck`, `pnpm --dir app build` and the Playwright smoke check (Task 8).
- CI gates: `cargo clippy --workspace --all-targets --locked -- -D warnings`, `cargo test --workspace --locked`, `pnpm --dir app build`.
- Colour is never the only cue (shape and label carry kinds). Follow `style.css` tokens; no new colours outside it except star-class colours from `overlays.ts` (`STAR_SEQUENCE`, `starClass`).
- Code comments and docs credit the orbit conventions to sdangit/orrery's research (MIT); the code is our own.

## Review Focus

1. **A system with only its main star** (Pyramio XY-A c2, one body; or Spansh lists the star with no orbit and nothing else): map shows the star and "No other bodies recorded", list has one row, no crash in tree, ellipse or label code.
2. **Systems Spansh doesn't know or that fail** (404 / JSON `{"error":…}` 500 / offline): falls back to EDSM, then to a stale cached copy, then shows the error with "Try again"; `Off` shows the "lookups are off" message without a request.
3. **Bodies without orbital elements** (partial scans; EDSM-only answers lacking `meanAnomaly`): placed per spec, flagged `positionKnown: false` / `approximate: true`, drawn hollow and labelled; never NaN positions.
4. **Huge and crowded systems** (Colonia: 171 carriers; Sol: Persephone at ~484,000 ls and moons at ~1 ls): carriers hidden by default; labels never overlap; markers don't jitter when zoomed on a far body (origin rebasing).
5. **Leaving and re-entering**: Esc, M, Galaxy map, choosing another system, closing the details: galaxy camera restored exactly; timers and hover state cleared; a late `system_map` answer for a system no longer shown is dropped.

Tests pinning these are in Tasks 1, 3, 4 (Rust) and the Task 8 smoke script.

---

## File Structure

| File | Responsibility |
|---|---|
| `crates/galaxy-core/src/orrery/mod.rs` | Input and output types, `build()` (positions, ellipses, stations, list order) |
| `crates/galaxy-core/src/orrery/kepler.rs` | Vector/matrix helpers, Kepler solver, body tree, frames, binary rule |
| `crates/galaxy-core/src/orrery/spansh.rs` | Spansh dump: URL, `parse`, `slim` |
| `crates/galaxy-core/src/orrery/edsm.rs` | EDSM bodies + stations: URLs, `parse`, `station_bodies` |
| `crates/galaxy-core/src/orrery/fixtures/*.json` | Slimmed Spansh dumps for tests |
| `app/src-tauri/src/details.rs` | `Online::system_map` lookup and caching |
| `app/src-tauri/src/lib.rs` | `system_map` command |
| `app/src-tauri/src/settings.rs` | `ViewSettings.carriers` |
| `app/src/api.ts` | TS mirror types, `systemMap()`, `ViewSettings.carriers` |
| `app/src/renderer/view.ts` | `mode`, `system` scene, enter/leave, system-mode render and clipping |
| `app/src/renderer/system.ts` | `SystemLayer`: markers, orbits, rings, labels, anchor/hover line, picking, origin |
| `app/src/ui/system-format.ts` | Distance formatting, glyph names, hover text |
| `app/src/ui/system-list.ts` | Bodies tab list |
| `app/src/ui/system-map.ts` | `SystemMapUi` controller |
| `app/src/ui/details.ts` | Header button, Bodies/Details tabs |
| `app/src/ui/hud.ts` | System-mode readout |
| `app/src/keys.ts` | `systemMap` action |
| `app/src/main.ts` | Wiring: pointer routing, Esc, selection, layers |
| `app/index.html`, `app/src/style.css` | Layers system section, tabs, list, button |
| `README.md`, `CHANGELOG.md` | Docs |

---

### Task 1: Orrery model and Spansh parsing

**Files:**
- Create: `crates/galaxy-core/src/orrery/mod.rs`, `crates/galaxy-core/src/orrery/spansh.rs`, `crates/galaxy-core/src/orrery/kepler.rs` (empty module for now), `crates/galaxy-core/src/orrery/fixtures/{sol,hip49987,shinrarta,colonia,maia,single}.json`
- Modify: `crates/galaxy-core/src/lib.rs` (add `pub mod orrery;` and a doc bullet)

**Interfaces:**
- Produces (in `orrery`, all `#[derive(Debug, Clone, PartialEq)]`, output types also `Serialize` with `#[serde(rename_all = "camelCase")]`):
  - `pub enum BodyKind { Star, Planet, Barycentre }` (`#[serde(rename_all = "lowercase")]`)
  - `pub struct Orbit { pub a_ls: f64, pub e: f64, pub inclination: f64, pub node: f64, pub periapsis: f64, pub mean_anomaly: f64, pub epoch: f64, pub period_s: f64 }` — angles in degrees as the sources give them; `epoch` unix seconds; `period_s` signed.
  - `pub struct Ring { pub name: String, pub kind: Option<String>, pub inner_ls: f64, pub outer_ls: f64 }` (Serialize)
  - `pub struct Body { pub body_id: u32, pub name: String, pub kind: BodyKind, pub subtype: Option<String>, pub main_star: bool, pub parents: Vec<u32>, pub radius_ls: Option<f64>, pub axial_tilt: f64, pub orbit: Option<Orbit>, pub rings: Vec<Ring>, pub landable: bool, pub distance_ls: Option<f64>, pub distance_at: Option<f64> }` — `parents` nearest first (body ids, barycentres included).
  - `pub struct StationRec { pub name: String, pub kind: Option<String>, pub max_pad: Option<String>, pub market_id: Option<u64>, pub distance_ls: Option<f64>, pub updated_at: Option<f64>, pub surface_body: Option<u32>, pub edsm_body: Option<String>, pub carrier: bool }`
  - `pub struct SystemBodies { pub source: Source, pub as_of: Option<String>, pub approximate: bool, pub system_name: String, pub bodies: Vec<Body>, pub stations: Vec<StationRec> }` (`Source` is `crate::details::Source`)
  - `spansh::url(id64: u64) -> String` = `https://spansh.co.uk/api/dump/{id64}`
  - `spansh::parse(json: &str) -> anyhow::Result<SystemBodies>`
  - `spansh::slim(json: &str) -> anyhow::Result<String>` — re-serialises only the fields `parse` reads; `parse(slim(x)) == parse(x)`.

Units on parse (Spansh dump, camelCase, `{"system": {...}}`): `semiMajorAxis` AU → ls; `orbitalPeriod` days → s; `radius` km → ls (÷ 299,792.458); `solarRadius` × 695,700 km → ls; ring/belt `innerRadius`/`outerRadius` metres → ls (÷ 299,792,458); `axialTilt` radians as is (absent → 0); times (`timestamps.meanAnomaly`, `timestamps.distanceToArrival`, station `updateTime`) → unix seconds via `details::unix_from_iso`; `as_of` = the dump's `date` normalised by `details::normalize_time`. A body has an `Orbit` only when `semiMajorAxis`, `orbitalPeriod` (non-zero) and `timestamps.meanAnomaly` are all present; missing angles default to 0. `type: "Barycentre"` → `BodyKind::Barycentre`; stars get `belts` as rings, planets `rings`. Stations nested under a body → `surface_body: Some(bodyId)`; top-level stations → `None`. `kind` via `details::station_kind`; `max_pad` from `landingPads` via the same rule as `details::max_pad` (make it `pub(crate)` if needed) then `details::pad_for_kind`; `carrier` when kind is `"Fleet carrier"`. `approximate: false`.

- [ ] **Step 1: Create the fixtures**

Run (fetches live dumps; the content changes daily, which the self-consistency tests in Task 2 don't mind):

```bash
mkdir -p crates/galaxy-core/src/orrery/fixtures
for p in sol:10477373803 hip49987:869521148275 shinrarta:3932277478106 colonia:3238296097059 maia:8216113749 single:634010113794; do
  curl -s --compressed "https://spansh.co.uk/api/dump/${p#*:}" -o "/tmp/${p%%:*}.raw.json"
done
```

Then, once `slim` exists (Step 4), write each fixture as `slim(raw)` pretty-printed — add a one-off `#[test] #[ignore] fn write_fixtures()` that reads `/tmp/<name>.raw.json` and writes `src/orrery/fixtures/<name>.json`, run it with `cargo test -p galaxy-core write_fixtures -- --ignored`, then delete that test. Each fixture must stay under 250 KB.

- [ ] **Step 2: Write the failing tests** in `spansh.rs` `#[cfg(test)] mod tests`:

```rust
#[test]
fn parses_sol() {
    let s = parse(include_str!("fixtures/sol.json")).unwrap();
    assert_eq!(s.system_name, "Sol");
    let sol = s.bodies.iter().find(|b| b.name == "Sol").unwrap();
    assert!(sol.main_star && sol.orbit.is_none() && sol.kind == BodyKind::Star);
    assert!(!sol.rings.is_empty(), "the asteroid belt");
    let earth = s.bodies.iter().find(|b| b.name == "Earth").unwrap();
    let o = earth.orbit.as_ref().unwrap();
    assert!((o.a_ls - 499.0).abs() < 1.0);
    assert!((o.period_s / 86_400.0 - 365.256).abs() < 0.01);
    assert_eq!(earth.parents, [0]);
    let moon = s.bodies.iter().find(|b| b.name == "Moon").unwrap();
    assert_eq!(moon.parents, [3, 0]);
    let triton = s.bodies.iter().find(|b| b.name == "Triton").unwrap();
    assert!(triton.orbit.as_ref().unwrap().period_s < 0.0, "retrograde kept");
    assert!(s.stations.iter().any(|st| st.surface_body.is_some()));
    assert!(s.stations.iter().any(|st| st.surface_body.is_none() && st.distance_ls.is_some()));
}

#[test]
fn parses_barycentres_and_single_star() {
    let s = parse(include_str!("fixtures/hip49987.json")).unwrap();
    assert!(s.bodies.iter().any(|b| b.kind == BodyKind::Barycentre && b.orbit.is_some()));
    let one = parse(include_str!("fixtures/single.json")).unwrap();
    assert_eq!(one.bodies.len(), 1);
    assert!(one.bodies[0].main_star);
}

#[test]
fn slim_round_trips_and_shrinks() {
    let raw = include_str!("fixtures/sol.json");
    let slim = slim(raw).unwrap();
    assert_eq!(parse(&slim).unwrap(), parse(raw).unwrap());
    assert!(!slim.contains("\"market\""));
}

#[test]
fn rejects_unexpected_shapes() {
    assert!(parse(r#"{"error":"Not found"}"#).is_err());
    assert!(parse("<html>").is_err());
}
```

(The Step 1 fixtures are already slimmed, so `slim_round_trips_and_shrinks` also asserts that slimming is idempotent.)

- [ ] **Step 3: Run to verify they fail**

Run: `cargo test -p galaxy-core orrery`
Expected: compile errors (module missing).

- [ ] **Step 4: Implement** the types in `mod.rs` and `parse`/`slim`/`url` in `spansh.rs` with private serde structs carrying `#[derive(Deserialize, Serialize)] #[serde(rename_all = "camelCase")]` and `skip_serializing_if = "Option::is_none"`, so `slim` is `serde_json::to_string(&serde_json::from_str::<Dump>(json)?)`. Then run Step 1's fixture writer.

- [ ] **Step 5: Run the tests**

Run: `cargo test -p galaxy-core orrery`
Expected: PASS (4 tests).

- [ ] **Step 6: Commit**

```bash
git add crates/galaxy-core/src/lib.rs crates/galaxy-core/src/orrery
git commit -m "Orrery model and Spansh dump parsing"
```

---

### Task 2: Positions with the verified orbit conventions

**Files:**
- Modify: `crates/galaxy-core/src/orrery/kepler.rs`

**Interfaces:**
- Consumes: `Body`, `Orbit`, `BodyKind` (Task 1).
- Produces:
  - `pub type V3 = [f64; 3];`
  - `pub struct Ellipse { pub centre: V3, pub u: V3, pub v: V3 }` (Serialize, camelCase) — point at θ is `centre + u cos θ + v sin θ`.
  - `pub struct Tree { … }` with
    - `pub fn new(bodies: &[Body]) -> Tree` — resolves parents (barycentre parents from the entry after them in any child's `parents`; ids only named in `parents` become implicit barycentres without orbits); never panics on cycles or missing ids (treat as root).
    - `pub fn position(&self, body_id: u32, t: f64) -> V3`
    - `pub fn ellipse(&self, body_id: u32, t: f64) -> Option<Ellipse>` — `None` for bodies without an orbit.
    - `pub fn child_axes(&self, body_id: u32) -> [V3; 2]` — x and y columns of the frame the body passes to its children (`F·B·Rx(−tilt)`; identity for the orbit-less root); rings lie in this plane.
    - `pub fn main_star(&self) -> Option<u32>`
    - `pub fn parent(&self, body_id: u32) -> Option<u32>`

The maths, exactly as the spec's "Orbit conventions (verified)":

```text
B(n)            = Rz(−Ω) · Rx(−i) · Rz(−ω)                      (degrees → radians)
M(t)            = M0 + 360° · (t − epoch) / P                    (P signed)
E               : E − e·sin E = M   (Newton from E0 = M + e·sin M, ≤ 30 iterations, |ΔE| < 1e-12)
offset(n, t)    = F_n · B(n) · [a(cos E − e), a·√(1−e²)·sin E, 0]
F_n             = inherited frame for n, after the binary rule
F_child(n)      = F_n · B(n) · Rx(−axialTilt_n)                  (root without orbit passes the identity)
binary rule     : if parent(n) is a barycentre and exactly one pair among its Star/Barycentre children
                  with orbits (≥ one Star) has |ΔP| ≤ 1e-6·|P|, |Δe| ≤ 1e-5, Δi and ΔΩ within 0.001° (mod 360),
                  Δω within 0.001° of 180° (mod 360), and n is not in it:
                  F_n = F_n · B(lower bodyId of the pair)  (before the offset and before passing on)
ellipse(n, t)   : centre = position(parent) + F_n·B(n)·[−a·e, 0, 0], u = F_n·B(n)·[a, 0, 0], v = F_n·B(n)·[0, a·√(1−e²), 0]
```

- [ ] **Step 1: Write the failing tests** in `kepler.rs`:

```rust
/// Every body's computed distance from the main star at its distance
/// timestamp, against Spansh's own figure.
fn audit(json: &str) -> (f64, String) {
    let s = super::super::spansh::parse(json).unwrap();
    let tree = Tree::new(&s.bodies);
    let main = tree.main_star().unwrap();
    let mut worst = (0.0, String::new());
    for b in &s.bodies {
        let (Some(d), Some(t)) = (b.distance_ls, b.distance_at) else { continue };
        if b.kind == BodyKind::Barycentre || d == 0.0 { continue }
        let err = (dist(tree.position(b.body_id, t), tree.position(main, t)) - d).abs();
        if err > worst.0 { worst = (err, b.name.clone()) }
    }
    worst
}

#[test]
fn reproduces_spansh_distances() {
    for (name, json) in [
        ("Sol", include_str!("fixtures/sol.json")),
        ("HIP 49987", include_str!("fixtures/hip49987.json")),
        ("Shinrarta Dezhra", include_str!("fixtures/shinrarta.json")),
        ("Colonia", include_str!("fixtures/colonia.json")),
        ("Maia", include_str!("fixtures/maia.json")),
    ] {
        let (err, body) = audit(json);
        assert!(err <= 0.05, "{name}: {body} off by {err} ls");
    }
}

#[test]
fn ellipse_passes_through_the_body() {
    let s = super::super::spansh::parse(include_str!("fixtures/sol.json")).unwrap();
    let tree = Tree::new(&s.bodies);
    let t = 1_796_000_000.0;
    for b in s.bodies.iter().filter(|b| b.orbit.is_some()) {
        let el = tree.ellipse(b.body_id, t).unwrap();
        let p = tree.position(b.body_id, t);
        // Some θ puts the ellipse on the body: sample finely.
        let min = (0..3600).map(|k| { let th = k as f64 * std::f64::consts::TAU / 3600.0;
            dist(add(el.centre, add(scale(el.u, th.cos()), scale(el.v, th.sin()))), p) })
            .fold(f64::INFINITY, f64::min);
        let a = b.orbit.as_ref().unwrap().a_ls;
        assert!(min <= a * 0.002 + 1e-6, "{} is {min} ls off its orbit", b.name);
    }
}

#[test]
fn survives_broken_trees() {
    let mut s = super::super::spansh::parse(include_str!("fixtures/sol.json")).unwrap();
    s.bodies[5].parents = vec![999];            // unknown parent
    s.bodies[6].parents = vec![s.bodies[6].body_id]; // itself
    let tree = Tree::new(&s.bodies);
    for b in &s.bodies { assert!(tree.position(b.body_id, 0.0).iter().all(|v| v.is_finite())) }
}
```

- [ ] **Step 2: Run to verify they fail**

Run: `cargo test -p galaxy-core kepler`
Expected: compile errors (`Tree` undefined).

- [ ] **Step 3: Implement `Tree` and helpers** (`add`, `scale`, `dist`, `mat_mul`, `mat_vec`, `rx`, `rz` as private `fn`s on `[f64; 3]` / `[[f64; 3]; 3]`). Cache each body's `F_n` (frame before its own basis) and the composed `F_n·B(n)` at construction; positions walk the chain per call.

- [ ] **Step 4: Run the tests**

Run: `cargo test -p galaxy-core kepler -- --nocapture`
Expected: PASS. If `reproduces_spansh_distances` fails, the conventions are mis-transcribed: compare against the spec section line by line; do not loosen the 0.05 ls bound.

- [ ] **Step 5: Commit**

```bash
git add crates/galaxy-core/src/orrery/kepler.rs
git commit -m "Orrery positions: the game's orbit conventions, verified against Spansh distances"
```

---

### Task 3: EDSM bodies and stations

**Files:**
- Modify: `crates/galaxy-core/src/orrery/edsm.rs` (create), `crates/galaxy-core/src/orrery/mod.rs` (`pub mod edsm;`)

**Interfaces:**
- Produces:
  - `edsm::urls(id64: Option<u64>, name: &str) -> [String; 2]` — `{BASE}/api-system-v1/bodies?{q}` and `{BASE}/api-system-v1/stations?{q}`, `q` as in `details::edsm::urls` (`systemId64=` preferred, else `systemName=` url-encoded).
  - `edsm::parse(bodies: &str, stations: &str) -> anyhow::Result<SystemBodies>` — `source: Source::Edsm`, `approximate: true`; `[]`/`{}` answers → empty `SystemBodies` (not an error); malformed JSON → error.
  - `edsm::station_bodies(stations: &str) -> anyhow::Result<Vec<(String, String)>>` — (station name, body name) for stations EDSM links to a body.

EDSM units: `semiMajorAxis` AU, `orbitalPeriod` days, `radius` km (planets), `solarRadius` (stars), ring `innerRadius`/`outerRadius` km, times `"2026-11-28 10:52:12"` UTC (`details::normalize_time`). No `meanAnomaly`/`ascendingNode`: build `Orbit` with both 0 and `epoch` = the body's `updateTime` (or 0). EDSM lists no barycentres; `parents` entries keyed `"Null"` still name them. `edsm_body` = the station's `body.name`. Distance timestamps: `distance_at` = body `updateTime`.

- [ ] **Step 1: Write the failing tests** with inline fixtures trimmed from live answers (`api-system-v1/bodies?systemId64=869521148275`: the A star, the B star, AB 1 and AB 1 a with their `parents`, `semiMajorAxis`, `orbitalPeriod`, `orbitalEccentricity`, `orbitalInclination`, `argOfPeriapsis`, `axialTilt`, `radius`/`solarRadius`, one ring, `updateTime`; `api-system-v1/stations?systemId64=10477373803`: Daedalus with `body`, the Li Qing Jao megaship without):

```rust
#[test]
fn parses_bodies_as_approximate() {
    let s = parse(BODIES, STATIONS).unwrap();
    assert!(s.approximate && s.source == Source::Edsm);
    let a = s.bodies.iter().find(|b| b.name == "HIP 49987 A").unwrap();
    assert_eq!(a.parents, [1, 0], "Null parents kept as barycentre ids");
    let o = a.orbit.as_ref().unwrap();
    assert_eq!((o.node, o.mean_anomaly), (0.0, 0.0));
    assert!(s.bodies.iter().any(|b| !b.rings.is_empty()));
    let tree = super::kepler::Tree::new(&s.bodies);
    for b in &s.bodies { assert!(tree.position(b.body_id, 0.0).iter().all(|v| v.is_finite())) }
}

#[test]
fn links_stations_by_body_name() {
    let links = station_bodies(STATIONS).unwrap();
    assert!(links.contains(&("Daedalus".into(), "Earth".into())));
    assert!(!links.iter().any(|(s, _)| s.starts_with("Rescue Ship")));
}

#[test]
fn unknown_systems_are_empty_not_errors() {
    let s = parse("[]", "{}").unwrap();
    assert!(s.bodies.is_empty() && s.stations.is_empty());
    assert!(parse("<html>", "[]").is_err());
}
```

- [ ] **Step 2: Run to verify they fail**

Run: `cargo test -p galaxy-core orrery::edsm`
Expected: compile errors.

- [ ] **Step 3: Implement** with private serde structs (reuse `details::edsm`'s `lenient`/`object` approach: make them `pub(crate)` in `details::edsm` rather than copying).

- [ ] **Step 4: Run the tests**

Run: `cargo test -p galaxy-core orrery`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/galaxy-core/src
git commit -m "Orrery: EDSM bodies and station links"
```

---

### Task 4: The map: stations, list order, short names, `build`

**Files:**
- Modify: `crates/galaxy-core/src/orrery/mod.rs`

**Interfaces:**
- Consumes: `Tree` (Task 2), `SystemBodies` (Task 1), `RemoteStatus` (`crate::details`).
- Produces (Serialize, camelCase):
  - `pub enum StationLink { Surface, Edsm, Inferred, Unknown }` (lowercase)
  - `pub struct MapBody { pub body_id: u32, pub name: String, pub short_name: String, pub kind: BodyKind, pub subtype: Option<String>, pub main_star: bool, pub list_parent: Option<u32>, pub depth: u32, pub position: V3, pub orbit: Option<Ellipse>, pub radius_ls: Option<f64>, pub rings: Vec<Ring>, pub ring_axes: [V3; 2], pub landable: bool, pub position_known: bool }`
  - `pub struct MapStation { pub name: String, pub kind: Option<String>, pub max_pad: Option<String>, pub market_id: Option<u64>, pub body: Option<u32>, pub link: StationLink, pub carrier: bool, pub position: V3 }`
  - `pub struct SystemMap { pub source: Option<Source>, pub as_of: Option<String>, pub at: String, pub approximate: bool, pub bodies: Vec<MapBody>, pub stations: Vec<MapStation>, pub remote: Vec<RemoteStatus> }` — `at` ISO (`details::iso_from_unix`); `remote` filled by the caller.
  - `pub fn build(input: &SystemBodies, at: f64) -> SystemMap`
  - `pub fn apply_edsm_links(input: &mut SystemBodies, links: &[(String, String)])` — sets `edsm_body` on stations whose name matches (case-insensitive).
  - `pub fn short_name(system: &str, body: &str) -> String`

Rules:
- `bodies` excludes barycentres and is in **list order**: depth-first from the roots, siblings by `body_id`; a body's `list_parent` is its nearest non-barycentre ancestor, `depth` the number of non-barycentre ancestors (main star of a single-star system: 0; its planets: 1; their moons: 2; circumbinary planets under a root barycentre: 0).
- `position_known: false` for a non-root body without an orbit; its `position` = main star position + `[distance_ls or 0, 0, 0]`.
- `short_name`: `"Sol A 1 a"` in `"Sol"` → `"A 1 a"`; `"Sol"` → `"Sol"`; `"Earth"` → `"Earth"`; prefix must be followed by a space; case-insensitive prefix match, original case kept.
- Stations: surface → `body = surface_body`, `link = Surface`. Otherwise with `distance_ls` and `updated_at`: candidates = non-barycentre bodies whose distance from the main star at `updated_at` is within 5 ls of `distance_ls`; EDSM-named body among candidates → `Edsm`; else the nearest by |Δ| → `Inferred` (even if outside 5 ls). Without a distance: EDSM-named body → `Edsm`, else `Unknown` at the main star. `position` = that body's position at `at`.
- `approximate` from the input. `source: Some(input.source)`.

- [ ] **Step 1: Write the failing tests** in `mod.rs`:

```rust
#[test]
fn short_names() {
    assert_eq!(short_name("Sol", "Sol"), "Sol");
    assert_eq!(short_name("Maia", "Maia A 2 a"), "A 2 a");
    assert_eq!(short_name("Sol", "Earth"), "Earth");
    assert_eq!(short_name("Col 285 Sector AB-C d1", "Col 285 Sector AB-C d1 3"), "3");
    assert_eq!(short_name("Hip", "Hipparchus"), "Hipparchus");
}

#[test]
fn list_order_and_depth() {
    let m = build(&spansh::parse(include_str!("fixtures/sol.json")).unwrap(), 1_796_000_000.0);
    let names: Vec<_> = m.bodies.iter().map(|b| b.name.as_str()).collect();
    let i = |n: &str| names.iter().position(|x| *x == n).unwrap();
    assert_eq!(names[0], "Sol");
    assert!(i("Earth") < i("Moon") && i("Moon") < i("Mars"));
    let moon = &m.bodies[i("Moon")];
    assert_eq!((moon.depth, moon.list_parent), (2, Some(3)));
    assert!(m.bodies.iter().all(|b| b.kind != BodyKind::Barycentre));
    let pluto = &m.bodies[i("Pluto")];
    assert_eq!((pluto.depth, pluto.list_parent), (1, Some(0)), "barycentre skipped");
}

#[test]
fn stations_follow_fresh_distances_over_stale_links() {
    let mut s = spansh::parse(include_str!("fixtures/sol.json")).unwrap();
    // EDSM says Daedalus orbits Earth; Spansh's distance puts it at Mercury.
    apply_edsm_links(&mut s, &[("Daedalus".into(), "Earth".into())]);
    let m = build(&s, 1_796_000_000.0);
    let daedalus = m.stations.iter().find(|x| x.name == "Daedalus").unwrap();
    let mercury = m.bodies.iter().find(|b| b.name == "Mercury").unwrap();
    assert_eq!((daedalus.body, daedalus.link), (Some(mercury.body_id), StationLink::Inferred));
    assert!(m.stations.iter().any(|x| x.link == StationLink::Surface));
}

#[test]
fn single_star_and_unknown_positions() {
    let m = build(&spansh::parse(include_str!("fixtures/single.json")).unwrap(), 0.0);
    assert_eq!(m.bodies.len(), 1);
    assert_eq!(m.bodies[0].position, [0.0; 3]);
    let mut s = spansh::parse(include_str!("fixtures/sol.json")).unwrap();
    let mars = s.bodies.iter_mut().find(|b| b.name == "Mars").unwrap();
    mars.orbit = None;
    let m = build(&s, 0.0);
    let mars = m.bodies.iter().find(|b| b.name == "Mars").unwrap();
    assert!(!mars.position_known && mars.position.iter().all(|v| v.is_finite()));
}

#[test]
fn serialises_for_the_web_view() {
    let m = build(&spansh::parse(include_str!("fixtures/colonia.json")).unwrap(), 0.0);
    let json = serde_json::to_value(&m).unwrap();
    assert!(json["bodies"][0]["shortName"].is_string());
    assert!(json["stations"].as_array().unwrap().iter().any(|s| s["carrier"] == true));
    assert_eq!(json["bodies"][0]["kind"], "star");
}
```

- [ ] **Step 2: Run to verify they fail**

Run: `cargo test -p galaxy-core orrery`
Expected: compile errors.

- [ ] **Step 3: Implement** `build`, `apply_edsm_links`, `short_name`.

- [ ] **Step 4: Run the tests and clippy**

Run: `cargo test -p galaxy-core && cargo clippy -p galaxy-core --all-targets -- -D warnings`
Expected: PASS, no warnings.

- [ ] **Step 5: Commit**

```bash
git add crates/galaxy-core/src/orrery
git commit -m "Orrery map: station linking, list order, short names"
```

---

### Task 5: Backend lookup, cache and command; `carriers` setting

**Files:**
- Modify: `app/src-tauri/src/details.rs`, `app/src-tauri/src/lib.rs`, `app/src-tauri/src/settings.rs`

**Interfaces:**
- Consumes: `orrery::{spansh, edsm, build, apply_edsm_links, SystemBodies, SystemMap}`.
- Produces:
  - `pub struct MapLookup { pub bodies: Option<SystemBodies>, pub remote: Vec<RemoteStatus> }`
  - `impl Online { pub async fn system_map(&self, first: OnlineSource, id64: Option<u64>, name: &str, refresh: bool) -> MapLookup }`
  - Tauri command `system_map(id64: Option<String>, name: String, refresh: bool) -> CmdResult<SystemMap>` (registered in `generate_handler!`), building at the current time.
  - `ViewSettings.carriers: bool`, default `false` (keep the struct's existing serde defaulting so older settings files load).

Behaviour, mirroring `lookup`/`lookup_one`:
- Order: `Spansh → [Spansh, Edsm]`, `Edsm → [Edsm, Spansh]`, `Off → MapLookup { bodies: None, remote: vec![] }` with no request.
- Cache keys: Spansh `bodies:{id64}` (Spansh needs an id64, as in `lookup_one`); EDSM `bodies:{id64}` or `bodies:name:{lowercase name}`, the body storing `{"bodies": "...", "stations": "..."}` (a private `EdsmMapBody`, like `EdsmBody`). Spansh bodies stored as `spansh::slim(raw)`; parse before storing.
- Fresh (< `FRESH`) and not `refresh` → served from cache; fetch failure → stale cached copy with an `ok: false` status naming its date; `NotFound` / empty answer → `missing: true`; first good answer wins, the next site is only tried when the first failed or was missing.
- When Spansh answered, also get EDSM's station list for links (cache key `map-stations:{key}`, same freshness); its failure only logs (`eprintln!`) and changes nothing else. Apply with `apply_edsm_links`.
- `remote` statuses as `RemoteStatus`.

- [ ] **Step 1: Write the failing tests** in `details.rs` `mod tests`, using the cache to avoid network (as `fresh_cache_is_served_without_a_request` does):

```rust
#[test]
fn map_off_makes_no_requests() {
    let dir = tempfile::tempdir().unwrap();
    let online = Online::new(&dir.path().join("c.sqlite"));
    let m = tauri::async_runtime::block_on(online.system_map(OnlineSource::Off, Some(1), "x", false));
    assert!(m.bodies.is_none() && m.remote.is_empty());
}

#[test]
fn map_served_from_fresh_cache() {
    let dir = tempfile::tempdir().unwrap();
    let online = Online::new(&dir.path().join("c.sqlite"));
    let body = galaxy_core::orrery::spansh::slim(SINGLE).unwrap();
    online.store(Source::Spansh, "bodies:634010113794", &body);
    online.store(Source::Edsm, "map-stations:634010113794", "{}");
    let m = tauri::async_runtime::block_on(online.system_map(OnlineSource::Spansh, Some(634010113794), "Pyramio XY-A c2", false));
    assert_eq!(m.bodies.unwrap().bodies.len(), 1);
    assert!(m.remote[0].ok && !m.remote[0].missing);
}

#[test]
fn map_cache_keys_dont_collide_with_details() {
    let dir = tempfile::tempdir().unwrap();
    let online = Online::new(&dir.path().join("c.sqlite"));
    online.store(Source::Spansh, "7", r#"{"record":{"id64":7,"name":"X"}}"#);
    assert!(online.cached(Source::Spansh, "bodies:7").is_none());
}
```

with `const SINGLE: &str = include_str!("../../../crates/galaxy-core/src/orrery/fixtures/single.json");`. In `settings.rs` tests (or a new one): `assert!(!ViewSettings::default().carriers)` and that a settings JSON without `carriers` still loads.

- [ ] **Step 2: Run to verify they fail**

Run: `cargo test -p stellar-cartography details`
Expected: compile errors.

- [ ] **Step 3: Implement** `system_map`, the command, the setting.

- [ ] **Step 4: Run the full Rust gates**

Run: `cargo test --workspace --locked && cargo clippy --workspace --all-targets --locked -- -D warnings`
Expected: all pass, no warnings.

- [ ] **Step 5: Commit**

```bash
git add app/src-tauri/src
git commit -m "Backend: system_map lookup with Spansh dump, EDSM fallback and links"
```

---

### Task 6: View system mode and `SystemLayer`

**Files:**
- Modify: `app/src/api.ts`, `app/src/renderer/view.ts`
- Create: `app/src/renderer/system.ts`

**Interfaces:**
- Consumes: `system_map` (Task 5).
- Produces:
  - `api.ts`: TS mirrors `BodyKind = "star" | "planet" | "barycentre"`, `StationLink = "surface" | "edsm" | "inferred" | "unknown"`, `Ellipse`, `MapRing` (Rust `Ring`), `MapBody`, `MapStation`, `SystemMap` (fields exactly the Rust camelCase names; `V3 = [number, number, number]`); `systemMap(id64: string | null, name: string, refresh = false) => invoke<SystemMap>("system_map", { id64, name, refresh })`; `ViewSettings.carriers: boolean`.
  - `view.ts`: `export type ViewMode = "galaxy" | "system"`; `readonly system: THREE.Scene`; `get mode(): ViewMode`; `enterSystem(): void` (saves camera position, target, near, far, `minDistance`, `maxDistance`; sets `minDistance = 1e-4`, `maxDistance = 5e6`; mode `"system"`); `leaveSystem(): void` (restores all of them exactly, cancels any flight, mode `"galaxy"`); `systemExtent: number` (ls, set by the controller). In system mode `render()` clears to the background colour and renders `system` straight to the canvas (no glow/star/tone-map passes), and before rendering sets `near = dist·1e-4`, `far = dist·1e4 + 2·systemExtent` (dist = camera–target distance) and updates the projection. The galaxy path is untouched.
  - `system.ts`: `export type MapKey = \`b${number}\` | \`s${number}\`` (body id / station index) and

```ts
export class SystemLayer {
  readonly object: THREE.Group;          // add to view.system
  constructor(labels: HTMLElement);       // the #poi-labels element
  set(map: SystemMap, showCarriers: boolean): void;
  setCarriers(show: boolean): void;
  setAnchor(key: MapKey): void;
  setHover(key: MapKey | null): void;     // highlights and draws the anchor line
  /** Shifts geometry so `p` (ls, system frame) is the local origin; returns the shift applied. */
  setOrigin(p: V3): V3;
  origin(): V3;
  worldOf(key: MapKey): THREE.Vector3;    // local (origin-shifted) position
  positionOf(key: MapKey): V3;            // system-frame position (for distances)
  pick(camera: THREE.PerspectiveCamera, width: number, height: number, x: number, y: number, radius: number): MapKey | null;
  update(camera: THREE.PerspectiveCamera, width: number, height: number, pixelRatio: number): void; // sizes, fades, labels
  clear(): void;                          // removes geometry and labels
  readonly extent: number;                // max |position| over bodies, ls
}
```

Coordinates: the system frame's orbital plane is its x–y plane with z as the normal; `SystemLayer` maps a system-frame `[x, y, z]` to three.js `(x, z, −y)` (minus the origin), so the plane is horizontal and `View`'s keyboard flight (which keeps to the XZ plane with Y up) works unchanged.

Drawing decisions (from the spec): all system materials `depthTest: false`, draw order by `renderOrder` (rings 0, orbits 1, anchor/hover line 2, markers 3). Markers are one `THREE.Points` with a `ShaderMaterial` drawing a shape per kind by signed distance (as `renderer/poi.ts` does): star = filled circle in its `starClass` colour from `overlays.ts`; planet/moon = filled circle in `--text-muted`-like grey (moons 0.8× size); station = square; carrier = small diamond; `positionKnown: false` / `link: "unknown"` = hollow ring. Base size 10 CSS px, hovered/anchor 1.35×. Once a body's true radius projects larger than its marker, draw a `THREE.Mesh` sphere of `radiusLs` (one shared low-poly geometry, scaled). Orbits: one `THREE.LineLoop` per ellipse (128 segments), colour `--line`, opacity faded to 0 when the ellipse's projected major axis is under 12 px. Rings: `THREE.RingGeometry(inner, outer, 64)` oriented by `ringAxes`, opacity 0.15. Stations draw at their body's position offset 7 CSS px on screen (in `update`, in screen space) so they stay clickable. Labels: DOM elements in the label layer, priority stars → planets → moons → stations, a candidate skipped if its box overlaps a placed one (the `regions.ts` method); moons labelled only once their parent's marker is ≥ 24 px away on screen. Anchor: a ring around its marker in `--accent`. Hover line: `THREE.Line` from anchor to hovered, `--lcars-ice`.

- [ ] **Step 1: Implement `api.ts` additions and `view.ts` mode.**

- [ ] **Step 2: Typecheck**

Run: `pnpm --dir app typecheck`
Expected: no errors.

- [ ] **Step 3: Implement `system.ts`.**

- [ ] **Step 4: Typecheck and build**

Run: `pnpm --dir app build`
Expected: success.

- [ ] **Step 5: Commit**

```bash
git add app/src/api.ts app/src/renderer/view.ts app/src/renderer/system.ts
git commit -m "System map renderer: view mode and SystemLayer"
```

---

### Task 7: Controller, list, details pane, keys, layers, HUD

**Files:**
- Create: `app/src/ui/system-format.ts`, `app/src/ui/system-list.ts`, `app/src/ui/system-map.ts`
- Modify: `app/src/ui/details.ts`, `app/src/ui/hud.ts`, `app/src/keys.ts`, `app/src/main.ts`, `app/index.html`, `app/src/style.css`

**Interfaces:**
- Consumes: `SystemLayer`, `View.enterSystem/leaveSystem/mode/systemExtent` (Task 6), `systemMap()` (Task 6).
- Produces:
  - `system-format.ts`: `formatDistance(ls: number, approx: boolean): string` (≥ 1 ls → `"1,207 ls"`, two decimals under 10: `"4.27 ls"`; < 1 ls → km, `"18,400 km"`; prefix `"≈ "` when `approx`); `kindLabel(b: MapBody | MapStation): string`; `hoverText(target, anchorName, distanceLs, map): string` per the spec example `"Abraham Lincoln · Orbis starport · ≈ 507 ls from Sol · at Earth"`, with `", inferred from distance"` for `link: "inferred"` and `"position unknown"` where flagged.
  - `system-list.ts`: `export type ListOrder = "orbit" | "distance"`; `class SystemList { constructor(root: HTMLElement, deps: { onAnchor(k: MapKey): void; onFly(k: MapKey): void; onHover(k: MapKey | null): void }); render(map: SystemMap, anchor: MapKey, carriers: boolean, order: ListOrder): void; highlight(k: MapKey | null, scroll: boolean): void }` — rows and behaviour exactly as the spec's "Body and station list" (Orbit tree with indentation by `depth`, stations after their body's row with pad letter, "Settlements (n)" folded per body, Distance flat order with "orbits" text, anchor row reads "anchor", `≈` on stations, glyphs matching the map shapes, full name in `title`).
  - `system-map.ts`: `class SystemMapUi { constructor(deps: { view: View; layer: SystemLayer; list: SystemList; panel: SystemPanel; hud: Hud; toasts: Toasts; carriers: () => boolean }); get active(): boolean; enter(system: SystemInfo): void; leave(): void; refresh(): void; setCarriers(on: boolean): void; hover(x: number, y: number): void; click(x: number, y: number): void; dblclick(x: number, y: number): void; frame(): void; hudLines(): string[] }`.
  - `details.ts`: `PanelDeps` gains `onMapToggle: () => void` and `mapShown: () => boolean`; header gets the **System map** / **Galaxy map** button (before ↻); while the map is shown the panel renders a tab row (**Bodies** | **Details**, Bodies on entry) and the Bodies tab hosts the `SystemList` root; `SystemPanel` gains `setMapMode(on: boolean, list: HTMLElement | null): void`; ↻ calls the details reload and, in map mode, `SystemMapUi.refresh()` via a new `onRefresh` dep.
  - `keys.ts`: `{ id: "systemMap", group: "Panels", label: "System map / galaxy map", keys: ["KeyM", ""] }`.
  - `hud.ts`: `updateLines(now: number, dt: number, idle: boolean, lines: string[]): void` used in system mode (fps line first, then `anchor  Sol`, `range   1,234 ls`, `positions as of 21:44`).

Controller behaviour (spec "Interaction"):
- `enter`: `view.enterSystem()`, show loading ("Loading bodies…" in list and a centred map message), call `systemMap`, drop the answer if `leave()` or another `enter()` happened meanwhile (sequence number). On success: `layer.set`, anchor = main star (`b<id>` of `mainStar`, else first body), `setOrigin([0,0,0])`, `view.systemExtent = layer.extent`, camera frames the system from above at 55° elevation at distance `max(extent·2.2, 10)`. `bodies` empty with `remote` all failing → error + "Try again"; `Off` (no remote, no bodies) → "Online lookups are off (Settings → System details)"; one body only → "No other bodies recorded". `approximate` → "Positions approximate: EDSM has no orbital positions" above the list.
- Every 60 s while active: re-call `systemMap(…, false)`, `layer.set` keeping anchor, hover and origin; `view.wake()`.
- `click`: pick → anchor; `list.render` again (distances are from the anchor) and `list.highlight` it. The order chosen in the list stays for the session. `dblclick`: pick → `layer.setOrigin(positionOf(key))`, then `view.flyTo(new Vector3(0,0,0), distance)` with distance = 40 × the body's radius or, without one, a tenth of the distance to its nearest neighbour, at least 0.5 ls; keep the camera's direction. Before `setOrigin`, shift camera and controls target by the returned delta so the view doesn't jump.
- `leave`: clear timer, hover, labels, `layer.clear()`, `view.leaveSystem()`, `panel.setMapMode(false, null)`.
- `hover` on the map and `onHover` from the list both call `layer.setHover` and `list.highlight`; the hover label (`#hover-label`) shows `hoverText`.

`main.ts` wiring:
- Canvas `pointermove`/`pointerup` and a new `dblclick` listener: when `systemMapUi.active`, route to it and return before the galaxy picking.
- `select()`, `selectPoi`, jump keys/buttons (1–5) and the details' close: if active, `systemMapUi.leave()` first.
- Esc: when active and no card is open, leave the map and `preventDefault` so the details panel's Escape handler (which checks `defaultPrevented`) doesn't also close it. Register this listener before `SystemPanel`'s, or give `SystemPanel` a `mapShown()` check.
- `keyboard.on("systemMap", …)`: toggles for `systemPanel.shown`; nothing when no system is selected.
- `view.onFrame`: in system mode skip galaxy layer updates and call `systemMapUi.frame()` and `hud.updateLines(...)` instead of `hud.update`.
- Layers panel: wrap the galaxy rows (checkboxes and `#overlay`, `#commander`) in `<div id="layers-galaxy">` and add `<div id="layers-system" hidden><label><input type="checkbox" id="layer-carriers" /> Fleet carriers</label></div>`; toggle visibility on enter/leave; the checkbox drives `applyView({...viewSettings, carriers})` and `systemMapUi.setCarriers`.
- Help line (`#help`) in system mode: "Drag to rotate · right-drag to pan · scroll to zoom · click to measure from · double-click to fly to".

- [ ] **Step 1: Implement `system-format.ts` and `system-list.ts`; typecheck.**

Run: `pnpm --dir app typecheck` — Expected: no errors.

- [ ] **Step 2: Implement `system-map.ts`, `details.ts`, `hud.ts`, `keys.ts` changes; typecheck.**

- [ ] **Step 3: Wire `main.ts`, `index.html`, `style.css`** (tab row as `.segs` buttons like the jump buttons; list rows reuse `#info-panel` row styles; glyphs as small inline SVGs matching the marker shapes); build.

Run: `pnpm --dir app build` — Expected: success.

- [ ] **Step 4: Commit**

```bash
git add app/src app/index.html
git commit -m "System map: controller, bodies list, pane tabs, key M, layers, HUD"
```

---

### Task 8: Docs and end-to-end check

**Files:**
- Modify: `README.md`, `CHANGELOG.md`
- Create (not committed): `$SCRATCH/smoke/smoke.mjs`, `$SCRATCH/smoke/fixtures/*.json` (`$SCRATCH` = the session scratchpad)

- [ ] **Step 1: Docs.** README: a "System map" section after "System details" (button, M key, Esc, anchor and hover distances, double-click to fly, Bodies list and its two orders, fleet carriers checkbox, stations placed by distance and EDSM's links, "≈" meaning, EDSM fallback approximate, lookups off); add M to the keyboard table; in "Data and credits": Spansh's per-system dump and EDSM's bodies API for the system map, and the orbit conventions credited to [sdangit/orrery](https://github.com/sdangit/orrery)'s research. CHANGELOG: an `## Unreleased` section with a **System map** entry in the house style (see 0.3.0's entries).

- [ ] **Step 2: Smoke check in a browser with a mocked backend.** Produce the map JSON for Sol and the single-star system with a throwaway `#[test] #[ignore]` that prints `serde_json::to_string(&build(...))` (delete it after). Write `smoke.mjs`: start `pnpm --dir app dev` (port 1420), launch Playwright Chromium, `addInitScript` defining `window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => …, transformCallback: (cb) => …, metadata: {…} }` answering `get_settings` (defaults), `dataset_info` (`{state:"missing", dir:""}` is enough to skip the galaxy), `system_details` (empty), `search_systems` (Sol), and `system_map` (the fixture by name), and everything else with `null`. Then: select Sol via search, click **System map**, wait for the list, and assert:
  - the list's first row is "Sol" with "anchor"; "Earth" appears before "Moon" and "Moon" before "Mars";
  - hovering the "Abraham Lincoln" row (or the first station row) shows a hover text containing "ls from Sol";
  - Distance order puts Mercury's row above Neptune's;
  - Esc leaves the map (tab row gone, galaxy layers visible) and the details remain open; a second Esc closes them;
  - with the single-star fixture the map shows "No other bodies recorded";
  - no console errors.
  If the setup card (`#setup`) covers the panels with the mocked `dataset_info`, hide it from the script with `page.evaluate`.
  Take a screenshot at deviceScaleFactor 2 of the system map for the user.

Run: `node $SCRATCH/smoke/smoke.mjs`
Expected: all assertions pass; screenshot written.

- [ ] **Step 3: Full gates**

Run: `pnpm --dir app build && cargo clippy --workspace --all-targets --locked -- -D warnings && cargo test --workspace --locked`
Expected: all pass.

- [ ] **Step 4: Commit and push**

```bash
git add README.md CHANGELOG.md
git commit -m "Document the system map"
git push -u origin claude/loving-knuth-81wpql
```
