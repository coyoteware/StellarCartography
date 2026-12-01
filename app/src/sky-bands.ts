// Which sky a system gets on the system map. There is one sky per band, not
// one per system:
// - five bands of distance from the galactic core (horizontal, in the plane);
// - the core's height in the sky in 5° steps, up to ±30° (below the plane,
//   the core is raised; above it, sunk).
// The core's direction around the horizon is exact: the system's real
// bearing to Sagittarius A* in the galaxy map's frame. The game doesn't say
// how a system's orrery is turned relative to the galaxy, so the system map
// takes the galaxy map's axes; that's a convention, not a measurement.

import { Vector3 } from "three";
import type { Vec3 } from "./api";
import { SGR_A, edToWorld } from "./renderer/coords";

/** The observer's distance from the core (kly) for each band. */
export const BAND_RADII_KLY = [2.5, 10, 20, 30, 45] as const;
export const BAND_NAMES = ["Core", "Inner disc", "Mid disc", "Outer disc", "Rim"] as const;
/** Upper edges of the first four bands (kly); the Rim takes the rest. */
const BAND_EDGES_KLY = [5, 15, 25, 35];
const ELEVATION_STEP = 5;
const ELEVATION_MAX = 30;

export interface SkyBand {
  distance: 0 | 1 | 2 | 3 | 4;
  /** Degrees the core sits above (+) or below (−) the plane: a multiple of 5, within ±30. */
  elevation: number;
}

/** Horizontal distance from the core (ly) and the core's height above the system (ly). */
function offset(pos: Vec3): { r: number; dy: number } {
  return { r: Math.hypot(SGR_A[0] - pos[0], SGR_A[2] - pos[2]), dy: SGR_A[1] - pos[1] };
}

export function skyBand(pos: Vec3): SkyBand {
  const { r, dy } = offset(pos);
  const kly = r / 1000;
  const index = BAND_EDGES_KLY.findIndex((edge) => kly < edge);
  const distance = (index < 0 ? BAND_EDGES_KLY.length : index) as SkyBand["distance"];
  const degrees = (Math.atan2(dy, r) * 180) / Math.PI;
  const stepped = Math.round(degrees / ELEVATION_STEP) * ELEVATION_STEP;
  // `+ 0` turns -0 into 0.
  const elevation = Math.max(-ELEVATION_MAX, Math.min(ELEVATION_MAX, stepped)) + 0;
  return { distance, elevation };
}

export function bandKey(b: SkyBand): string {
  return `${b.distance}:${b.elevation >= 0 ? "+" : ""}${b.elevation}`;
}

/** Where the band's sky is seen from (kly): out along the plane, and below it when the core is raised. */
export function observerFor(b: SkyBand): { r: number; y: number } {
  const r = BAND_RADII_KLY[b.distance];
  return { r, y: -r * Math.tan((b.elevation * Math.PI) / 180) + 0 };
}

/** The horizontal direction from the system to the core, in the galaxy map's (and system map's) frame. */
export function coreDirection(pos: Vec3): Vector3 {
  const d = edToWorld(SGR_A).sub(edToWorld(pos));
  d.y = 0;
  // Right at the core there's no direction to give: any will do.
  return d.length() < 1 ? new Vector3(0, 0, -1) : d.normalize();
}

/** Straight-line distance to the core (ly). */
export function coreDistanceLy(pos: Vec3): number {
  return Math.hypot(SGR_A[0] - pos[0], SGR_A[1] - pos[1], SGR_A[2] - pos[2]);
}
