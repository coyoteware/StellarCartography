// Typed wrappers around the Tauri backend (app/src-tauri/src/lib.rs).

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** A position in light years in the game's own frame (Sol at the origin, +z towards Sgr A*). */
export type Vec3 = [number, number, number];

/** State of the galaxy data folder (app/src-tauri/src/data.rs). */
export type DataStatus =
  | {
      state: "ready";
      dir: string;
      systems: string | null;
      source: string | null;
      sourceLastModified: string | null;
      /** When the catalogue was built, in Unix seconds. */
      builtAt: number | null;
    }
  | { state: "missing"; dir: string }
  | { state: "broken"; dir: string; error: string };

/** Where the data folder came from: env var, saved setting, found near the app, or the default. */
export type DirOrigin = "environment" | "settings" | "found" | "default";

export interface ViewSettings {
  pointBudget: number;
  exposure: number;
  glow: boolean;
  stars: boolean;
  route: boolean;
  /** Draw the plotted route (`route` is the travel history). */
  plot: boolean;
  /** What colours the populated-systems overlay (an `OverlayId`, see overlays.ts); "none" hides it. */
  overlay: string;
  /** Per overlay, the categories picked out in colour; "" marks an empty colour slot. */
  highlights: Record<string, string[]>;
  /** Draw the points-of-interest markers. */
  poi: boolean;
  /** Point-of-interest categories switched off (a `PoiCategory` id, see poi.ts). */
  poiHidden: string[];
  /** Draw friends' last known positions (the names are `Settings.friends`). */
  friends: boolean;
  /** Draw the distant galaxies behind the Milky Way. */
  sky: boolean;
  /** Draw the galactic regions' edges and names. */
  regions: boolean;
  /** With the regions, the Galactic Mapping Project's names for parts of the galaxy. */
  mappedRegions: boolean;
  /** Show fleet carriers on the system map and in its list. */
  carriers: boolean;
}

/** Where the details panel looks systems up online; the other site is the fallback. */
export type OnlineSource = "spansh" | "edsm" | "off";

export interface Settings {
  dataDir: string;
  dataDirOrigin: DirOrigin;
  journalDir: string | null;
  journalDirCustom: boolean;
  journalDirFound: boolean;
  detailsSource: OnlineSource;
  /** Offer an update when the catalogue or populated systems are over a week old. */
  updateReminders: boolean;
  /** The app's own version. */
  appVersion: string;
  /** Ask GitHub for a newer version of the app at startup. */
  appUpdateCheck: boolean;
  /** Commander names whose last known position is fetched from EDSM. */
  friends: string[];
  view: ViewSettings;
  /** Keyboard shortcuts the user changed: action id → its two keys (see keys.ts). */
  keys: Record<string, string[]>;
  /** The system behind the Home jump button; null hides the button. */
  homeSystem: SavedSystem | null;
  /** The system behind the Squadron jump button; null hides the button. */
  squadronSystem: SavedSystem | null;
  /** The visited-stars caches the map reads: the game's own and any imported copy. */
  visitedCaches: VisitedCacheFile[];
}

/** The jump buttons whose system the user picks. */
export type Bookmark = "home" | "squadron";

/** A system kept for a jump button: no rowid, since rebuilds renumber the rows. */
export interface SavedSystem {
  id64: string | null;
  name: string;
  pos: Vec3;
}

/** Free space for a catalogue build in a folder (bytes). */
export interface DiskSpace {
  free: number;
  needed: number;
  /** Why a build there would be refused, if it would. */
  problem: string | null;
}

export type BuildPhase = "reading" | "densityMaps" | "sorting" | "octree" | "indexing" | "compressing";

export interface BuildProgress {
  phase: BuildPhase;
  /** Compressed bytes of the dump consumed so far. */
  bytesRead: number;
  bytesTotal: number | null;
  records: number;
  seconds: number;
}

export interface BuildStatus {
  dir: string;
  progress: BuildProgress | null;
}

export interface BuildDone {
  ok: boolean;
  cancelled: boolean;
  error: string | null;
  systems: number | null;
  seconds: number | null;
}

