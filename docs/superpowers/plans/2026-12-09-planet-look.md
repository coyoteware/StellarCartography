# Planet Look Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Planets and moons coloured by type, lit (from their star on the system map, from over the viewer's shoulder on the globe), rings round the globe, and the planet map offered for landable bodies only.

**Architecture:** A new runtime-import-free module `app/src/renderer/body-look.ts` holds the look's pure decisions (palette, ring tints, which star lights a body, which bodies open as a globe); `planet-format.ts` gains the ring and clipping maths. A new `app/src/renderer/lit.ts` gives one Lambert-plus-ambient material used by the system map's spheres and the globe. The system layer, planet layer, view and the two map controllers consume them; no backend change.

**Tech Stack:** TypeScript, three.js 0.186 (ShaderMaterial), Vite; checks with node 22 `--experimental-strip-types` and Playwright against the Vite dev server with a mocked Tauri backend.

**Spec:** `docs/superpowers/specs/2026-12-09-planet-look-design.md`

## Global Constraints

- Branch `claude/funny-cerf-ux9f1i`; commit messages end with the session's two trailer lines (Co-Authored-By, Claude-Session); no model identifiers anywhere.
- No backend (Rust) change: everything needed is already in `MapBody` (`subtype`, `rings[].kind/innerLs/outerLs`, `radiusLs`, `landable`, `listParent`, `mainStar`).
- Palette, matched case-insensitively on the trimmed subtype (verbatim from the spec): Metal-rich body `#77706a`; High metal content world `#8c6f5a`; Rocky body `#a08a6c`; Rocky ice world `#9aa8b8`; Icy body `#d6e2ee`; Water world `#3f73b8`; Earth-like world `#4f8d8a`; Ammonia world `#b08a4a`; Water giant `#8fb6d8`; Water giant with life `#6fb0c8`; Gas giant with water-based life `#8cc0b0`; Gas giant with ammonia-based life `#c9a86a`; Class I gas giant `#d8c3a0`; Class II gas giant `#e8e4d8`; Class III gas giant `#7fa6d6`; Class IV gas giant `#7a7650`; Class V gas giant `#8e9a78`; Helium-rich gas giant `#d8d6cc`; Helium gas giant `#c8ccd0`; anything else `#8a92a6`.
- Ring tints: Icy `#c8d8e8`, Rocky `#a89478`, Metal Rich `#8a7a6a`, Metallic `#9a9aa2`, unknown `#8a92a6`.
- Stars keep their class colours and stay unlit; rings stay unlit.
- The globe never gets invented geography and never a star-placed day/night side.
- Ambient floor: `AMBIENT = 0.1` (linear light) for every lit surface (my call; the spec leaves the level to the builder).
- Check scripts live in the scratchpad, as for the planet map: `SCRATCH=/tmp/claude-0/-home-user-StellarCartography/48bd4317-2586-5939-8875-b65be863b64d/scratchpad`. Node checks run from `app/`: `cd app && node --experimental-strip-types $SCRATCH/look-check.mts`. Browser checks: `node $SCRATCH/smoke/look.mjs` (starts the dev server itself).
- Regression gates at the end of every task: `pnpm --dir app typecheck && pnpm --dir app build`, `node $SCRATCH/smoke/smoke.mjs` (12/12) and `node $SCRATCH/smoke/fixes.mjs` (8/8).

## Review Focus

1. **EDSM's spelling of subtypes** ("Rocky ice world", "High Metal Content World") must get the same colours as Spansh's ("Rocky Ice world") — Task 1 tests case and whitespace variants.
2. **A ringed body with no known radius** (no `radiusLs`, commander elsewhere) must draw no rings and keep the plain zoom range, not throw — Task 1 (`ringBands` with null radius) and Task 4 (browser check).
3. **The camera between the globe and its rings, or level with the ring plane inside it** must not clip the rings away — Task 1 `planetClip` cases.
4. **Opening a ringless body after a ringed one** must give back the plain zoom range and clipping — Task 4 browser check.
5. **Circumbinary planets and broken parent chains** (`listParent` null, a missing id, a cycle) must be lit by the main star, not hang or go dark — Task 1 `litBy` cases.

---

