// The planet map: one planet or moon as a unit globe at the origin, with
// its surface facilities, the commander when they're on it, and the
// great-circle arc from the anchor to whatever is hovered, and its rings.
// The globe takes its type's colour, lit from over the viewer's shoulder:
// how far the body has turned isn't known, so there's no day and night
// side. Drawn into View.planet, which depth tests: the sphere hides the
// grid, the arc and the rings behind it. Markers and labels don't depth
// test; each frame they're hidden when their point is over the horizon
// (u · c ≤ 1 for a unit direction u and the camera at c), and can't be
// picked there.

import * as THREE from "three";
import { type FacilityClass, type LatLon, greatCircle, headingVector, surfaceVector } from "../ui/planet-format";
import { projector } from "./pick";
import { PLANET_COLOUR, gridStyle } from "./body-look";
import { litMaterial } from "./lit";
import { PIN_LABEL_OFFSET, onPin, pinSprite, sizePinSprite } from "./pins";
import { srgb } from "./poi";
import { ACCENT, ICE, type MapKey, SHAPE, STATION_COLOUR, markerMaterial } from "./system";

/** The commander, or a facility by its system map key. */
export type PlanetKey = "cmdr" | MapKey;

export interface PlanetPoint {
  key: PlanetKey;
  name: string;
  at: LatLon;
  cls: FacilityClass | "commander";
  /** The commander's heading while their position is live. */
  heading: number | null;
}

/** Heights above the unit sphere, so each draws clear of the one below. */
const GRID_R = 1.001;
const MARKER_R = 1.003;
const ARC_R = 1.004;
/** Marker sizes in CSS pixels. */
const SIZE: Record<FacilityClass, number> = { port: 9, outpost: 9, settlement: 7, construction: 8 };
const SHAPE_OF: Record<FacilityClass, number> = {
  port: SHAPE.square,
  outpost: SHAPE.square,
  settlement: SHAPE.square,
  construction: SHAPE.frame,
};
const RANK: Record<PlanetPoint["cls"], number> = { commander: 0, port: 1, outpost: 2, settlement: 3, construction: 4 };
const ANCHOR_RING_SIZE = 24;
/** The commander's heading arrow, CSS px. */
const HEADING_PX = 24;
const BARB_PX = 7;
const GRID_STEP = 30;
const MAX_LABELS = 60;
const LABEL_FONT_PX = 11;
/** The globe's light, in camera space: upper left, in front of the viewer. */
const LIGHT_VIEW = new THREE.Vector3(-0.5, 0.55, 0.65).normalize();
const RING_OPACITY = 0.35;