export interface SystemInfo {
  /** Row in the catalogue; null for a system picked from the populated-systems overlay. */
  rowid: number | null;
  /** Kept as a string: addresses can exceed Number.MAX_SAFE_INTEGER. */
  id64: string | null;
  name: string;
  pos: Vec3;
}

export interface Jump {
  timestamp: string;
  /** The journal event, or "CarrierLocation" for a move made aboard your carrier that the journal didn't record (main.ts). */
  kind: "FSDJump" | "CarrierJump" | "Location" | "CarrierLocation";
  system: string;
  id64: string | null;
  pos: Vec3;
}

export interface CommanderTrack {
  fid: string;
  name: string;
  jumps: Jump[];
  /** Their own fleet carrier, when the journals mention one. */
  carrier?: Carrier | null;
}

/** Somewhere a carrier was (or will be); `pos` is the catalogue's, or the boxel centre. */
export interface CarrierPlace {
  timestamp: string;
  system: string;
  id64: string | null;
  pos: Vec3 | null;
}

export interface Carrier {
  /** CarrierID, which is also its MarketID. */
  id: number;
  name: string | null;
  callsign: string | null;
  /** Where it was last seen. */
  at: CarrierPlace | null;
  /** A jump booked since: from `departure` (ISO, UTC) on it's at `to`. */
  jump: { timestamp: string; departure: string; to: CarrierPlace } | null;
  /** The commander is docked aboard it, as of their latest journal event, so goes where it goes. */
  aboard: boolean;  /** Being decommissioned: gone from this time on (ISO, UTC). */
  scrappedAt: string | null;
}

export interface CommanderPayload {
  journalDir: string | null;
  /** False when the journal folder doesn't exist. */
  found: boolean;
  commanders: CommanderTrack[];
  latestFid: string | null;
}

/** A VisitedStarsCache.dat the map reads (app/src-tauri/src/visited_files.rs). */
export interface VisitedCacheFile {
  path: string;
  /** The copy imported in Settings, rather than one of the game's own. */
  imported: boolean;
  /** Systems it lists; null when it can't be read. */
  systems: number | null;
  /** Unix seconds when it last changed (for the copy: when it was imported). */
  modified: number | null;
  error: string | null;
}

/** An entry from the game's VisitedStarsCache.dat (or the imported copy). */
export interface VisitedSystem {
  id64: string;
  visits: number;
  /** Days since 1601-01-01. */
  lastVisitDay: number;
  name: string | null;
  pos: Vec3;
  /** Not in the catalogue: `pos` is the boxel centre from the id64. */
  approximate: boolean;
}

// --- System details (app/src-tauri/src/details.rs) ----------------------------

/** Where a piece of system detail came from. */
export type DetailsSource = "journal" | "edsm" | "spansh";

export interface Sourced {
  source: DetailsSource;
  /** ISO timestamp the source last saw this, when known. */
  asOf: string | null;
}

export interface SystemOverview extends Sourced {
  allegiance: string | null;
  government: string | null;
  economy: string | null;
  secondEconomy: string | null;
  security: string | null;
  population: number | null;
  controllingFaction: string | null;
  controllingFactionState: string | null;
  /** Permit name when the system needs one. */
  permit: string | null;
}

export interface PowerplayInfo extends Sourced {
  controllingPower: string | null;
  /** Powerplay 2.0 state: Exploited, Fortified, Stronghold, Unoccupied, ... */
  state: string | null;
  /** 0..1 progress towards the next state, when reported. */
  controlProgress: number | null;
  reinforcement: number | null;
  undermining: number | null;
  powers: string[];
  /** Powers contesting an unoccupied system, with their progress (0..1). */
  conflict: { power: string; progress: number }[];
}

export interface FactionInfo {
  name: string;
  allegiance: string | null;
  government: string | null;
  /** 0..1 */
  influence: number | null;
  state: string | null;
  activeStates: string[];
  pendingStates: string[];
  recoveringStates: string[];
  happiness: string | null;
  controlling: boolean;
  /** Your reputation with them (journal only), -100..100. */
  myReputation: number | null;
}