### Task 1: The look's pure decisions

**Files:**
- Create: `app/src/renderer/body-look.ts`
- Modify: `app/src/ui/planet-format.ts` (append two functions)
- Test: `$SCRATCH/look-check.mts`

**Interfaces:**
- Consumes: `MapBody`, `MapRing` (types only) from `app/src/api.ts`; `KM_PER_LS`, `Vec` from `planet-format.ts`.
- Produces:
  - `body-look.ts` (only `import type` imports, so node runs it directly):
    - `export const PLANET_COLOUR = "#8a92a6"`
    - `export function subtypeColour(subtype: string | null): string`
    - `export function ringColour(kind: string | null): string`
    - `export function litBy(bodies: MapBody[], body: MapBody): MapBody | null` — the star whose light falls on `body`: walk `listParent` up to the first star; if the chain ends, breaks (missing id) or loops, the main star (`mainStar`), else the lowest-id star; null for a star or a system with no star.
    - `export function opensAsPlanet(b: MapBody): boolean` — `kind === "planet" && landable`.
  - `planet-format.ts`:
    - `export type RingBand = { inner: number; outer: number; kind: string | null }` (radii in body radii)
    - `export function ringBands(rings: MapRing[], radiusKm: number | null): RingBand[]` — rings with `outerLs > innerLs` only; `[]` when `radiusKm` is null or not positive.
    - `export function planetClip(camera: Vec, rings: { inner: number; outer: number } | null): { near: number; far: number }` — `near` is half the distance to the nearest thing drawn (the surface at `|c| − 1.01`, or the ring annulus at `hypot(c.y, max(0, inner − r, r − outer))` with `r = hypot(c.x, c.z)`), floored at `1e-5`; `far = |c| + (rings ? outer : 1) + 1`. Without rings it equals today's planet-mode formula.

- [ ] **Step 1: Write the failing check** `$SCRATCH/look-check.mts`, importing from the absolute paths `/home/user/StellarCartography/app/src/renderer/body-look.ts` and `/home/user/StellarCartography/app/src/ui/planet-format.ts`:

```ts
// subtypeColour: every palette entry from Global Constraints, exactly, plus:
assert.equal(subtypeColour("Rocky Ice world"), "#9aa8b8");
assert.equal(subtypeColour("rocky ice world"), "#9aa8b8");
assert.equal(subtypeColour("High Metal Content World"), "#8c6f5a");
assert.equal(subtypeColour(" Icy body "), "#d6e2ee");
assert.equal(subtypeColour("Plasma world"), PLANET_COLOUR);
assert.equal(subtypeColour(null), PLANET_COLOUR);
assert.equal(PLANET_COLOUR, "#8a92a6");
// ringColour
assert.equal(ringColour("Icy"), "#c8d8e8");
assert.equal(ringColour("Rocky"), "#a89478");
assert.equal(ringColour("metal rich"), "#8a7a6a");
assert.equal(ringColour("Metallic"), "#9a9aa2");
assert.equal(ringColour(null), PLANET_COLOUR);
// litBy, on minimal bodies cast to MapBody: A(1, main star), B(6, star),
// planet P(2, parent 1), moon M(3, parent 2), circumbinary C(4, parent null),
// orphan O(7, parent 99), loop L1(8, parent 9) / L2(9, parent 8), Q(10, parent 6)
assert.equal(litBy(all, M)?.bodyId, 1);
assert.equal(litBy(all, P)?.bodyId, 1);
assert.equal(litBy(all, Q)?.bodyId, 6);
assert.equal(litBy(all, C)?.bodyId, 1);
assert.equal(litBy(all, O)?.bodyId, 1);
assert.equal(litBy(all, L1)?.bodyId, 1);
assert.equal(litBy(all, A), null);
assert.equal(litBy([P2], P2), null); // no star in the system
assert.equal(litBy(noMain, P3)?.bodyId, 5); // no mainStar flag: the lowest-id star (5 before 6)
// opensAsPlanet
assert.equal(opensAsPlanet({ kind: "planet", landable: true } as MapBody), true);
assert.equal(opensAsPlanet({ kind: "planet", landable: false } as MapBody), false);
assert.equal(opensAsPlanet({ kind: "star", landable: true } as MapBody), false);
// ringBands: radius 2440 km
const r = 2440 / KM_PER_LS;
const bands = ringBands([{ name: "A", kind: "Icy", innerLs: 1.5 * r, outerLs: 2.5 * r }, { name: "B", kind: null, innerLs: 3 * r, outerLs: 3 * r }], 2440);
assert.equal(bands.length, 1);
near(bands[0].inner, 1.5, 1e-9); near(bands[0].outer, 2.5, 1e-9); assert.equal(bands[0].kind, "Icy");
assert.deepEqual(ringBands([{ name: "A", kind: "Icy", innerLs: r, outerLs: 2 * r }], null), []);
assert.deepEqual(ringBands([], 2440), []);
// planetClip
let c = planetClip([0, 0, 3], null); near(c.near, 0.995, 1e-9); near(c.far, 5, 1e-9);
c = planetClip([0, 0, 3], { inner: 1.5, outer: 2.5 }); near(c.near, 0.25, 1e-9); near(c.far, 6.5, 1e-9);
c = planetClip([0, 2, 0], { inner: 1.5, outer: 2.5 }); near(c.near, 0.495, 1e-9); near(c.far, 5.5, 1e-9);
c = planetClip([1.6, 0.01, 0], { inner: 1.5, outer: 2.5 }); near(c.near, 0.005, 1e-9);
c = planetClip([0, 0, 90], { inner: 20, outer: 30 }); near(c.near, 30, 1e-9); near(c.far, 121, 1e-9);
c = planetClip([0, 0, 1.0100001], null); near(c.near, 1e-5, 1e-12);
console.log("body-look ok");
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd app && node --experimental-strip-types $SCRATCH/look-check.mts`
Expected: FAIL, cannot find module `body-look.ts` (or missing export `ringBands`).

