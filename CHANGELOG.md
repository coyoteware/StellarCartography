# Changelog

## Unreleased

### New
- **App updates.** At startup the app asks GitHub for the latest release and,
  when there's a newer one, offers to install it: Update downloads the
  installer, checks it against the SHA-256 GitHub lists for it, runs it and
  restarts the app. Settings → Updates shows the version, checks again and
  turns the startup check off. This version itself is installed by hand;
  later ones install from the app.
- **Import a visited-stars cache.** Settings → Visited stars lists the
  game's `VisitedStarsCache.dat` files the map reads, and "Import a copy…"
  adds one from a backup or another PC. Commanders who have lost both their
  journals and the game's cache can still see the systems they've visited.
  The copy is read with the game's own, and a system in both counts once.
  README → Visited stars explains the cache.

### Changed
- **Visited systems without journals.** When the journal folder was missing
  or empty, the commander panel said "No jumps recorded". It hid the "Set
  folder…" button and the visited-stars count, even though the cache's
  systems were on the map. It now says what's wrong with the journals, keeps
  the button, and says the visited systems come from the game's cache. The
  cache is also read when the journals fail to load.

### Fixed
- **System map errors stay put.** When the first lookup of a system's bodies
  failed, a minute later the message turned into "Online lookups are off"
  and its "Try again" button went away. The error and the button now stay.
- **↻ on the system map always lands.** A refresh still on its way when the
  minute's position update came round was thrown away.
- **Ship routes use the ship you're flying.** The fuel-exact plotter used
  the ship from when the app started. It now reads the journals again before
  each Ship route, when the Route panel opens and when you pick another
  commander. A jump range filled in from the old ship follows the new one;
  one you typed in stays.
- **Removed friends stay removed.** A friends update that started before
  you removed someone could finish last and put their marker back.

## 0.4.0 (2026-12-01)

### New
- **System map.** "System map" in a system's details (or M) swaps the galaxy
  for an orrery of that system: stars, planets, moons and stations in 3D at
  their true distances, where they are now, orbits, rings and tilts
  included. Distances are measured from an anchor (the main star, or
  whatever you click); hover anything for a line and the distance,
  double-click to fly there. The details pane's new Bodies tab lists every
  body and station with its distance, as the system's tree or nearest
  first. Stations are drawn with their body, chosen by distance and EDSM's
  word, and marked "≈". Bodies come from Spansh's per-system dump (EDSM as
  the fallback), cached for an hour. Layers → Fleet carriers shows them
  (off at first). "Galaxy map", M or Esc goes back.
- **System map sky.** The Milky Way behind the orrery, as seen from the
  system's part of the galaxy: one sky per band of distance from the core
  and of the core's height in the sky, with the core in its real direction.
  Opening the map keeps the galaxy map's heading.
- **Move the System pane.** Drag the System pane's top bar to put it
  anywhere on the map; double-click the bar to put it back under the layers.
  It stays where you left it after a restart, and inside the window when the
  window is resized.

### Changed
- **A smaller catalogue.** Systems are now stored in name order, so name
  search needs no index of its own. That makes `galaxy.sqlite` about a third
  smaller (about 6 GB instead of 8.7) and search faster. On Windows the build
  then compresses the catalogue with Windows' own LZX compression, which
  takes it to about 3.5 GB on disk (it was 9.7). Compression adds several minutes to
  a build and needs an NTFS drive; elsewhere the files stay uncompressed.
  A build also needs less free space (about 11.5 GB, down from 13.5).
  Existing catalogues keep working as they are; rebuild (Settings → Rebuild
  from EDSM) to get the smaller one.
- **Short windows.** The Layers panel's layers no longer spill out under the
  System pane when the window is short. The System pane gives up its room
  first and scrolls, and if that's not enough the Layers panel scrolls too.

## 0.3.0 (2026-11-15)

### New
- **Colour systems by star class.** Layers → "Colour systems by" → Star class
  colours each populated system by its main star, hottest to coolest: O, B, A
  and F in blue, then G, K, M and brown dwarfs in orange. Neutron stars, white
  dwarfs, black holes and other types off the sequence are grey and drawn
  bigger. Click a class in the legend to hide or show it; hover a dot for the
  exact type. It needs one update of the populated systems (the layer offers
  it), since older downloads didn't keep star types.
- **Galactic regions.** Layers → "Galactic regions" (Shift+7) draws the
  galaxy's 42 codex regions as an atlas, like the galaxy map in game: their
  edges as hairlines on the galactic plane and each region's name inside it,
  set like the map's other labels. The bottom-left readout names the region
  the view is centred on, and a system's details list its region. Under it,
  "Mapping Project names" adds the Galactic Mapping Project's 64 names for
  parts of the galaxy (the Abyssal Plain, Mare Desperationis, the Local
  Bubble...), smaller and dimmer, giving way to the codex names. The region
  map is klightspeed's EliteDangerousRegionMap and the Mapping Project's
  outlines come from EDSM; both ship with the app. The layer starts off.
- **Friends on the map.** Settings → Friends takes commander names and marks
  each one's last known position as an ice-blue pin with a name label (its
  own layer, Layers → Friends). Positions come from EDSM, so a friend shows
  up only if they upload their journals there with a public flight log, and
  only as fresh as their last upload (hover a marker for the system, ship
  and when they were seen; click to select the system). Names seen on your
  in-game friends list or in your wing are suggested as you type.
