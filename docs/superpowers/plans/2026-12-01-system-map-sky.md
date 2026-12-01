# System Map Sky Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put a banded Milky Way sky behind the system map, showing the system's distance from the core, the core's height and its true direction, and keep the galaxy map's camera heading when the map opens.

**Architecture:** A pure module computes a system's sky band (distance band, elevation band) and its bearing to the core. A renderer draws each band's glow into a cube map from the mockup's model, one face per frame, keeps the two most recent bands, and shows the result as a background behind everything in `View.system`. Stars are added per pixel by a hash of the view direction. The background is turned so the model's core direction faces the system's real bearing. The system map controller sets the band on entry, steps the renderer each frame, keeps the camera heading and adds a HUD line.

**Tech Stack:** TypeScript, three.js 0.186 (WebGLCubeRenderTarget, CubeCamera, ShaderMaterial), Vite.

**Spec:** `docs/superpowers/specs/2026-12-01-system-map-sky-design.md` (builds on `docs/superpowers/specs/2026-11-30-system-map-design.md`)

**Reference look:** the approved mockup's shader is at `$SCRATCH/sky-mock/sky.html`, where `$SCRATCH` is `/tmp/claude-0/-home-user-StellarCartography/0966cdd9-cdc6-5f54-9805-3682f5fc9311/scratchpad`, specifically its second version. The glow model and constants below are taken from it.

## Global Constraints