- [ ] **Step 3: Write `body-look.ts`** with the signatures above. The palette and ring tints are `Map`s keyed by the lower-cased name; lookups lower-case and trim. `litBy` keeps a visited set for the walk.

- [ ] **Step 4: Append `RingBand`, `ringBands` and `planetClip` to `planet-format.ts`** as specified in Interfaces.

- [ ] **Step 5: Run the check and the typecheck**

Run: `cd app && node --experimental-strip-types $SCRATCH/look-check.mts && cd .. && pnpm --dir app typecheck`
Expected: `body-look ok`, then `tsc --noEmit` with no errors.

- [ ] **Step 6: Commit** `app/src/renderer/body-look.ts app/src/ui/planet-format.ts` — "Planet look: palette, ring tints, the star that lights a body, ring and clip maths".

---

### Task 2: The planet map for landable bodies only

**Files:**
- Modify: `app/src/ui/system-map.ts:84-90` (`planetFor`)
- Modify: `app/src/ui/system-list.ts:156` (`bodyRow`'s `planet`)
- Modify: `app/src/ui/planet-map.ts:69-71` (`enter`) and `:100` (`update`)
- Modify: `app/src/ui/details.ts:214-223` (system-mode header buttons)
- Modify: `README.md` (Planet map section's first paragraph; keys table row), `CHANGELOG.md` (Unreleased → Planet map entry)
- Test: `$SCRATCH/smoke/look.mjs` (new)

**Interfaces:**
- Consumes: `opensAsPlanet(b: MapBody): boolean` from Task 1.
- Produces: no new names. `planetFor` returns null for bodies that don't open as a planet; the header shows no Planet map button at all (not a disabled one) when `planetAvailable()` is false.

- [ ] **Step 1: Write `$SCRATCH/smoke/look.mjs`.** Start from `smoke.mjs` lines 1–144 (server, browser, mocked Tauri backend, `check`/`text`/`mode`/`blur` helpers, opening Sol's system map with Mercury anchored), with one change before `addInitScript`: the map handed to the mock is a `structuredClone` of `solMap` in which Mercury (`bodyId` 1) has `rings: [{ name: "Mercury A Ring", kind: "Icy", innerLs: 2 * R, outerLs: 4 * R }]`, `R` being Mercury's `radiusLs`. Then the checks:

```js
await check("only landable planets and moons get the globe button", async () => {
  for (const k of ["b1", "b10"]) assert.equal(await page.locator(`.system-list .srow[data-key="${k}"] button.planet-open`).count(), 1, k);
  for (const k of ["b3", "b4", "b7"]) assert.equal(await page.locator(`.system-list .srow[data-key="${k}"] button.planet-open`).count(), 0, k);
});
await check("the header offers Planet map only for a landable anchor", async () => {
  await page.click('.system-list .srow[data-key="b3"] .name');
  await page.waitForTimeout(200);
  assert.equal(await page.locator("#info-panel header button.map-toggle:has-text('Planet map')").count(), 0);
  await page.click('.system-list .srow[data-key="b1"] .name');
  await page.waitForSelector("#info-panel header button.map-toggle:has-text('Planet map'):not([disabled])");
});
await check("B on a non-landable anchor stays on the system map", async () => {
  await page.click('.system-list .srow[data-key="b3"] .name');
  await blur();
  await page.keyboard.press("KeyB");
  await page.waitForTimeout(300);
  assert.equal(await mode(), "system");
});
await check("the planet map refuses a body that isn't landable", async () => {
  await page.evaluate(() => window.sc.systemMapUi.openPlanet(3));
  assert.equal(await mode(), "system");
  assert.equal(await page.evaluate(() => window.sc.planetMapUi.active), false);
});
```

End with the `no console errors` check and the same result printing and exit code as `smoke.mjs`.

- [ ] **Step 2: Run it and watch it fail**

Run: `node $SCRATCH/smoke/look.mjs`
Expected: all four FAIL (Earth has a globe button, a Planet map header button, B opens it, `openPlanet(3)` opens it); `no console errors` ok.

- [ ] **Step 3: Gate on `opensAsPlanet`** in `planetFor`, `bodyRow` (`planet: opensAsPlanet(b) ? b.bodyId : undefined`), `PlanetMapUi.enter` and `PlanetMapUi.update`. In `details.ts`, system mode shows `[planetButton, galaxy]` when `planetAvailable()` and `[galaxy]` otherwise; drop the disabled state and its title.

- [ ] **Step 4: Docs.** README Planet map section: "any planet or moon opens as a globe" → "a landable planet or moon opens as a globe", and say other bodies don't offer it; keys row → "Planet map / system map (on the system map, landable bodies)". CHANGELOG Planet map entry: "the globe button on a planet or moon's row" → "on a landable planet or moon's row".

- [ ] **Step 5: Run the checks and gates**

Run: `node $SCRATCH/smoke/look.mjs && pnpm --dir app typecheck && pnpm --dir app build && node $SCRATCH/smoke/smoke.mjs && node $SCRATCH/smoke/fixes.mjs`
Expected: look 5/5 ok, typecheck clean, build ok, smoke 12/12, fixes 8/8.

- [ ] **Step 6: Commit** — "Planet map: landable planets and moons only".

---

### Task 3: The system map: colour by type, tinted rings, star light

**Files:**
- Create: `app/src/renderer/lit.ts`
- Modify: `app/src/renderer/system.ts` — `bodyColour` (`:136`), the ring meshes (`:501-519`), the spheres (`:520-531`); remove the now-unused local `PLANET_COLOUR`
- Modify: `README.md` (System map section: one sentence on colours by type and star light), `CHANGELOG.md` (Unreleased → new "Planet look" bullet, started here, finished in Task 4)
- Test: `$SCRATCH/smoke/look.mjs` (append)

**Interfaces:**
- Consumes: `subtypeColour`, `ringColour`, `litBy` from Task 1.
- Produces (`lit.ts`, used by Task 4):
  - `export const AMBIENT = 0.1`
  - `export function litMaterial(colour: string, depthTest: boolean): THREE.ShaderMaterial` with uniforms `uColour: { value: THREE.Color }`, `uLight: { value: THREE.Vector3 }` (unit vector toward the light, world space) and `uAmbient: { value: number }`. Vertex: world-space normal `normalize(mat3(modelMatrix) * normal)`. Fragment: `uColour * (uAmbient + (1.0 - uAmbient) * max(dot(n, uLight), 0.0))`, then `#include <colorspace_fragment>` — so a fully lit point shows the hex exactly as `MeshBasicMaterial` does. `depthWrite` follows `depthTest`.
  - System layer meshes: each ring mesh gets `userData = { body: bodyId }`; spheres keep `userData.item`.

- [ ] **Step 1: Append the failing checks** to `look.mjs` (before `no console errors`; the system map is open):

```js
const glyphColour = (k) => page.evaluate((k) => document.querySelector(`.system-list .srow[data-key="${k}"] .glyph`).style.getPropertyValue("--c"), k);
await check("list glyphs take the body type's colour", async () => {
  assert.equal(await glyphColour("b1"), "#77706a"); // Metal-rich body
  assert.equal(await glyphColour("b3"), "#4f8d8a"); // Earth-like world
  assert.equal(await glyphColour("b7"), "#d8c3a0"); // Class I gas giant
  assert.equal(await glyphColour("b10"), "#d6e2ee"); // Icy body
});
await check("system map rings take their type's tint", async () => {
  const tints = await page.evaluate(() => window.sc.systemLayer.rings.children.map((m) => [m.userData.body, m.material.color.getHexString()]));
  assert.deepEqual(tints.find(([b]) => b === 13), [13, "c8d8e8"]); // Saturn, Icy
  assert.deepEqual(tints.find(([b]) => b === 7), [7, "a89478"]); // Jupiter, Rocky
});
await check("planet and moon spheres are lit from their star; stars aren't", async () => {
  const r = await page.evaluate(() => {
    const L = window.sc.systemLayer;
    const sphere = (id) => L.spheres.children.find((s) => L.items[s.userData.item].body?.bodyId === id);
    const toward = (a, b) => b.position.clone().sub(a.position).normalize();
    const [sol, earth, europa] = [sphere(0), sphere(3), sphere(10)];
    return {
      earth: earth.material.uniforms.uLight.value.dot(toward(earth, sol)),
      europa: europa.material.uniforms.uLight.value.dot(toward(europa, sol)),
      solLit: "uniforms" in sol.material && "uLight" in sol.material.uniforms,
    };
  });
  assert.ok(r.earth > 0.999, `Earth ${r.earth}`);
  assert.ok(r.europa > 0.999, `Europa ${r.europa}`);
  assert.equal(r.solLit, false);
});
```

- [ ] **Step 2: Run it and watch the three new checks fail**

Run: `node $SCRATCH/smoke/look.mjs`
Expected: the three new checks FAIL (gray `#8a92a6` glyphs; rings gray with no `userData.body`; spheres are `MeshBasicMaterial`); Task 2's checks still ok.

- [ ] **Step 3: Write `lit.ts`** as in Interfaces.

- [ ] **Step 4: Change `system.ts`.** `bodyColour`: stars as today, everything else `subtypeColour(b.subtype)`. Ring meshes: colour `ringColour(r.kind)`, `userData = { body: b.bodyId }`. Spheres: stars keep `MeshBasicMaterial`; other bodies get `litMaterial(bodyColour(b), false)` with `uLight` = `normalize(local(star.position) − local(b.position))` for `star = litBy(bodies, b)`; with no star, `MeshBasicMaterial` as today. `disposeGroups` already disposes each mesh's material.

- [ ] **Step 5: Docs.** README System map section: one sentence — planets and moons are coloured by type and lit from their star, so they show their phases. CHANGELOG Unreleased, new bullet under New: "**Planet look.** Planets and moons are coloured by type (rocky, icy, metal-rich, gas giant classes…) and lit from their star on the system map; rings are tinted by type." (Task 4 extends it.)

- [ ] **Step 6: Run the checks and gates**

Run: `node $SCRATCH/smoke/look.mjs && pnpm --dir app typecheck && pnpm --dir app build && node $SCRATCH/smoke/smoke.mjs && node $SCRATCH/smoke/fixes.mjs`
Expected: look 8/8 ok, typecheck clean, build ok, smoke 12/12, fixes 8/8.

- [ ] **Step 7: Commit** — "System map: planets coloured by type and lit from their star, rings tinted by type".

---

### Task 4: The globe: lit, ringed, zoom and clipping to match

**Files:**
- Modify: `app/src/renderer/planet.ts` — globe material (`:55-56`), `update` (`:211`), `clear` (`:240`), new `setRings`
- Modify: `app/src/renderer/view.ts` — `enterPlanet`, `leavePlanet`, the planet branch of `render`, new `setPlanetRings`
- Modify: `app/src/ui/planet-map.ts` — `draw()` passes rings
- Modify: `README.md` (Planet map section: "The globe is plain…" paragraph), `CHANGELOG.md` ("Planet look" bullet)
- Test: `$SCRATCH/smoke/look.mjs` (append)

**Interfaces:**
- Consumes: `litMaterial`, `AMBIENT` (Task 3); `ringBands`, `RingBand`, `planetClip`, `ringColour` (Task 1); `radiusKm` (existing).
- Produces:
  - `PlanetLayer.setRings(bands: { inner: number; outer: number; colour: string }[]): void` — replaces the ring meshes: `RingGeometry(inner, outer, 128, 1)` in the XZ plane, `MeshBasicMaterial` (unlit) with the colour, `transparent`, `opacity 0.35`, `side: DoubleSide`, `depthTest: true`, `depthWrite: false`, `renderOrder 1`; `clear()` removes them.
  - The globe uses `litMaterial(colour, true)`; each `update` sets its `uLight` to `LIGHT_VIEW` turned by `camera.quaternion`, where `LIGHT_VIEW = normalize(-0.5, 0.55, 0.65)` (upper left, in front of the viewer).
  - `View.setPlanetRings(rings: { inner: number; outer: number } | null): void` — planet mode only; `controls.maxDistance = rings ? Math.max(8, 3 * rings.outer) : 8`; `render` takes near and far from `planetClip(camera.position, rings)`. `enterPlanet` and `leavePlanet` reset it to null.
  - `PlanetMapUi.draw()`: `bands = ringBands(body.rings, this.radius())`; `layer.setRings(bands.map(b => ({ ...b, colour: ringColour(b.kind) })))`; `view.setPlanetRings(bands.length ? { inner: min inner, outer: max outer } : null)`.

- [ ] **Step 1: Append the failing checks** to `look.mjs`. Helper `patch(fx, fy)`: the median RGB (0–255) of a 5×5 px patch at the globe's centre plus `(fx, fy)` × its on-screen radius (y up), from a `page.screenshot` clip decoded in the page with an `Image` and a canvas; the centre is the canvas centre and the radius is `(height / 2) · tan(asin(1 / d)) / tan(fov / 2)` for camera distance `d`.

```js
const openPlanet = async (k) => {
  await blur();
  if ((await mode()) === "planet") { await page.keyboard.press("Escape"); await page.waitForFunction(() => window.sc.view.mode === "system"); }
  await page.click(`.system-list .srow[data-key="${k}"] button.planet-open`);
  await page.waitForFunction(() => window.sc.view.mode === "planet");
  await page.waitForTimeout(500);
};
await check("the globe is lit from over your shoulder, in its type's colour", async () => {
  await openPlanet("b11"); // Ganymede, Rocky body #a08a6c, no rings
  const lit = await patch(-0.35, 0.35);
  const dark = await patch(0.75, -0.45);
  const want = [0xa0, 0x8a, 0x6c];
  lit.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 0.12 * want[i] + 4, `lit ${lit} vs ${want}`));
  assert.ok(lit.reduce((a, b) => a + b) > 1.8 * dark.reduce((a, b) => a + b), `lit ${lit} dark ${dark}`);
});
await check("a ringed body shows its rings round the equator", async () => {
  await openPlanet("b1"); // Mercury, fixture ring Icy 2–4 R; radius from the commander's Status.json too
  const rings = await page.evaluate(() => window.sc.planetLayer.rings.children.map((m) => {
    const n = new window.sc.THREE.Vector3(0, 0, 1).applyQuaternion(m.quaternion);
    return { inner: m.geometry.parameters.innerRadius, outer: m.geometry.parameters.outerRadius, ny: Math.abs(n.y), colour: m.material.color.getHexString(), depthTest: m.material.depthTest };
  }));
  assert.equal(rings.length, 1);
  assert.ok(Math.abs(rings[0].inner - 2) < 1e-6 && Math.abs(rings[0].outer - 4) < 1e-6, JSON.stringify(rings));
  assert.ok(rings[0].ny > 0.999);
  assert.equal(rings[0].colour, "c8d8e8");
  assert.equal(rings[0].depthTest, true);
});
await check("the camera can back off to take in the rings, and they aren't clipped", async () => {
  assert.equal(await page.evaluate(() => window.sc.view.controls.maxDistance), 12);
  await page.evaluate(() => { window.sc.view.camera.position.setLength(12); window.sc.view.controls.update(); window.sc.view.wake(); });
  await page.waitForTimeout(300);
  assert.ok(await page.evaluate(() => window.sc.view.camera.far) >= 17 - 1e-6);
});
await check("a ringless body after a ringed one gets the plain range back", async () => {
  await openPlanet("b10"); // Europa
  assert.equal(await page.evaluate(() => window.sc.planetLayer.rings.children.length), 0);
  assert.equal(await page.evaluate(() => window.sc.view.controls.maxDistance), 8);
});
await check("rings without a known radius aren't drawn", async () => {
  await openPlanet("b1");
  await page.evaluate(() => window.__emit("commander-surface", window.__mock.surfaceFor("3238296097059")));
  await page.evaluate(() => { const m = structuredClone(window.__mock.map); m.bodies.find((b) => b.bodyId === 1).radiusLs = null; window.__mock.map = m; });
  await page.click("#info-panel header button.icon:has-text('↻')");
  await page.waitForFunction(() => document.querySelector("#info-panel header .tagline")?.textContent.includes("radius unknown"), null, { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.sc.planetLayer.rings.children.length), 0);
  assert.equal(await page.evaluate(() => window.sc.view.controls.maxDistance), 8);
});
```

Before the last check, take screenshots for review: `$SCRATCH/smoke/look-mercury.png` (Mercury with its ring, camera at 7 R) and `$SCRATCH/smoke/look-europa.png` (Europa at entry).

- [ ] **Step 2: Run it and watch the five new checks fail**

Run: `node $SCRATCH/smoke/look.mjs`
Expected: the five new checks FAIL (flat globe: lit ≈ dark; no `rings` group on the planet layer; maxDistance 8); Tasks 2–3 checks ok.

- [ ] **Step 3: `PlanetLayer`:** the lit globe (`litMaterial(PLANET_COLOUR, true)` at construction), `uLight` per frame in `update`, a `rings` group added to `object` with `setRings` and its clearing in `clear()`; `set()` sets `uColour` instead of the basic material's colour.

- [ ] **Step 4: `View.setPlanetRings`** and the planet branch of `render` using `planetClip`; reset in `enterPlanet` and `leavePlanet`.

- [ ] **Step 5: `PlanetMapUi.draw()`** passes rings as in Interfaces.

- [ ] **Step 6: Run the checks; look at both screenshots.** Markers, the anchor ring, the grid, the arc and labels must read clearly on the gunmetal and the pale icy globe, and the ring must sit round the equator, behind the globe where it passes behind. A palette or opacity change made here is recorded as a ruling.

Run: `node $SCRATCH/smoke/look.mjs`
Expected: look 13/13 ok.

- [ ] **Step 7: Docs.** README Planet map section: replace "The globe is plain: the body's colour from the system map, …" with the body coloured by type and lit from over your shoulder (the game doesn't say how far a body has turned, so no day and night side), rings in the equator's plane at true size, and still no geography. CHANGELOG "Planet look" bullet: add "on the globe, lit from over your shoulder, with its rings round it at true size; the planet map is offered for landable planets and moons only".

- [ ] **Step 8: Gates**

Run: `pnpm --dir app typecheck && pnpm --dir app build && node $SCRATCH/smoke/smoke.mjs && node $SCRATCH/smoke/fixes.mjs && cd app && node --experimental-strip-types $SCRATCH/look-check.mts && node --experimental-strip-types $SCRATCH/planet-check.mts`
Expected: typecheck clean, build ok, smoke 12/12, fixes 8/8, `body-look ok`, `planet-format ok`.

- [ ] **Step 9: Commit** — "Planet map: lit globe and its rings; zoom and clipping take the rings in".