/** A war, civil war or election (journal only). */
export interface ConflictInfo {
  kind: string;
  status: string | null;
  sides: { faction: string; stake: string | null; wonDays: number | null }[];
}

export interface FactionsInfo extends Sourced {
  factions: FactionInfo[];
  conflicts: ConflictInfo[];
}

export interface StationInfo extends Sourced {
  name: string;
  /** Coriolis, Orbis, Outpost, FleetCarrier, CraterOutpost, OnFootSettlement, ... */
  kind: string | null;
  marketId: number | null;
  distanceLs: number | null;
  /** Largest landing pad: "L", "M", "S", or null when unknown. */
  maxPad: "L" | "M" | "S" | null;
  services: string[];
  economy: string | null;
  faction: string | null;
  government: string | null;
  allegiance: string | null;
}

export interface BodiesInfo extends Sourced {
  count: number | null;
  primaryStar: string | null;
  scoopable: boolean | null;
}

export interface RemoteStatus {
  source: DetailsSource;
  /** False when the lookup failed; `error` says why. */
  ok: boolean;
  /** The site answered but has no record of the system. */
  missing: boolean;
  error: string | null;
  /** When the cached copy was fetched (ISO). */
  fetchedAt: string | null;
}

export interface SystemDetails {
  overview: SystemOverview | null;
  powerplay: PowerplayInfo | null;
  factions: FactionsInfo | null;
  stations: StationInfo[];
  bodies: BodiesInfo | null;
  /** Online lookups made (or served from the cache) for this answer. */
  remote: RemoteStatus[];
  /** Pages about this system on EDSM, Inara and Spansh. */
  links: { label: string; url: string }[];
}

// --- Friends (crates/galaxy-core/src/friends.rs) --------------------------------

/** What EDSM last knew about one commander. */
export interface FriendPosition {
  name: string;
  /** False when EDSM has no commander by this name (or the profile hides everything). */
  known: boolean;
  system: string | null;
  /** In-game coordinates (ly); null when the system has none on EDSM. */
  pos: Vec3 | null;
  /** When EDSM last saw them there ("YYYY-MM-DD HH:MM:SS" UTC); private profiles hide it. */
  date: string | null;
  /** The station they were docked at, when docked. */
  dockedAt: string | null;
  ship: string | null;
  /** Their EDSM profile page. */
  profileUrl: string | null;
}

/** One friends-list lookup: the position, or why there isn't one. */
export interface FriendStatus {
  name: string;
  position: FriendPosition | null;
  error: string | null;
}

/** Last known positions of the commanders in Settings → Friends. `refresh` skips the short cache. */
export const friendPositions = (refresh = false) => invoke<FriendStatus[]>("friend_positions", { refresh });
/** Saves the friends list (trimmed and deduplicated by the backend). */
export const setFriends = (names: string[]) => invoke<void>("set_friends", { names });
/** Names seen on the in-game friends list or in wings, newest first — suggestions. */
export const journalFriends = () => invoke<string[]>("journal_friends");

// --- Route plotting (app/src-tauri/src/routes.rs) ------------------------------

/** A ship's fuel model from the journal's Loadout event (galaxy-core/src/ship.rs). */
export interface ShipSpec {
  /** When the loadout was written (ISO). */
  timestamp: string;
  /** Internal ship type ("corsair", "python_nx", ...). */
  ship: string;
  shipName: string;
  shipIdent: string;
  baseMass: number;
  tankSize: number;
  internalTankSize: number;
  cargoCapacity: number;
  /** The game's own current-fuel maximum range (ly). */
  maxJumpRange: number;
  fuelPower: number;
  fuelMultiplier: number;
  optimalMass: number;
  maxFuelPerJump: number;
  /** Guardian FSD booster range (ly), 0 without one. */
  rangeBoost: number;
  superchargeMultiplier: number;
}

export type RouteMode = "neutron" | "galaxy" | "carrier";

