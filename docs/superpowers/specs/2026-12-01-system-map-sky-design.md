# System map sky: design

Date: 2026-12-01. Status: draft for approval. Builds on
`2026-11-30-system-map-design.md`.

## Intent

The system map's background is plain black. Give it a sky that conveys a
rough sense of where in the galaxy the system is: how far from the core,
whether it is above or below the galactic plane, and which way the core
lies. It must look different from the galaxy map's background (the
intergalactic sky of distant galaxies).

## Decided with the user

- **Look:** the naturalistic Milky Way of the approved mockup: an
  exponential disc with two spiral arms, a warm bulge, a thin dust lane and
  point stars. Use backdrop strength, as in the mockup's second render.
- **No sky per system.** Skies come in bands:
  - **Distance from the core**, horizontal (x–z) from Sagittarius A*
    (25.2, −20.9, 25,899.97 ly):
    - Core: 0–5 kly
    - Inner disc: 5–15 kly
    - Mid disc: 15–25 kly
    - Outer disc: 25–35 kly
    - Rim: 35 kly and beyond
  - **Height of the core in the sky:** the angle of the core above or
    below the plane as seen from the system, `atan2(y_core − y_system, R)`.
    Rounded to the nearest 5° and capped at ±30°.
- **Direction of the core:** exact, not banded. It is the system's true
  bearing to Sagittarius A* in the galaxy map's horizontal plane.
- **Orientation:** the galactic plane lies along the orrery's plane, and
  the orrery's axes line up with the galaxy map's axes. The game doesn't
  give a system's real orientation; this is a convention, stated as such.
- **Camera:** opening the system map keeps the galaxy map camera's heading,
  so the core appears where it just was on screen.
- **Approach A** (chosen over shipping pre-drawn images or drawing from the
  galaxy catalogue): generate each band's sky in the app, the first time a
  system in that band is opened.

## Approaches considered

- **A. Generate in the app (chosen).** The mockup's model renders each
  band's sky once, then it is turned to face the core. There are no assets,
  the look is the approved one, and it is independent of the catalogue.
  Cost: a short one-time render per band.
- **B. Ship pre-drawn images.** About 20 MB more in the installer, and every
  tweak means re-shipping. Rejected to keep the installer small.
- **C. Draw from the catalogue's galaxy glow.** It would have Elite's real
  galaxy shape, but it needs the catalogue loaded, reflects explored regions
  rather than the sky, looks like the galaxy map, and is much more work.

## Design

- **The sky for a band** is rendered from a representative observer:
  - radius 2.5, 10, 20, 30 or 45 kly by distance band;
  - height `−R · tan(elevation band)`, so a core raised in the sky means an
    observer below the plane;
  - the core in a fixed canonical direction.
- **The model** is the mockup's ray march: disc scale length 11 kly, scale
  height 0.85 kly, two arms of pitch 12.6°, a bulge of 1.4 kly with a 1.7
  vertical squash, dust of scale height 0.22 kly, and backdrop gain 0.55.
- **Glow and stars are drawn separately.** The smooth glow (disc, bulge,
  dust) goes into a cube map once per band, at modest resolution. Point
  stars are added per pixel when the background is drawn, from a hash of
  the view direction, so they stay crisp at any zoom and cost nothing to
  store. Star density rises toward the core and where the glow is bright, as
  in the mockup.
- **The background** is drawn first and fixed at infinity, so it doesn't
  move as the camera pans or zooms, only as it turns. It is turned about the
  vertical so the core faces the system's bearing to it.
- **Rendering a band's glow must not stall the app.** The six cube faces are
  rendered over successive frames; until all six are ready the background
  stays black.
- **Memory:** keep only the most recently used skies (two). Revisiting a
  band re-renders it.
- **Readout:** the bottom-left readout adds the distance to the core
  ("core 25.9 kly").
- **Galaxy map:** the galaxy map and its own sky are unchanged.

## Goals

- Opening a system shows a sky whose band matches its distance from the
  core and the core's height, with the core in its true direction under the
  convention above.
- Markers, orbit lines and labels stay as readable as on black.
- No noticeable pause when opening the map.

## Non-goals

- A sky specific to each system.
- Elite's real galaxy shape, or a true orientation.
- Animation, nebulae, or individually real stars.
- Any change to the galaxy map's background.

## Anti-goals

- A sky bright enough to compete with the map's markers.
- A stall when opening the map or changing band.
- Any growth of the installer.

## Left to the builder

- Cube map resolution, ray-march step count and the exact star hash, as
  long as the look matches the mockup.
- How a band's key is formed and how the two-sky cache is kept.
- Clamping the inherited camera pitch to a range where the orrery reads
  well (proposal: 20°–75° above the plane).