- Sagittarius A* is at `SGR_A` = (25.21875, −20.90625, 25899.96875) ly in game coordinates (`renderer/coords.ts`). The galaxy map's world frame is `edToWorld` (z negated).
- Distance bands are by horizontal distance R (x–z) from the core: 0–5, 5–15, 15–25, 25–35 and 35+ kly. Their observer radii are 2.5, 10, 20, 30 and 45 kly.
- The elevation band is `atan2(y_core − y_system, R)` in degrees, rounded to the nearest 5° and clamped to ±30°. The observer's height is `−R_band · tan(elevation)`, in kly.
- The core's direction is exact, not banded. The galactic plane is the scene's x–z plane, with the axes of the galaxy map's world frame.
- The glow model is: disc `exp(−r/11)·sech²(z/0.85)·arms`; arms `1 + 0.65·cos(2(θ − ln(max(r,0.6))/tan 0.22))`; bulge `5.5·exp(−|(x, 1.7y, z)|/1.4)`; dust `1.6·exp(−r/10)·sech²(z/0.22)·(0.4+0.6·arms)` for r > 1.2 kly. The emission colours are disc (0.72, 0.80, 1.0) and bulge (1.0, 0.74, 0.46). The output is `(1 − exp(−0.5·L))·0.55`. All lengths are in kly.
- Stars are a direction hash on a 520-cell lattice with density `clamp(0.0025 + 0.03·exp(−R/14) + 0.02·glowSum, 0, 0.08)`. Their brightness is `(0.8, 0.85, 1.0)·(0.18 + 0.9·h⁶)`, added on top of the glow. The background floor is bg-void (#03040a).
- No stall when the map opens or the band changes: one cube face per frame, and black until all six are done.
- Keep at most two bands' cube maps; dispose of the oldest.
- The camera keeps the galaxy map's heading (azimuth) on entry. Its pitch is clamped to between 20° and 75° above the plane.
- The HUD readout adds `core    <3D distance to SGR_A in kly, one decimal> kly`.
- No image assets and no installer growth. The galaxy map and its `IntergalacticSky` are unchanged.
- No TS test runner: checks run in the Playwright smoke script against the Vite dev server, with the mocked Tauri backend used in `$SCRATCH/smoke/smoke.cjs`.

## Review Focus

1. **Huge and tiny camera distances:** the background must not clip or vanish whether the camera is 0.0001 ls from a moon or 10⁶ ls out. Near and far are recomputed every frame, so it is drawn at infinity: rotation only, depth pushed to the far plane.
2. **Leaving mid-render:** pressing Esc while faces are still rendering, then opening another system. No half-built cube map is shown; the new band starts cleanly; nothing leaks.
3. **Systems exactly at or above the core** (R ≈ 0): the elevation uses `atan2(…, 0)`, giving ±90° clamped to ±30°, or 0 when y also matches. The bearing is undefined, so use a fixed default; never NaN.
4. **GPUs without half-float render targets** (`View.hdr` false): fall back to 8-bit targets, accepting some banding.
5. **Switching quickly between systems in different bands:** the cache stays at two or fewer; a band evicted while its faces are still rendering is cancelled.

---

## File Structure

| File | Responsibility |
|---|---|
| `app/src/sky-bands.ts` | Pure: `skyBand`, `bandKey`, `observerFor`, `coreDirection`, `coreDistanceLy` |
| `app/src/renderer/system-sky.ts` | `SystemSky`: glow cube maps over frames, the two-band cache, background mesh, stars, rotation |
| `app/src/ui/system-map.ts` | Sets the sky on entry, steps it per frame, keeps the camera heading, HUD line |
| `app/src/main.ts` | Creates `SystemSky`, adds it to `view.system`, passes it to `SystemMapUi`, exposes it on `window.sc` in dev |
| `README.md`, `CHANGELOG.md` | Docs |

---

### Task 1: Sky bands and core direction

**Files:**
- Create: `app/src/sky-bands.ts`
- Test: `$SCRATCH/smoke/sky.cjs` (new smoke script, same mock as `smoke.cjs`)

**Interfaces:**
- Produces:
  - `export const BAND_RADII_KLY = [2.5, 10, 20, 30, 45] as const;`
  - `export const BAND_NAMES = ["Core", "Inner disc", "Mid disc", "Outer disc", "Rim"] as const;`
  - `export interface SkyBand { distance: 0 | 1 | 2 | 3 | 4; elevation: number }`, where `elevation` is in degrees, a multiple of 5, and within ±30.
  - `export function skyBand(pos: Vec3): SkyBand`, with `pos` in game ly.
  - `export function bandKey(b: SkyBand): string`, for example `"3:+5"`.
  - `export function observerFor(b: SkyBand): { r: number; y: number }`: kly, with `y = −r·tan(elevation)`.
  - `export function coreDirection(pos: Vec3): THREE.Vector3`: a unit horizontal vector in the world/scene frame from the system toward `SGR_A`, using `edToWorld`. For R < 1 ly it returns (0, 0, −1).
  - `export function coreDistanceLy(pos: Vec3): number`: the 3D distance.

- [ ] **Step 1: Write the failing smoke checks.** In `$SCRATCH/smoke/sky.cjs`, start the dev server and page as `smoke.cjs` does. Then `const m = await page.evaluate(async () => { const s = await import("/src/sky-bands.ts"); … })` and assert:
  - `skyBand([0,0,0])` → `{distance: 3, elevation: 0}` (Sol).
  - `skyBand([-9530.5, -910.28125, 19808.125])` → `{distance: 1, elevation: 5}` (Colonia: 4.5° rounds to 5).
  - `skyBand([25.21875, -20.90625, 25899.96875])` → `{distance: 0, elevation: 0}` (at the core).
  - `skyBand([25.2, 4979.1, 5899.97])` → `{distance: 2, elevation: -15}` (R 20 kly, 5 kly up: −14.04°).
  - `skyBand([525.2, 1979.1, 25899.97])` → `{distance: 0, elevation: -30}` (clamped from −76.0°).
  - `observerFor({distance: 3, elevation: 0})` → `{r: 30, y: 0}`; `observerFor({distance: 1, elevation: 5}).y` ≈ −0.8749 (±1e-4).
  - `coreDirection([0,0,0])` ≈ the normalised horizontal part of `edToWorld(SGR_A) − edToWorld(SOL)` (dot > 0.999999), with y = 0 and length 1.
  - `coreDirection(SGR_A)` equals (0, 0, −1) with no NaN.
  - `(coreDistanceLy([0,0,0]) / 1000).toFixed(1) === "25.9"`.

- [ ] **Step 2: Run to verify it fails.** Run `node $SCRATCH/smoke/sky.cjs`. Expected: the import fails (module not found) and the band checks FAIL.

- [ ] **Step 3: Implement `app/src/sky-bands.ts`.** Band edges are R < 5, < 15, < 25, < 35 and otherwise, in kly. Elevation is `Math.round(deg / 5) * 5`, clamped, with `-0` normalised to `0`.

- [ ] **Step 4: Run to verify it passes.** Run `node $SCRATCH/smoke/sky.cjs`. Expected: all band checks PASS.

- [ ] **Step 5: Commit**

```bash
git add app/src/sky-bands.ts
git commit -m "Sky bands: distance and elevation bands, and the bearing to the core"
```

---

### Task 2: The sky renderer

**Files:**
- Create: `app/src/renderer/system-sky.ts`
- Modify: `app/src/main.ts` (create it, add `sky.object` to `view.system`, add `systemSky` to the dev `window.sc` handle)

**Interfaces:**
- Consumes: `SkyBand`, `bandKey`, `observerFor` (Task 1).
- Produces:

```ts
export class SystemSky {
  readonly object: THREE.Mesh;                 // add to view.system; renderOrder -10
  constructor(renderer: THREE.WebGLRenderer, hdr: boolean);
  /** Show `band`'s sky, its core turned toward `core` (unit, horizontal). Starts rendering it if not cached. */
  set(band: SkyBand, core: THREE.Vector3): void;
  /** Hide the sky and stop any rendering under way (leaving the map). */
  clear(): void;
  /** Per frame: renders at most one cube face. True if it drew one (the caller wakes the view). */
  step(): boolean;
  /** All six faces of the current band are in. */
  get ready(): boolean;
  /** Bands held, most recent last (at most 2). */
  cachedKeys(): string[];
}
```

Decisions:
- **Glow cube map.** Use a `WebGLCubeRenderTarget(256, { type: hdr ? HalfFloatType : UnsignedByteType, generateMipmaps: false, minFilter: LinearFilter })`. Render it from a `CubeCamera` at the origin of a private scene holding a BackSide unit box with the glow `ShaderMaterial`, whose direction is `normalize(vWorldPosition)`. The observer `(r, y, 0)` and the core sit along −x (the mockup's frame). Ray-march 200 steps with quadratic spacing to 140 kly. Render one face per `step()`: `renderer.setRenderTarget(target, face)`, then `renderer.render(scene, cubeCamera.children[face])`. Set the cube camera's coordinate system once, as `CubeCamera.update` does, and restore the previous render target afterwards.
- **Background mesh.** A BackSide box with `depthTest: false`, `depthWrite: false`, `frustumCulled: false` and `renderOrder: -10`. Its vertex shader draws at infinity: `vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * mat3(modelMatrix) * position, 1.0); gl_Position = clip.xyww * vec4(1, 1, 0.99999, 1);` with rotation only, so it ignores the camera's translation and the dynamic near and far planes. Its fragment shader samples the cube map along the rotated direction, adds the stars (the hash uses the model-frame direction, so the stars turn with the sky), and adds the bg-void floor. It writes sRGB values straight out, as `renderer/poi.ts` does, with `uReady` gating it to the floor colour until all faces are done.
- **Rotation.** The mesh's `rotation.y` is chosen so that the model's core direction (−1, 0, 0) maps to `core`.
- **Cache.** A `Map<string, WebGLCubeRenderTarget>` kept in least-recently-used order. Evicting the third disposes of the oldest. If the band being rendered is evicted, its rendering is cancelled.

- [ ] **Step 1: Write the failing smoke checks.** Append to `sky.cjs` (via `window.sc.systemSky`, after creating it at runtime in `main.ts`, so it fails until then):
  - After `systemSky.set({distance: 3, elevation: 0}, new THREE.Vector3(0, 0, -1))`, `ready === false` straight away.
  - After 400 ms (frames running), `ready === true`.
  - Applying `object.matrixWorld`'s rotation to (−1, 0, 0) gives (0, 0, −1) to within 1e-6. Using `core = (1, 0, 0)` gives (1, 0, 0).
  - Setting bands "3:+0", "1:+5", "2:-15" and then "3:+0" again leaves `cachedKeys().length` at 2 or fewer, ending with `"3:+0"`.
  - A canvas read-back (`page.screenshot` of the canvas with the system map open on Sol, compared region-wise): the mean luminance of the central horizontal strip is higher than the mean of the top 10% of the image (the band is brighter than the sky above it). Both stay below 0.5, which is backdrop strength.

- [ ] **Step 2: Run to verify it fails.** Run `node $SCRATCH/smoke/sky.cjs`. Expected: the `systemSky` checks FAIL (undefined).

- [ ] **Step 3: Implement `app/src/renderer/system-sky.ts` and wire it in `main.ts`.** In `main.ts`, call `systemSky.step()` from `systemMapUi.frame()` (see Task 3) or directly in the system-mode branch of `view.onFrame`, and `view.wake()` when it returns true.

- [ ] **Step 4: Run to verify it passes.** Run `node $SCRATCH/smoke/sky.cjs`, then `pnpm --dir app build`. Expected: all checks PASS and the build succeeds.

- [ ] **Step 5: Commit**

```bash
git add app/src/renderer/system-sky.ts app/src/main.ts
git commit -m "System map sky: banded Milky Way drawn behind the orrery"
```

---

### Task 3: Into the system map: band on entry, camera heading, readout, docs

**Files:**
- Modify: `app/src/ui/system-map.ts`, `app/src/main.ts`, `README.md`, `CHANGELOG.md`

**Interfaces:**
- Consumes: `skyBand`, `coreDirection`, `coreDistanceLy`, `BAND_NAMES` (Task 1); `SystemSky` (Task 2).
- Produces: `SystemMapDeps.sky: SystemSky`.

Behaviour:
- **`enter(system)`:**
  - Before `view.enterSystem()`, record the galaxy camera's view direction (`camera.position − controls.target`, normalised).
  - Then call `sky.set(skyBand(system.pos), coreDirection(system.pos))`.
  - On the first framing in `apply`, use that direction in place of the fixed 55° one: keep its azimuth exactly and clamp its pitch to 20°–75° above the plane. A straight-down or straight-up view keeps the azimuth of the camera's up vector projected onto the plane (or the default direction if that is undefined).
- **`leave()`:** calls `sky.clear()`.
- **`frame()`:** calls `sky.step()` and wakes the view when it returns true.
- **`hudLines()`:** adds `core    25.9 kly` (from `coreDistanceLy`, in kly to one decimal) and `sky     Outer disc` (`BAND_NAMES[band.distance]`).

- [ ] **Step 1: Write the failing smoke checks.** Append to `sky.cjs`:
  - With the galaxy camera set by `view.lookAt(target, 100, new THREE.Vector3(1, 0.3, 0))` before opening Sol's system map: after the bodies load, the system camera direction's azimuth `atan2(x, z)` equals the original's to within 1e-6, and its pitch is 20° to within 1e-6 (the original 16.7° is clamped).
  - Repeat with the direction (0.2, 1, 0.1), which is steep: the pitch is 75°.
  - The HUD text (`#hud`) contains `core    25.9 kly` and `sky     Outer disc` for Sol.
  - After Esc, `systemSky.object.visible === false`. Opening Colonia (which needs a mocked `system_map` answer for it: reuse Sol's map under the name "Colonia" with `pos [-9530.5, -910.28125, 19808.125]` in the mocked `search_systems`) shows `sky     Inner disc`.
  - Esc during rendering: press Esc within 30 ms of opening, then reopen Sol. `ready` is true within 400 ms, and there are no page errors.
  - The existing `smoke.cjs` still passes in full.

- [ ] **Step 2: Run to verify it fails.** Run `node $SCRATCH/smoke/sky.cjs`. Expected: the heading, HUD and leave checks FAIL.

- [ ] **Step 3: Implement the controller changes.** Then update the docs:
  - README "System map" section: one paragraph on the sky. It covers the five distance bands, the core's height in 5° steps, the core in its real direction under the stated convention, the generic model (not Elite's own galaxy shape), and that opening the map keeps the galaxy map's heading.
  - CHANGELOG: a "System map sky" line under Unreleased.

- [ ] **Step 4: Run all checks.** Run `node $SCRATCH/smoke/sky.cjs && node $SCRATCH/smoke/smoke.cjs && pnpm --dir app build`. Expected: everything passes. Take a screenshot of Sol's and Colonia's system maps at deviceScaleFactor 2 for the user.

- [ ] **Step 5: Commit and push**

```bash
git add app/src README.md CHANGELOG.md
git commit -m "System map: sky band on entry, galaxy map heading kept, core distance in the readout"
git push origin claude/loving-knuth-81wpql
```