export type RouteRequest =
  | { mode: "neutron"; from: string; to: string; range: number; efficiency: number }
  | {
      mode: "galaxy";
      source: string;
      destination: string;
      ship: ShipSpec;
      cargo: number;
      isSupercharged: boolean;
      useSupercharge: boolean;
      useInjections: boolean;
      excludeSecondary: boolean;
      refuelEveryScoopable: boolean;
    }
  | {
      mode: "carrier";
      source: string;
      destinations: string[];
      capacityUsed: number;
      calculateStartingFuel: boolean;
      squadron: boolean;
    };

/** One stop on a plotted route; which extras are filled depends on the plotter. */
export interface Waypoint {
  name: string;
  id64: string | null;
  pos: Vec3;
  /** Light years from the previous waypoint. */
  distance: number;
  /** Light years still to go after this one. */
  distanceLeft: number;
  /** Neutron plotter: estimated jumps to get here from the previous waypoint. */
  jumps: number | null;
  neutron: boolean;
  scoopable: boolean;
  /** Scoop here (galaxy plotter) or load tritium here (carrier). */
  refuel: boolean;
  /** Carrier: tonnes of tritium to load here. */
  restock: number | null;
  icyRing: boolean;
  pristine: boolean;
  fuelUsed: number | null;
  fuelLeft: number | null;
  /** Carrier: one of the systems the route was asked to reach. */
  destination: boolean;
}

export interface PlottedRoute {
  mode: RouteMode;
  source: string;
  destination: string;
  waypoints: Waypoint[];
  /** Light years along the route. */
  totalDistance: number;
  /** Neutron: Spansh's estimate of real jumps; others: one per waypoint. */
  totalJumps: number | null;
  /** Unix seconds. */
  plottedAt: number;
}

/** Light-seconds in the system map's frame (the orbital plane is x–y, z its normal). */
export type V3 = [number, number, number];
export type BodyKind = "star" | "planet" | "barycentre";
/** How a station was tied to its body (crates/galaxy-core/src/orrery/mod.rs). */
export type StationLink = "surface" | "edsm" | "inferred" | "unknown";

/** An orbit: the point at θ is centre + u·cos θ + v·sin θ. */
export interface Ellipse {
  centre: V3;
  u: V3;
  v: V3;
}

export interface MapRing {
  name: string;
  kind: string | null;
  innerLs: number;
  outerLs: number;
}

/** A star, planet or moon on the system map, in list order. */
export interface MapBody {
  bodyId: number;
  name: string;
  /** Without the system's name: "A 1 a". */
  shortName: string;
  kind: BodyKind;
  subtype: string | null;
  mainStar: boolean;
  /** The nearest listed body it orbits (barycentres aren't listed). */
  listParent: number | null;
  depth: number;
  position: V3;
  orbit: Ellipse | null;
  radiusLs: number | null;
  rings: MapRing[];
  /** The plane its rings lie in. */
  ringAxes: [V3, V3];
  landable: boolean;
  /** False when the source gave no orbit: placed by its arrival distance. */
  positionKnown: boolean;
  /** Where along its orbit it is isn't known: drawn at periapsis. */
  approximate: boolean;
  /** It orbits a planet. */
  moon: boolean;
}

export interface MapStation {
  name: string;
  kind: string | null;
  maxPad: string | null;
  marketId: number | null;
  body: number | null;
  link: StationLink;
  carrier: boolean;
  /** Its body's position: no source gives station orbits. */
  position: V3;
}

/** Everything the system map draws, positioned for `at`. */
export interface SystemMap {
  source: DetailsSource | null;
  asOf: string | null;
  at: string;
  /** EDSM only: where along their orbits the bodies are isn't known. */
  approximate: boolean;
  bodies: MapBody[];
  stations: MapStation[];
  remote: RemoteStatus[];
}

/** The active route as kept across restarts. */
export interface SavedRoute {
  route: PlottedRoute;
  /** Index of the waypoint the commander has reached. */
  progress: number;
  /** Copy the next waypoint's name to the clipboard after each jump. */
  copyNext: boolean;
}