- **Route plotting.** A Route panel under the search box plots routes on
  Spansh: the neutron plotter (jump range and efficiency), the fuel-exact
  galaxy plotter (using the ship from your journals, engineering included),
  and the fleet-carrier router (with tritium stops, multiple destinations and
  squadron carriers). The route draws on the map as its own layer, the
  waypoint list follows your jumps, and the next system can be copied to the
  clipboard after each jump for the in-game galaxy map. The route survives a
  restart.
- **Intergalactic backdrop.** The map now sits in intergalactic space rather
  than flat black. The sky holds distant galaxies but no foreground stars:
  thousands of them, mostly unresolved smudges, gathered into clusters,
  groups and filaments, the faintest reddened by distance. Andromeda and
  Triangulum are in their true directions. The Magellanic Clouds sit at
  their real distances as discs with their real tilts, so they shift and turn
  like solid things as you fly. The Milky Way's dust dims whatever lies
  behind its disc. Layers → "Distant galaxies" (Shift+6) turns it off.
- **Your fleet carrier on the map.** The journals' carrier events (bought,
  stats, location at login, jumps booked and cancelled, riding it through a
  jump) place your own carrier as a peach pin labelled with its name; it moves
  when a booked jump departs, and hovering it says where it's jumping next.
  Squadron carriers are left out. Docked aboard it, you go where it goes:
  when it jumps while you're logged off (or the game logs only its new
  location), your position moves with it instead of staying where you last
  were.

### Changed
- **Home and Squadron go where you choose.** They no longer point at fixed
  systems: Settings → Jump buttons sets and clears them. A button stays hidden
  until it has a system.
- **Map markers.** You, your friends, your home system, your squadron
  capital and your carrier are LCARS block pins: a solid block in the
  system's colour (accent, ice, lilac, peach) with a pictogram cut out of it,
  standing beside its star and pointing at it. Pins that would overlap stack
  up instead of hiding each other, with you at the bottom. Hover a pin for
  what it is, click it to select the system. Your pin and your carrier's
  stay on the map whatever the layers: Layers → Travel history switches only
  the route and the systems visited. Megaships, the expeditions' carriers
  (DSSA, OASIS, PIONEER) and carrier hubs are drawn as ships seen from above
  instead of squares and dots.
- **The bulge has no hard top and bottom.** Seen side on, the glow's bulge
  ended in a flat edge where the slab it's drawn in stops. The slab is
  taller now and the light fades out before its edge.
- **No more edge around the explored regions.** The galaxy glow stands for
  every system, while the stars show only the catalogued ones, which
  are nearly complete within about 1,000 ly of Sol and around 1% beyond
  10,000 ly. Drawn on top of each other, the bubble and the busy routes
  came out twice as bright as their surroundings and tinted orange, with a
  hard edge where the catalogue thins out. Now the glow steps back by as much
  light as the stars there already give, and distant stars take on the
  glow's colour, so explored and unexplored space blend. Stars close to the
  camera keep their own colours. Where stars would outshine the glow, as
  along a busy route seen end on, they're dimmed to match it. The map is a
  little darker overall, since nothing is counted twice; Settings → Display →
  Brightness brings it back up.
- **A galaxy glow that doesn't follow exploration.** The glow's density map
  counted only the boxels someone had logged a system in, so it was brightest
  where players had been: around the bubble, and in streaks along the busy
  routes. It now treats the logged boxels around each spot as a sample of all
  of them there and scales up, so the arms carry on through unexplored space,
  the streaks are gone, and the outer arms reach the galaxy's edge. The new
  map comes with the next catalogue rebuild, or straight away from an
  existing build with `ingest --maps --out <data folder>` (about a minute, no
  download).

## 0.2.0 (2026-11-10)

### New
- **Map layers.** Layers → "Colour systems by" colours every populated system by
  population, allegiance, government, economy, security, Powerplay or minor
  faction, with a legend, hover text and click-through to system details. The
  data comes from Spansh's populated-systems dump (about 4.7 GB streamed, 17 MB
  kept).
- **Points of interest.** Guardian and Thargoid sites, carrier hubs, megaships,
  nebulae, stellar phenomena and other sights, from EDAstro and EDSM's Galactic
  Mapping Project. A Places directory under the search box lists them by
  distance from your commander, a marker layer draws them on the map, and
  system details and search include them.
- **Keyboard controls.** Fly, orbit, zoom, jump and toggle layers from the
  keyboard. Every action has two keys, and every key can be changed (F1).
- **Jump buttons** for the home system and the squadron capital.
- **Update reminders.** When the catalogue, the map layers or the points of
  interest are over a week old, a reminder offers to refresh them (Settings →
  Updates turns it off).
- **Startup splash** with a line from Captain Picard, so the map no longer pops
  in piece by piece.
- **App icon and favicon** from the Stellar Cartography logo.

### Changed
- The UI is restyled on the Stellar Cartography design system, with its fonts
  bundled for offline use.
- Catalogue builds use about 30% less memory (peak 2.1 GiB, was 3.0 GiB) and
  check free disk space before they start.

## 0.1.0 (2026-11-08)

First personal-use build: the EDSM catalogue as a level-of-detail point cloud,
travel history from the journals, in-app catalogue builds, settings, GPU
picking, and a per-user NSIS installer.
