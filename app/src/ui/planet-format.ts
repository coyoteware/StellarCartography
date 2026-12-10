// Surface maths and wording for the planet map. Positions are game
// coordinates: latitude positive north, longitude positive east, degrees.
// No runtime imports, so node can run this file directly.

import type { CommanderSurface, MapBody, MapRing } from "../api";

export type LatLon = { lat: number; lon: number };
export type Vec = [number, number, number];
export type FacilityClass = "port" | "outpost" | "settlement" | "construction";

export const KM_PER_LS = 299_792.458;

const RAD = Math.PI / 180;

/** The point on the unit globe: north +Y, east to the right seen from outside. */
export function surfaceVector(p: LatLon): Vec {
  const φ = p.lat * RAD;
  const λ = p.lon * RAD;
  return [Math.cos(φ) * Math.sin(λ), Math.sin(φ), Math.cos(φ) * Math.cos(λ)];
}

/** Great-circle distance (haversine). */
export function surfaceDistanceKm(a: LatLon, b: LatLon, radiusKm: number): number {
  const φ1 = a.lat * RAD;
  const φ2 = b.lat * RAD;
  const dφ = φ2 - φ1;
  const dλ = (b.lon - a.lon) * RAD;
  const h = Math.sin(dφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
  return 2 * radiusKm * Math.asin(Math.sqrt(Math.min(1, h)));
}

/** Initial bearing from a to b, in [0, 360). */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const φ1 = a.lat * RAD;
  const φ2 = b.lat * RAD;
  const dλ = (b.lon - a.lon) * RAD;
  const y = Math.sin(dλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
  const deg = Math.atan2(y, x) / RAD;
  return ((deg % 360) + 360) % 360;
}

/**
 * `segments + 1` unit vectors from a to b the short way round. The same
 * point gives `[v, v]`; opposite points go over the point 90° along a's
 * meridian.
 */
export function greatCircle(a: LatLon, b: LatLon, segments: number): Vec[] {
  const va = surfaceVector(a);
  const vb = surfaceVector(b);
  const dot = Math.max(-1, Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]));
  // The part of b square to a: the direction the arc leaves a in.
  let u: Vec = [vb[0] - va[0] * dot, vb[1] - va[1] * dot, vb[2] - va[2] * dot];
  const len = Math.hypot(...u);
  let angle = Math.acos(dot);
  if (len < 1e-9) {
    if (dot > 0) return [va, [...va]];
    u = surfaceVector({ lat: a.lat + 90, lon: a.lon });
    angle = Math.PI;
  } else {
    u = [u[0] / len, u[1] / len, u[2] / len];
  }
  const n = Math.max(1, Math.round(segments));
  const out: Vec[] = [];
  for (let i = 0; i <= n; i++) {
    const t = (angle * i) / n;
    const c = Math.cos(t);
    const s = Math.sin(t);
    out.push([va[0] * c + u[0] * s, va[1] * c + u[1] * s, va[2] * c + u[2] * s]);
  }
  return out;
}

/** The unit tangent at p pointing along a compass heading. */
export function headingVector(p: LatLon, headingDeg: number): Vec {
  const φ = p.lat * RAD;
  const λ = p.lon * RAD;
  const h = headingDeg * RAD;
  const north: Vec = [-Math.sin(φ) * Math.sin(λ), Math.cos(φ), -Math.sin(φ) * Math.cos(λ)];
  const east: Vec = [Math.cos(λ), 0, -Math.sin(λ)];
  const c = Math.cos(h);
  const s = Math.sin(h);
  return [north[0] * c + east[0] * s, north[1] * c + east[1] * s, north[2] * c + east[2] * s];
}

/** `850 m`, `4.2 km`, `412 km`, `1,240 km`. */
export function formatSurfaceDistance(km: number): string {
  const m = Math.round(km * 1000);
  if (m < 1000) return `${m} m`;
  const tenths = Math.round(km * 10) / 10;
  if (tenths < 10) return `${tenths.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString()} km`;
}

/** `213°`, 0–359. */
export function formatBearing(deg: number): string {
  return `${Math.round(deg) % 360}°`;
}

/** As the game's HUD shows them: `-50.5409, -41.7654`. */
export function formatLatLon(p: LatLon): string {
  const f = (v: number) => (Math.abs(v) < 0.00005 ? 0 : v).toFixed(4);
  return `${f(p.lat)}, ${f(p.lon)}`;
}