/** The newest journal loadout for a commander (or any, when `fid` is unset). */
export const shipLoadout = (fid?: string | null) => invoke<ShipSpec | null>("ship_loadout", { fid: fid ?? null });
/** Plots on Spansh; takes seconds to minutes. Rejects with "cancelled" when superseded. */
export const plotRoute = (request: RouteRequest) => invoke<PlottedRoute>("plot_route", { request });
export const cancelPlot = () => invoke<void>("cancel_plot");
export const savedRoute = () => invoke<SavedRoute | null>("saved_route");
/** Persists the active route and progress; `null` clears it. */
export const saveRoute = (route: SavedRoute | null) => invoke<void>("save_route", { route });

export const datasetInfo = () => invoke<DataStatus>("dataset_info");
/** Everything known about a system, from the journals and online sources. `refresh` skips the cache. */
export const systemDetails = (id64: string | null, name: string, refresh = false) =>
  invoke<SystemDetails>("system_details", { id64, name, refresh });
/**
 * A system's bodies and stations for the system map, positioned for now.
 * `refresh` skips the cache; `offline` only reads it (the periodic update).
 */
export const systemMap = (id64: string | null, name: string, refresh = false, offline = false) =>
  invoke<SystemMap>("system_map", { id64, name, refresh, offline });
/** Opens a Spansh, Inara, EDSM, EDAstro or release page in the default browser. */
export const openExternal = (url: string) => invoke<void>("open_external", { url });
export const visitedSystems = () => invoke<VisitedSystem[]>("visited_systems");
export const searchSystems = (query: string) => invoke<SystemInfo[]>("search_systems", { query });
export const getSystem = (rowid: number) => invoke<SystemInfo | null>("get_system", { rowid });
export const commanderHistory = () => invoke<CommanderPayload>("commander_history");

export const getSettings = () => invoke<Settings>("get_settings");
export const saveViewSettings = (view: ViewSettings) => invoke<void>("save_view_settings", { view });
/** Saves the keyboard shortcuts that differ from the defaults. */
export const saveKeys = (keys: Record<string, string[]>) => invoke<void>("save_keys", { keys });
/** Puts a system behind a jump button; `null` clears it. */
export const setBookmark = (slot: Bookmark, system: SavedSystem | null) => invoke<void>("set_bookmark", { slot, system });
/** Switches to an existing build in `dir` (or its `data` subfolder). */
export const useDataDir = (dir: string) => invoke<DataStatus>("use_data_dir", { dir });
/** `null` goes back to the game's default journal folder. */
export const setJournalDir = (dir: string | null) => invoke<void>("set_journal_dir", { dir });
export const pickFolder = (title: string, start?: string) => invoke<string | null>("pick_folder", { title, start });
export const pickFile = (title: string, filterName: string, extensions: string[]) =>
  invoke<string | null>("pick_file", { title, filterName, extensions });
/** Imports a copy of a visited-stars cache, replacing any earlier one; null removes it. */
export const setVisitedImport = (path: string | null) => invoke<VisitedCacheFile[]>("set_visited_import", { path });
export const setDetailsSource = (source: OnlineSource) => invoke<void>("set_details_source", { source });
export const setUpdateReminders = (on: boolean) => invoke<void>("set_update_reminders", { on });
export const setAppUpdateCheck = (on: boolean) => invoke<void>("set_app_update_check", { on });
export const diskSpace = (dir: string) => invoke<DiskSpace>("disk_space", { dir });

/** A newer version of the app that can be installed (app/src-tauri/src/updates.rs). */
export interface AppUpdate {
  version: string;
  /** The version it replaces. */
  current: string;
  /** Its release page on GitHub. */
  page: string;
  /** The installer's size in bytes. */
  size: number;
}
/** Asks GitHub for a newer version; null when this one is the latest. */
export const checkAppUpdate = () => invoke<AppUpdate | null>("check_app_update");
/** Downloads and verifies what checkAppUpdate found, starts its installer and closes the app. */
export const installAppUpdate = () => invoke<void>("install_app_update");

