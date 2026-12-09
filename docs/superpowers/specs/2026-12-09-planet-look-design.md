# Planet look: colour by type, rings, lighting — design

Date: 2026-12-09. Follows `2026-12-03-planet-map-design.md`, which it amends
in one place (the planet map is for landable bodies only).

## Why

Every planet and moon is drawn the same gray (`#8a92a6`): the system map's
spheres and dots, the list glyphs and the planet map's globe. They read as
featureless spheres and can't be told apart at a glance. Real surface
geography isn't available, so the look comes from what the data does say:
the body's type, its rings, and where its star is.

## Goals

- **Planet map for landable bodies only.** The globe button on a list row,
  the header's Planet map button and the B key appear only for landable
  planets and moons; other bodies don't offer it. `PlanetMapUi.enter`
  refuses a body that isn't landable.
- **Colour by type.** Planets and moons take a colour from their subtype,
  everywhere `bodyColour` is used today: system map dots and spheres, list
  glyphs, the globe. Stars keep their class colours. An unknown or missing
  subtype keeps today's gray.
- **Rings on the globe.** A ringed landable body shows its rings round the
  globe in the plane of its equator (the globe's XZ plane, as the orrery's
  equatorial frame puts them on the system map), at their true size
  relative to the body's radius, tinted by ring type, see-through, and
  depth tested against the globe (hidden behind it, in front of it where
  they pass in front). The camera can zoom out far enough to take in the
  outer edge. The system map's rings take the same tints.
- **Lighting.**
  - System map: each planet or moon sphere is lit from the star it orbits
    (walk `listParent` up to a star; else the main star), so phases are
    true. The night side keeps a low ambient floor so the disc stays
    visible. Stars and rings stay unlit.
  - Globe: lit from over the viewer's shoulder (a fixed light in camera
    space, upper left, in front), with the same ambient floor. It makes no
    claim about day or night.

## Non-goals

- Composition-based tints (rock/metal/ice mix), atmosphere haze, gravity,
  temperature: the data exists at Spansh and EDSM but the cache drops it;
  not now.
- True star lighting on the globe. The star's direction and the season
  (which latitude has the star overhead) are known; the planet's rotation
  phase isn't published, so the day/night line's longitude isn't.
- Later, if the user confirms in-game that a tidally locked body's 0°
  longitude faces its parent: true lighting for tidally locked bodies.
  Not in this change.

## Anti-goals

- No invented geography: no noise, craters, bands or caps on the globe.
- No lighting that puts a real place in a night it may not be in.
- Facility markers, the grid, the arc and labels stay as legible as today
  on every body colour, pale icy ones included.

## Approaches considered

Colour:
1. **By subtype** (chosen): the data is already loaded; close to how the
   game shows bodies.
2. By composition (rock/metal/ice): more information, needs the slimmed
   cache to keep more fields (a cache rebuild), and looks less like the
   game. Not chosen.

Lighting:
1. Over the shoulder everywhere: simple, never wrong, no phases.
2. From the star everywhere: true on the system map; on the globe a
   made-up time of day.
3. **Both** (chosen): star light on the system map where it's true,
   over-the-shoulder on the globe where the true direction can't be known.

## Starting palette (my call; adjust after a screenshot)

Matched case-insensitively on the subtype.

| Subtype | Colour |
|---|---|
| Metal-rich body | `#77706a` gunmetal |
| High metal content world | `#8c6f5a` rusty brown-gray |
| Rocky body | `#a08a6c` tan |
| Rocky ice world | `#9aa8b8` blue-gray |
| Icy body | `#d6e2ee` pale blue-white |
| Water world | `#3f73b8` blue |
| Earth-like world | `#4f8d8a` blue-green |
| Ammonia world | `#b08a4a` ochre |
| Water giant | `#8fb6d8` pale blue |
| Water giant with life | `#6fb0c8` |
| Gas giant with water-based life | `#8cc0b0` teal |
| Gas giant with ammonia-based life | `#c9a86a` |
| Class I gas giant | `#d8c3a0` cream |
| Class II gas giant | `#e8e4d8` white |
| Class III gas giant | `#7fa6d6` blue |
| Class IV gas giant | `#7a7650` olive |
| Class V gas giant | `#8e9a78` gray-green |
| Helium-rich gas giant | `#d8d6cc` |
| Helium gas giant | `#c8ccd0` |
| anything else | `#8a92a6` (today's gray) |

Rings: Icy `#c8d8e8`, Rocky `#a89478`, Metal Rich `#8a7a6a`, Metallic
`#9a9aa2`; unknown kind keeps today's gray.

## Constraints

- No backend change: subtype, rings (kind, inner/outer in ls), radius,
  `landable` and `listParent` are already in `MapBody`.
- Rings on the globe need a radius: the body's, else the commander's
  Status.json radius while they're on it (`radiusKm`); with neither, no
  rings.
- The planet scene depth tests; the near/far planes and the zoom limit must
  take in the rings.

## Left to the builder

Shader details (Lambert plus ambient floor is enough), the ambient level,
ring opacity, how far out the zoom limit goes for large ring systems, and
checking the palette against the markers in a screenshot.