export class PlanetLayer {
  readonly object = new THREE.Group();
  private readonly globeMaterial = litMaterial(PLANET_COLOUR, true);
  private readonly globe = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), this.globeMaterial);
  private readonly grid = new THREE.Group();
  /** Ring meshes in the equator's plane, radii in body radii. */
  private readonly rings = new THREE.Group();
  /** What the ring meshes were built from, so an unchanged set isn't rebuilt. */
  private ringKey = "[]";
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material = markerMaterial();
  private readonly markers: THREE.Points;
  private readonly anchorMaterial = markerMaterial();
  private readonly anchorMarker: THREE.Points;
  private readonly pin = pinSprite("you");
  private readonly heading: THREE.LineSegments;
  private readonly arc: THREE.Line;
  private points: PlanetPoint[] = [];
  /** Facilities only, in marker order: the commander is the pin. */
  private facilities: PlanetPoint[] = [];
  private readonly byKey = new Map<PlanetKey, PlanetPoint>();
  private anchor: PlanetKey | null = null;
  private hover: PlanetKey | null = null;
  private arcText: string | null = null;
  private readonly labelPool: HTMLDivElement[] = [];
  private readonly arcLabel: HTMLDivElement;
  private readonly poles: [HTMLDivElement, HTMLDivElement];

  constructor(private readonly labelRoot: HTMLElement) {
    this.globe.renderOrder = 0;
    this.buildGrid();

    this.markers = new THREE.Points(this.geometry, this.material);
    this.markers.frustumCulled = false;
    this.markers.renderOrder = 3;

    const g = new THREE.BufferGeometry();
    const accent = srgb(ACCENT);
    g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0], 3));
    g.setAttribute("shape", new THREE.Float32BufferAttribute([SHAPE.ring], 1));
    g.setAttribute("size", new THREE.Float32BufferAttribute([ANCHOR_RING_SIZE], 1));
    g.setAttribute("colour", new THREE.Float32BufferAttribute([accent.x, accent.y, accent.z], 3));
    g.setAttribute("offset", new THREE.Float32BufferAttribute([0, 0], 2));
    this.anchorMarker = new THREE.Points(g, this.anchorMaterial);
    this.anchorMarker.frustumCulled = false;
    this.anchorMarker.renderOrder = 4;

    this.pin.renderOrder = 6;
    this.pin.visible = false;

    const hg = new THREE.BufferGeometry();
    hg.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(6 * 3), 3));
    this.heading = new THREE.LineSegments(
      hg,
      new THREE.LineBasicMaterial({ color: new THREE.Color(ICE), depthTest: false, depthWrite: false, transparent: true }),
    );
    this.heading.frustumCulled = false;
    this.heading.renderOrder = 5;
    this.heading.visible = false;

    const ag = new THREE.BufferGeometry();
    ag.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(65 * 3), 3));
    this.arc = new THREE.Line(ag, new THREE.LineBasicMaterial({ color: new THREE.Color(ICE), depthWrite: false, transparent: true }));
    this.arc.frustumCulled = false;
    this.arc.renderOrder = 2;
    this.arc.visible = false;

    this.object.add(this.globe, this.grid, this.rings, this.arc, this.markers, this.anchorMarker, this.heading, this.pin);
    this.object.visible = false;

    this.arcLabel = this.makeLabel("line-label");
    this.arcLabel.hidden = true;
    this.poles = [this.makeLabel("planet-pole"), this.makeLabel("planet-pole")];
    this.poles[0].textContent = "N";
    this.poles[1].textContent = "S";
    for (const p of this.poles) p.hidden = true;
  }

  /** Draws `points` on a globe of `globeColour`, keeping the anchor and hover when they're still there. */
  set(points: PlanetPoint[], globeColour: string): void {
    this.points = points;
    this.byKey.clear();
    for (const p of points) this.byKey.set(p.key, p);
    this.facilities = points.filter((p) => p.cls !== "commander");
    if (this.anchor && !this.byKey.has(this.anchor)) this.anchor = null;
    if (this.hover && !this.byKey.has(this.hover)) this.hover = null;
    this.globeMaterial.uniforms.uColour.value.set(globeColour);
    const grid = gridStyle(globeColour);
    for (const l of this.grid.children as THREE.Line[]) {
      const m = l.material as THREE.LineBasicMaterial;
      m.color.set(grid.colour);
      m.opacity = l.userData.major ? grid.major : grid.minor;
    }

    const n = this.facilities.length;
    const pos = new Float32Array(n * 3);
    const shape = new Float32Array(n);
    const size = new Float32Array(n);
    const colour = new Float32Array(n * 3);
    const c = srgb(STATION_COLOUR);
    this.facilities.forEach((p, i) => {
      const cls = p.cls as FacilityClass;
      pos.set(surfaceVector(p.at).map((v) => v * MARKER_R), i * 3);
      shape[i] = SHAPE_OF[cls];
      size[i] = SIZE[cls];
      colour.set([c.x, c.y, c.z], i * 3);
    });
    this.geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.geometry.setAttribute("shape", new THREE.BufferAttribute(shape, 1));
    this.geometry.setAttribute("size", new THREE.BufferAttribute(size, 1));
    this.geometry.setAttribute("colour", new THREE.BufferAttribute(colour, 3));
    this.geometry.setAttribute("offset", new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    this.geometry.setDrawRange(0, n);

    const cmdr = this.byKey.get("cmdr");
    this.pin.visible = !!cmdr;
    if (cmdr) this.pin.position.fromArray(surfaceVector(cmdr.at).map((v) => v * MARKER_R));
    this.placeAnchor();
    this.object.visible = true;
  }

  setAnchor(key: PlanetKey | null): void {
    this.anchor = key && this.byKey.has(key) ? key : null;
    this.placeAnchor();
  }

  /** Highlights `key` and draws the arc to it from the anchor, with `text` at its middle. */
  setHover(key: PlanetKey | null, text: string | null): void {
    this.hover = key && this.byKey.has(key) ? key : null;
    this.arcText = this.hover ? text : null;
    this.placeAnchor();
  }

  /** The point under (x, y), CSS pixels from the canvas's top left; only on the near side. */
  pick(camera: THREE.PerspectiveCamera, width: number, height: number, x: number, y: number, radius: number): PlanetKey | null {
    if (!this.object.visible) return null;
    const project = projector(camera, width, height);
    const c = camera.position;
    let best: PlanetKey | null = null;
    let bestD = Infinity;
    for (const p of this.points) {
      const u = surfaceVector(p.at);
      if (!faces(u, c)) continue;
      const s = project(u[0] * MARKER_R, u[1] * MARKER_R, u[2] * MARKER_R);
      if (!s) continue;
      const dx = x - s.sx;
      const dy = y - s.sy;
      const d = Math.hypot(dx, dy);
      if (p.cls === "commander") {
        // The pin is drawn over everything: on it, it wins.
        if (onPin(dx, dy, radius)) return p.key;
        continue;
      }
      if (d <= SIZE[p.cls] / 2 + radius && d < bestD) {
        bestD = d;
        best = p.key;
      }
    }
    return best;
  }

  /** The direction from the centre to a point, to turn the camera to it. */
  directionOf(key: PlanetKey): THREE.Vector3 | null {
    const p = this.byKey.get(key);
    return p ? new THREE.Vector3(...surfaceVector(p.at)) : null;
  }

  /** The body's rings, in body radii, round the equator; unlit, tinted by kind. */
  setRings(bands: { inner: number; outer: number; colour: string }[]): void {
    const key = JSON.stringify(bands.map((b) => [b.inner, b.outer, b.colour]));
    if (key === this.ringKey) return;
    this.ringKey = key;
    for (const m of [...this.rings.children] as THREE.Mesh[]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      this.rings.remove(m);
    }
    for (const b of bands) {
      const mesh = new THREE.Mesh(
        new THREE.RingGeometry(b.inner, b.outer, 128, 1),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(b.colour),
          transparent: true,
          opacity: RING_OPACITY,
          side: THREE.DoubleSide,
          depthTest: true,
          depthWrite: false,
        }),
      );
      // RingGeometry lies in XY; the equator is XZ.
      mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 1;
      this.rings.add(mesh);
    }
  }

  /** Per frame: hides what's over the horizon, sizes the pin and its arrow, places labels. */
  update(camera: THREE.PerspectiveCamera, width: number, height: number, pixelRatio: number): void {
    if (!this.object.visible) return;
    // Over the shoulder: the light turns with the camera.
    this.globeMaterial.uniforms.uLight.value.copy(LIGHT_VIEW).applyQuaternion(camera.quaternion);
    for (const m of [this.material, this.anchorMaterial]) {
      m.uniforms.uPixelRatio.value = pixelRatio;
      m.uniforms.uViewport.value.set(width, height);
    }
    const c = camera.position;
    const sizes = this.geometry.getAttribute("size") as THREE.BufferAttribute | undefined;
    if (sizes) {
      this.facilities.forEach((p, i) => sizes.setX(i, faces(surfaceVector(p.at), c) ? SIZE[p.cls as FacilityClass] : 0));
      sizes.needsUpdate = true;
    }
    const anchor = this.anchor ? this.byKey.get(this.anchor) : undefined;
    const ringSize = this.anchorMarker.geometry.getAttribute("size") as THREE.BufferAttribute;
    ringSize.setX(0, anchor && faces(surfaceVector(anchor.at), c) ? ANCHOR_RING_SIZE : 0);
    ringSize.needsUpdate = true;

    const focal = height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    const cmdr = this.byKey.get("cmdr");
    const cmdrFaces = !!cmdr && faces(surfaceVector(cmdr.at), c);
    this.pin.visible = cmdrFaces;
    if (cmdrFaces) sizePinSprite(this.pin, camera, height);
    this.heading.visible = cmdrFaces && cmdr!.heading !== null;
    if (this.heading.visible) this.placeHeading(cmdr!, this.pin.position.distanceTo(c) / focal);

    this.placeLabels(camera, width, height);
  }

  /** Removes everything drawn. */
  clear(): void {
    this.setRings([]);
    this.points = [];
    this.facilities = [];
    this.byKey.clear();
    this.anchor = this.hover = null;
    this.arcText = null;
    this.geometry.setDrawRange(0, 0);
    this.pin.visible = this.heading.visible = this.arc.visible = false;
    for (const el of this.labelPool) el.remove();
    this.labelPool.length = 0;
    this.arcLabel.hidden = true;
    for (const p of this.poles) p.hidden = true;
    this.object.visible = false;
  }

  /** Lines every 30°: latitudes −60…60 and meridians, the equator and 0° meridian brighter. */
  private buildGrid(): void {
    const line = (pts: LatLon[], major: boolean) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pts.flatMap((p) => surfaceVector(p).map((v) => v * GRID_R)), 3));
      const style = gridStyle(PLANET_COLOUR);
      const m = new THREE.LineBasicMaterial({
        color: new THREE.Color(style.colour),
        transparent: true,
        opacity: major ? style.major : style.minor,
        depthWrite: false,
      });
      const l = new THREE.Line(g, m);
      l.renderOrder = 1;
      l.userData = { major };
      this.grid.add(l);
    };
    const steps = (n: number) => Array.from({ length: n + 1 }, (_, i) => i);
    for (let lat = -90 + GRID_STEP; lat < 90; lat += GRID_STEP) {
      line(steps(180).map((i) => ({ lat, lon: -180 + i * 2 })), lat === 0);
    }
    for (let lon = -180; lon < 180; lon += GRID_STEP) {
      line(steps(90).map((i) => ({ lat: -90 + i * 2, lon })), lon === 0);
    }
  }

  /** The anchor's ring, the hover highlight and the arc between them. */
  private placeAnchor(): void {
    const hoverIndex = this.hover ? this.facilities.findIndex((p) => p.key === this.hover) : -1;
    this.material.uniforms.uHover.value = hoverIndex;
    const anchor = this.anchor ? this.byKey.get(this.anchor) : undefined;
    this.anchorMarker.visible = !!anchor;
    if (anchor) {
      const v = surfaceVector(anchor.at).map((x) => x * MARKER_R);
      (this.anchorMarker.geometry.getAttribute("position") as THREE.BufferAttribute).setXYZ(0, v[0], v[1], v[2]).needsUpdate = true;
    }
    const hovered = this.hover ? this.byKey.get(this.hover) : undefined;
    this.arc.visible = !!(anchor && hovered && hovered !== anchor);
    if (this.arc.visible) {
      const pts = greatCircle(anchor!.at, hovered!.at, 64);
      const attr = this.arc.geometry.getAttribute("position") as THREE.BufferAttribute;
      pts.forEach((p, i) => attr.setXYZ(i, p[0] * ARC_R, p[1] * ARC_R, p[2] * ARC_R));
      attr.needsUpdate = true;
      this.arc.geometry.setDrawRange(0, pts.length);
    }
  }

  /** The commander's heading: a shaft along it and two barbs, `scale` world units per CSS px. */
  private placeHeading(cmdr: PlanetPoint, scale: number): void {
    const u = new THREE.Vector3(...surfaceVector(cmdr.at));
    const h = new THREE.Vector3(...headingVector(cmdr.at, cmdr.heading!));
    const side = new THREE.Vector3().crossVectors(u, h);
    const start = this.pin.position.clone();
    const tip = start.clone().addScaledVector(h, HEADING_PX * scale);
    const barb = (sign: number) =>
      tip
        .clone()
        .addScaledVector(h, -Math.cos(Math.PI / 6) * BARB_PX * scale)
        .addScaledVector(side, sign * Math.sin(Math.PI / 6) * BARB_PX * scale);
    const attr = this.heading.geometry.getAttribute("position") as THREE.BufferAttribute;
    [start, tip, tip, barb(1), tip, barb(-1)].forEach((p, i) => attr.setXYZ(i, p.x, p.y, p.z));
    attr.needsUpdate = true;
  }

  /**
   * Names beside the markers on the near side: the anchor and the hovered
   * point always, then the commander, ports, outposts, settlements and
   * construction sites, skipping any that would overlap one already placed.
   */
  private placeLabels(camera: THREE.PerspectiveCamera, width: number, height: number): void {
    const project = projector(camera, width, height);
    const c = camera.position;
    const placed: [number, number, number, number][] = [];
    const clashes = (box: [number, number, number, number]) =>
      placed.some((b) => box[0] < b[2] && b[0] < box[2] && box[1] < b[3] && b[1] < box[3]);

    // The poles first: they're few and fixed.
    [1, -1].forEach((y, i) => {
      const el = this.poles[i];
      const s = faces([0, y, 0], c) ? project(0, y * MARKER_R, 0) : null;
      el.hidden = !s;
      if (!s) return;
      const x0 = s.sx - 4;
      const y0 = s.sy - LABEL_FONT_PX * 0.75;
      el.style.transform = `translate(${x0.toFixed(1)}px, ${y0.toFixed(1)}px)`;
      placed.push([x0, y0, x0 + 10, y0 + LABEL_FONT_PX * 1.5]);
    });

    // The arc's distance, at its middle, next.
    let m: { sx: number; sy: number } | null = null;
    if (this.arc.visible && this.arcText) {
      const attr = this.arc.geometry.getAttribute("position") as THREE.BufferAttribute;
      const k = Math.floor(this.arc.geometry.drawRange.count / 2);
      const mid: [number, number, number] = [attr.getX(k), attr.getY(k), attr.getZ(k)];
      if (faces(mid, c)) m = project(...mid);
    }
    this.arcLabel.hidden = !m;
    if (m) {
      const w = this.arcText!.length * LABEL_FONT_PX * 0.56 + 8;
      const x0 = m.sx - w / 2;
      const y0 = m.sy - LABEL_FONT_PX * 1.6;
      if (this.arcLabel.textContent !== this.arcText) this.arcLabel.textContent = this.arcText;
      this.arcLabel.style.transform = `translate(${x0.toFixed(1)}px, ${y0.toFixed(1)}px)`;
      placed.push([x0, y0, x0 + w, y0 + LABEL_FONT_PX * 1.5]);
    }

    const candidates: { p: PlanetPoint; sx: number; sy: number; rank: number }[] = [];
    for (const p of this.points) {
      const u = surfaceVector(p.at);
      if (!faces(u, c)) continue;
      const s = project(u[0] * MARKER_R, u[1] * MARKER_R, u[2] * MARKER_R);
      if (!s || s.sx < 0 || s.sy < 0 || s.sx > width || s.sy > height) continue;
      const lit = p.key === this.anchor || p.key === this.hover;
      candidates.push({ p, sx: s.sx, sy: s.sy, rank: lit ? -1 : RANK[p.cls] });
    }
    candidates.sort((a, b) => a.rank - b.rank);
    let used = 0;
    for (const cand of candidates) {
      if (used >= MAX_LABELS) break;
      const cmdr = cand.p.cls === "commander";
      const x0 = cmdr ? cand.sx + PIN_LABEL_OFFSET.x : cand.sx + SIZE[cand.p.cls as FacilityClass] / 2 + 3;
      let y0 = cmdr ? cand.sy + PIN_LABEL_OFFSET.y : cand.sy - LABEL_FONT_PX * 0.75;
      const w = cand.p.name.length * LABEL_FONT_PX * 0.56 + 8;
      let box: [number, number, number, number] = [x0, y0, x0 + w, y0 + LABEL_FONT_PX * 1.5];
      // The anchor's and the hovered point's names always show: one that
      // would cover another steps down a line instead.
      for (let tries = 0; cand.rank < 0 && tries < 4 && clashes(box); tries++) {
        y0 += LABEL_FONT_PX * 1.5;
        box = [x0, y0, x0 + w, y0 + LABEL_FONT_PX * 1.5];
      }
      if (cand.rank >= 0 && clashes(box)) continue;
      placed.push(box);
      const el = this.label(used++);
      if (el.textContent !== cand.p.name) el.textContent = cand.p.name;
      el.style.transform = `translate(${x0.toFixed(1)}px, ${y0.toFixed(1)}px)`;
      el.classList.toggle("lit", cand.rank < 0);
      el.hidden = false;
    }
    for (let k = used; k < this.labelPool.length; k++) this.labelPool[k].hidden = true;
  }

  private label(k: number): HTMLDivElement {
    let el = this.labelPool[k];
    if (!el) {
      el = this.makeLabel();
      this.labelPool.push(el);
    }
    return el;
  }

  /** A label in the system map's label layer, so it shows in its mode. */
  private makeLabel(extra?: string): HTMLDivElement {
    const el = document.createElement("div");
    el.className = `poi-label system-label planet-label${extra ? ` ${extra}` : ""}`;
    this.labelRoot.append(el);
    return el;
  }
}

/** Whether the point in direction `u` (any length from the centre) is on the camera's side of the horizon. */
function faces(u: ArrayLike<number>, c: THREE.Vector3): boolean {
  const len = Math.hypot(u[0], u[1], u[2]);
  return (u[0] * c.x + u[1] * c.y + u[2] * c.z) / len > 1;
}