/** Builds the catalogue from EDSM into `dir` (default: the current data folder). */
export const startBuild = (dir?: string, limit?: number) => invoke<string>("start_build", { dir, limit });
export const cancelBuild = () => invoke<boolean>("cancel_build");
export const buildStatus = () => invoke<BuildStatus | null>("build_status");

/** Progress of the populated-systems download (crates/ingest/src/populated.rs). */
export interface PopulatedProgress {
  bytesRead: number;
  bytesTotal: number | null;
  systems: number;
  seconds: number;
}

export interface PopulatedDone {
  ok: boolean;
  cancelled: boolean;
  error: string | null;
  systems: number | null;
  seconds: number | null;
}

/** Downloads Spansh's populated-systems dump into the data folder's populated.bin. */
export const startPopulatedUpdate = () => invoke<void>("start_populated_update");
export const cancelPopulatedUpdate = () => invoke<boolean>("cancel_populated_update");
/** Non-null while a download runs. */
export const populatedUpdateStatus = () => invoke<{ progress: PopulatedProgress | null } | null>("populated_update_status");

export function onPopulatedProgress(handler: (p: PopulatedProgress) => void): Promise<UnlistenFn> {
  return listen<PopulatedProgress>("populated-progress", (e) => handler(e.payload));
}

export function onPopulatedDone(handler: (d: PopulatedDone) => void): Promise<UnlistenFn> {
  return listen<PopulatedDone>("populated-done", (e) => handler(e.payload));
}

/** Progress of the points-of-interest download (crates/ingest/src/poi.rs). */
export interface PoiProgress {
  phase: "gec" | "edsm" | "carriers" | "codex";
  /** 1-based position of `phase` among `steps` files. */
  step: number;
  steps: number;
  /** Bytes of the current file read so far. */
  bytesRead: number;
  bytesTotal: number | null;
  pois: number;
  seconds: number;
}

export interface PoiDone {
  ok: boolean;
  cancelled: boolean;
  error: string | null;
  pois: number | null;
  seconds: number | null;
}

/** Downloads EDAstro's catalogues into the data folder's poi.json. */
export const startPoiUpdate = () => invoke<void>("start_poi_update");
export const cancelPoiUpdate = () => invoke<boolean>("cancel_poi_update");
/** Non-null while a download runs. */
export const poiUpdateStatus = () => invoke<{ progress: PoiProgress | null } | null>("poi_update_status");

export function onPoiProgress(handler: (p: PoiProgress) => void): Promise<UnlistenFn> {
  return listen<PoiProgress>("poi-progress", (e) => handler(e.payload));
}

export function onPoiDone(handler: (d: PoiDone) => void): Promise<UnlistenFn> {
  return listen<PoiDone>("poi-done", (e) => handler(e.payload));
}

export function onCommanderCarrier(handler: (fid: string, carrier: Carrier | null) => void): Promise<UnlistenFn> {
  return listen<{ fid: string; carrier: Carrier | null }>("commander-carrier", (e) => handler(e.payload.fid, e.payload.carrier));
}

export function onCommanderJump(handler: (fid: string, jump: Jump) => void): Promise<UnlistenFn> {
  return listen<{ fid: string; jump: Jump }>("commander-jump", (e) => handler(e.payload.fid, e.payload.jump));
}

export function onBuildProgress(handler: (p: BuildProgress) => void): Promise<UnlistenFn> {
  return listen<BuildProgress>("build-progress", (e) => handler(e.payload));
}

export function onBuildDone(handler: (d: BuildDone) => void): Promise<UnlistenFn> {
  return listen<BuildDone>("build-done", (e) => handler(e.payload));
}

/** URL of a file in the generated data dir, served by the backend's `galaxy` scheme. */
export function dataUrl(path: string): string {
  const windows = navigator.userAgent.includes("Windows");
  return windows ? `http://galaxy.localhost/${path}` : `galaxy://localhost/${path}`;
}

const MASS_CODES = "abcdefgh";

/** Mass-code letter (boxel size class) encoded in the low 3 bits of an id64. */
export function massCode(id64: string): string {
  return MASS_CODES[Number(BigInt(id64) & 7n)];
}