/** The marker a surface facility gets, from its kind label. */
export function facilityClass(kind: string | null): FacilityClass {
  switch (kind) {
    case "Planetary port":
      return "port";
    case "Planetary outpost":
      return "outpost";
    case "Construction site":
      return "construction";
    default:
      return "settlement";
  }
}

/** Whether the commander's position is on this body of this system. */
export function commanderOn(s: CommanderSurface | null, id64: string | null, bodyName: string): boolean {
  if (!s || s.id64 === null || id64 === null || s.id64 !== id64) return false;
  return s.position.body.toLowerCase() === bodyName.toLowerCase();
}

/** The radius to measure with: the body's, else the game's while the commander is on it. */
export function radiusKm(body: MapBody, here: CommanderSurface | null): number | null {
  if (body.radiusLs !== null && body.radiusLs > 0) return body.radiusLs * KM_PER_LS;
  const m = here?.position.planetRadiusM;
  return m !== null && m !== undefined && m > 0 ? m / 1000 : null;
}

/** `landed`, `in the SRV`, `on foot`, `flying at 12 km`. */
export function stateText(s: CommanderSurface): string {
  switch (s.position.state) {
    case "landed":
      return "landed";
    case "srv":
      return "in the SRV";
    case "foot":
      return "on foot";
    default:
      return `flying at ${formatSurfaceDistance(s.position.altitudeM / 1000)}`;
  }
}

/** `Walz Depot · Planetary outpost (M) · 2,011 km at 121° from Ehrlich City · -50.5409, -41.7654` */
export function hoverText(
  target: { name: string; kind: string; at: LatLon },
  anchor: { name: string; at: LatLon; you: boolean } | null,
  same: boolean,
  radius: number | null,
): string {
  const parts = [target.name, target.kind];
  if (same) {
    parts.push("measuring from here");
  } else if (anchor) {
    if (radius === null) {
      parts.push("radius unknown");
    } else {
      const from = anchor.you ? "you" : anchor.name;
      const d = formatSurfaceDistance(surfaceDistanceKm(anchor.at, target.at, radius));
      parts.push(`${d} at ${formatBearing(bearingDeg(anchor.at, target.at))} from ${from}`);
    }
  }
  parts.push(formatLatLon(target.at));
  return parts.join(" · ");
}

/** A ring round the globe, in body radii. */
export type RingBand = { inner: number; outer: number; kind: string | null };

/** A body's rings in body radii; none without a radius to scale them by. */
export function ringBands(rings: MapRing[], radiusKm: number | null): RingBand[] {
  if (radiusKm === null || !(radiusKm > 0)) return [];
  const ls = radiusKm / KM_PER_LS;
  return rings.filter((r) => r.outerLs > r.innerLs).map((r) => ({ inner: r.innerLs / ls, outer: r.outerLs / ls, kind: r.kind }));
}

const RING_VIEW_MIN = Math.sin((25 * Math.PI) / 180);

/**
 * The unit direction of `dir`, lifted to at least 25° from the equator's
 * plane (north when on it), its longitude kept: a ringed globe seen from
 * the ring plane shows its rings edge-on, as nothing.
 */
export function clearOfRingPlane(dir: Vec): Vec {
  const [x, y, z] = dir;
  const len = Math.hypot(x, y, z);
  if (Math.abs(y) / len >= RING_VIEW_MIN) return [x / len, y / len, z / len];
  const flat = Math.hypot(x, z);
  const [ux, uz] = flat > 0 ? [x / flat, z / flat] : [0, 1];
  const cos = Math.sqrt(1 - RING_VIEW_MIN * RING_VIEW_MIN);
  return [ux * cos, (y < 0 ? -1 : 1) * RING_VIEW_MIN, uz * cos];
}

/**
 * The planet map's clipping planes for the camera at `camera` (body radii,
 * globe at the origin) with rings spanning `rings` in its equator's plane:
 * near at half the distance to the nearest thing drawn, the surface or the
 * rings, so the depth test keeps its precision; far beyond everything.
 */
export function planetClip(camera: Vec, rings: { inner: number; outer: number } | null): { near: number; far: number } {
  const [x, y, z] = camera;
  const dist = Math.hypot(x, y, z);
  let nearest = dist - 1.01;
  if (rings) {
    const r = Math.hypot(x, z);
    nearest = Math.min(nearest, Math.hypot(y, Math.max(0, rings.inner - r, r - rings.outer)));
  }
  return { near: Math.max(nearest * 0.5, 1e-5), far: dist + (rings ? rings.outer : 1) + 1 };
}
