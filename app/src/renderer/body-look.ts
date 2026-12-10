// What a planet or moon looks like on the maps: its colour by type, its
// rings' tints, the star whose light falls on it, and whether it opens as a
// globe. No runtime imports, so node can run this file directly.

import type { MapBody, MapStation } from "../api";

/** Planets and moons of a type the palette doesn't know, and rings of an unknown kind. */
export const PLANET_COLOUR = "#8a92a6";

/** By subtype, lower case: close to how the game shows each type. */
const SUBTYPE_COLOURS = new Map<string, string>([
  ["metal-rich body", "#77706a"],
  ["high metal content world", "#8c6f5a"],
  ["rocky body", "#a08a6c"],
  ["rocky ice world", "#9aa8b8"],
  ["icy body", "#d6e2ee"],
  ["water world", "#3f73b8"],
  ["earth-like world", "#4f8d8a"],
  ["ammonia world", "#b08a4a"],
  ["water giant", "#8fb6d8"],
  ["water giant with life", "#6fb0c8"],
  ["gas giant with water-based life", "#8cc0b0"],
  ["gas giant with ammonia-based life", "#c9a86a"],
  ["class i gas giant", "#d8c3a0"],
  ["class ii gas giant", "#e8e4d8"],
  ["class iii gas giant", "#7fa6d6"],
  ["class iv gas giant", "#7a7650"],
  ["class v gas giant", "#8e9a78"],
  ["helium-rich gas giant", "#d8d6cc"],
  ["helium gas giant", "#c8ccd0"],
]);

/** By ring kind, lower case. */
const RING_COLOURS = new Map<string, string>([
  ["icy", "#c8d8e8"],
  ["rocky", "#a89478"],
  ["metal rich", "#8a7a6a"],
  ["metallic", "#9a9aa2"],
]);

/** A planet or moon's colour from its subtype, as Spansh or EDSM spell it. */
export function subtypeColour(subtype: string | null): string {
  return SUBTYPE_COLOURS.get(subtype?.trim().toLowerCase() ?? "") ?? PLANET_COLOUR;
}

/** A ring's tint from its kind ("Icy", "Metal Rich"…). */
export function ringColour(kind: string | null): string {
  return RING_COLOURS.get(kind?.trim().toLowerCase() ?? "") ?? PLANET_COLOUR;
}

/**
 * The star whose light falls on `body`: the first star up its parents.
 * When the chain ends without one (a planet round a barycentre), breaks or
 * loops, the main star, else the lowest-id star. Null for a star, or a
 * system with no star.
 */
export function litBy(bodies: MapBody[], body: MapBody): MapBody | null {
  if (body.kind === "star") return null;
  const byId = new Map(bodies.map((b) => [b.bodyId, b]));
  const seen = new Set<number>([body.bodyId]);
  for (let id = body.listParent; id !== null && !seen.has(id); ) {
    seen.add(id);
    const parent = byId.get(id);
    if (!parent) break;
    if (parent.kind === "star") return parent;
    id = parent.listParent;
  }
  const stars = bodies.filter((b) => b.kind === "star");
  return stars.find((b) => b.mainStar) ?? stars.reduce<MapBody | null>((lo, b) => (lo && lo.bodyId < b.bodyId ? lo : b), null);
}

/** The globe's grid: the design system's line colour (--line), darkened on light globes. */
export type GridStyle = { colour: string; minor: number; major: number };
const GRID_USUAL: GridStyle = { colour: "#ffaa3c", minor: 0.28, major: 0.55 };
const GRID_DARK: GridStyle = { colour: "#4a2e10", minor: 0.4, major: 0.65 };

/**
 * The grid for a globe of `colour` (#rrggbb): orange lines vanish on a
 * light surface such as an icy body's, so those (relative luminance over
 * 0.5) get a dark grid.
 */
export function gridStyle(colour: string): GridStyle {
  const n = parseInt(colour.slice(1), 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const y = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return { ...(y > 0.5 ? GRID_DARK : GRID_USUAL) };
}

/**
 * Only landable planets and moons open as a globe. A source that left
 * isLandable out reads as not landable, so a body with a surface station,
 * or with the commander on it, opens all the same.
 */
export function opensAsPlanet(b: MapBody, stations: MapStation[], commanderOnIt: boolean): boolean {
  if (b.kind !== "planet") return false;
  return b.landable || commanderOnIt || stations.some((s) => s.link === "surface" && s.body === b.bodyId);
}
