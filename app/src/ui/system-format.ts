// Words and numbers for the system map: distances, kinds, the hover text.

import type { MapBody, MapStation, SystemMap, V3 } from "../api";
import { stationKey, type MapKey } from "../renderer/system";

const KM_PER_LS = 299_792.458;

/** "1,207 ls", "4.27 ls", "18,400 km"; "≈ " in front when `approx`. */
export function formatDistance(ls: number, approx = false): string {
  const text =
    ls >= 10
      ? `${Math.round(ls).toLocaleString()} ls`
      : ls >= 1
        ? `${ls.toFixed(2)} ls`
        : `${Math.round(ls * KM_PER_LS).toLocaleString()} km`;
  return approx ? `≈ ${text}` : text;
}

export function distance(a: V3, b: V3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function bodyOf(map: SystemMap, key: MapKey): MapBody | undefined {
  if (!key.startsWith("b")) return undefined;
  const id = Number(key.slice(1));
  return map.bodies.find((b) => b.bodyId === id);
}

export function stationOf(map: SystemMap, key: MapKey): MapStation | undefined {
  return key.startsWith("s") ? map.stations.find((s) => stationKey(s) === key) : undefined;
}

/** "≈" for distances to or from anything not placed exactly (stations, approximate bodies). */
export function isApprox(map: SystemMap, key: MapKey): boolean {
  const body = bodyOf(map, key);
  return map.approximate || !!stationOf(map, key) || (!!body && (body.approximate || !body.positionKnown));
}

/** The anchor-to-`key` distance as the line and labels show it, or null when there's none to give. */
export function lineDistance(map: SystemMap, key: MapKey, anchor: MapKey | null): string | null {
  if (!anchor || anchor === key) return null;
  const a = positionOf(map, anchor);
  const b = positionOf(map, key);
  if (!a || !b || distance(a, b) <= 1e-9) return null;
  return formatDistance(distance(a, b), isApprox(map, key) || isApprox(map, anchor));
}

export function positionOf(map: SystemMap, key: MapKey): V3 | undefined {
  return (bodyOf(map, key) ?? stationOf(map, key))?.position;
}

export function nameOf(map: SystemMap, key: MapKey): string {
  return bodyOf(map, key)?.shortName ?? stationOf(map, key)?.name ?? "";
}

/** "Earth-like world", "Orbis starport (L)", "Fleet carrier". */
export function kindLabel(item: MapBody | MapStation): string {
  if ("bodyId" in item) return item.subtype ?? (item.kind === "star" ? "Star" : "Body");
  const kind = item.kind ?? "Station";
  return item.maxPad ? `${kind} (${item.maxPad})` : kind;
}

/** Where a station is, in words: "on Mercury", "at Earth", "near Earth, inferred from distance". */
export function stationPlace(map: SystemMap, s: MapStation): string {
  const body = s.body !== null ? map.bodies.find((b) => b.bodyId === s.body)?.shortName : undefined;
  if (!body || s.link === "unknown") return "position unknown";
  if (s.link === "surface") return `on ${body}`;
  if (s.link === "inferred") return `near ${body}, inferred from distance`;
  return `at ${body}`;
}

/**
 * The hover label: "Abraham Lincoln · Orbis starport (L) · ≈ 507 ls from Sol · at Earth".
 * Stations are their body's distance away (no source gives station orbits), so "≈".
 */
export function hoverText(map: SystemMap, key: MapKey, anchor: MapKey | null): string {
  const body = bodyOf(map, key);
  const station = stationOf(map, key);
  const item = body ?? station;
  if (!item) return "";
  const parts = [body ? body.name : station!.name, kindLabel(item)];
  if (anchor === key) {
    parts.push("measuring from here");
  } else {
    // A station at the anchor's own body is "at" it; there's no distance to give.
    const d = lineDistance(map, key, anchor);
    if (d && anchor) parts.push(`${d} from ${nameOf(map, anchor)}`);
  }
  if (station) parts.push(stationPlace(map, station));
  if (body && !body.positionKnown) parts.push("position unknown");
  else if (body?.approximate) parts.push("position along its orbit unknown");
  return parts.join(" · ");
}
