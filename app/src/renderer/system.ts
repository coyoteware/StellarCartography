// The system map: one system's bodies and stations at true distances, in
// light-seconds, drawn into View.system.
//
// Everything is placed by the backend (crates/galaxy-core/src/orrery), in a
// frame whose orbital plane is x–y; here that becomes three.js's horizontal
// x–z plane (y up), so the keyboard flight that keeps to the plane works as
// on the galaxy map. Positions are shifted by an origin (a body the view is
// on) before they go to the GPU, so float precision holds close to a moon
// hundreds of thousands of light-seconds out.
//
// Markers keep a fixed size on screen: at true size nearly everything would
// vanish. Once a body's true radius is bigger on screen than its marker, it
// is drawn as a sphere instead. Nothing depth tests: orbits, rings and
// markers draw in a fixed order, so the clipping planes can span a system.

import * as THREE from "three";
import type { MapBody, MapStation, SystemMap, V3 } from "../api";
import { STAR_SEQUENCE, starClass } from "../overlays";
import { litBy, ringColour, subtypeColour } from "./body-look";
import { litMaterial } from "./lit";
import { srgb } from "./poi";
import { projector } from "./pick";

/** A body (`b` + body id) or a station (`s` + its MarketID, or `s:` + its name). */
export type MapKey = `b${number}` | `s${string}`;

/** A station's key: stable when stations come and go (fleet carriers do). */
export function stationKey(s: MapStation): MapKey {
  return s.marketId !== null ? `s${s.marketId}` : `s:${s.name}`;
}

/** Marker sizes in CSS pixels. */
const STAR_SIZE = 13;
const PLANET_SIZE = 10;
const MOON_SIZE = 8;
const STATION_SIZE = 8;
const ANCHOR_RING_SIZE = 24;
const HIGHLIGHT_SCALE = 1.35;
/** How far (CSS px) a body's stations sit from it on screen, so each can be picked. */
const STATION_OFFSET = 9;
/** Orbits fade out below this many pixels across. */
const ORBIT_FADE_PX = 12;
/** Moons are labelled once this far (CSS px) from their planet on screen. */
const MOON_LABEL_PX = 24;
const LABEL_FONT_PX = 11;
const MAX_LABELS = 60;
/** Vertices per orbit, crowded round the body so it sits on the line close up. */
const ORBIT_SEGMENTS = 256;

/** Marker shapes for markerMaterial's `shape` attribute. A frame is an outlined square. */
export const SHAPE = { dot: 0, square: 1, diamond: 2, ring: 3, frame: 4 } as const;

const OTHER_STAR_COLOUR = "#c9ccd4";
export const STATION_COLOUR = "#f2ead8";
export const ACCENT = "#ff9a2e";
export const ICE = "#8fb8ff";
const OUTLINE = srgb("#03040a");

const STAR_COLOURS = new Map(STAR_SEQUENCE.map((s) => [s.key, s.colour]));

const vertexShader = /* glsl */ `
  attribute float shape;
  attribute float size;
  attribute vec3 colour;
  attribute vec2 offset;
  uniform float uPixelRatio;
  uniform vec2 uViewport;
  uniform int uHover;
  varying float vShape;
  varying float vPx;
  varying vec3 vColour;
  varying float vLit;

  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    // Stations sit a few pixels off their body.
    gl_Position.xy += offset * 2.0 / uViewport * gl_Position.w;
    bool lit = gl_VertexID == uHover;
    float px = size * (lit ? ${HIGHLIGHT_SCALE.toFixed(2)} : 1.0);
    gl_PointSize = px * uPixelRatio;
    vShape = shape;
    vPx = px;
    vColour = colour;
    vLit = lit ? 1.0 : 0.0;
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uAccent;
  uniform vec3 uOutline;
  varying float vShape;
  varying float vPx;
  varying vec3 vColour;
  varying float vLit;

  float sdBox(vec2 p, vec2 b) {
    vec2 q = abs(p) - b;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
  }

  float sdShape(vec2 p, int s) {
    if (s == ${SHAPE.square}) return sdBox(p, vec2(0.5));
    if (s == ${SHAPE.diamond}) return (abs(p.x) + abs(p.y) - 0.72) * 0.7;
    if (s == ${SHAPE.ring}) return abs(length(p) - 0.55) - 0.15;
    if (s == ${SHAPE.frame}) return abs(sdBox(p, vec2(0.42))) - 0.12;
    return length(p) - 0.62;
  }

  void main() {
    if (vPx <= 0.0) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0;
    float d = sdShape(p, int(vShape + 0.5));
    float px = 2.0 / vPx;
    float outline = 1.2 * px;
    float alpha = 1.0 - smoothstep(outline - 0.5 * px, outline + 0.5 * px, d);
    if (alpha <= 0.0) discard;
    vec3 fill = vLit > 0.5 ? uAccent : vColour;
    gl_FragColor = vec4(mix(fill, uOutline, smoothstep(-0.5 * px, 0.5 * px, d)), alpha);
  }
`;

interface Item {
  key: MapKey;
  /** System frame, light-seconds. */
  pos: V3;
  label: string;
  /** Label priority: lower first. */
  rank: number;
  size: number;
  shown: boolean;
  body?: MapBody;
  station?: MapStation;
  /** Screen offset (CSS px) from the position. */
  offset: [number, number];
}

/** A star's class colour; a planet or moon's colour by type. */
export function bodyColour(b: MapBody): string {
  if (b.kind !== "star") return subtypeColour(b.subtype);
  return STAR_COLOURS.get(starClass(b.subtype ?? "")) ?? OTHER_STAR_COLOUR;
}

/**
 * The map markers' material: point sprites with per-point `shape`, `size`
 * (CSS px), `colour` and `offset` (CSS px) attributes, an outline, and the
 * point at `uHover` drawn larger in the accent colour. Set `uPixelRatio` and
 * `uViewport` (CSS px) every frame.
 */
export function markerMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uPixelRatio: { value: 1 },
      uViewport: { value: new THREE.Vector2(1, 1) },
      uHover: { value: -1 },
      uAccent: { value: srgb(ACCENT) },
      uOutline: { value: OUTLINE },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
}

export class SystemLayer {
  readonly object = new THREE.Group();
  private readonly orbits = new THREE.Group();
  private readonly rings = new THREE.Group();
  private readonly spheres = new THREE.Group();
  private readonly points: THREE.Points;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  private readonly anchorMarker: THREE.Points;
  private readonly line: THREE.Line;
  private readonly sphereGeometry = new THREE.SphereGeometry(1, 24, 16);
  private items: Item[] = [];
  private readonly byKey = new Map<MapKey, number>();
  private originPos: V3 = [0, 0, 0];
  private anchor: MapKey | null = null;
  private hover: MapKey | null = null;
  private readonly labelPool: HTMLDivElement[] = [];
  /** The distance at the middle of the anchor line. */
  private readonly lineLabel: HTMLDivElement;
  private lineText: string | null = null;
  extent = 1;

  constructor(private readonly labelRoot: HTMLElement) {
    this.material = markerMaterial();
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;

    const anchorGeometry = new THREE.BufferGeometry();
    anchorGeometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0], 3));
    anchorGeometry.setAttribute("shape", new THREE.Float32BufferAttribute([SHAPE.ring], 1));
    anchorGeometry.setAttribute("size", new THREE.Float32BufferAttribute([ANCHOR_RING_SIZE], 1));
    const accent = srgb(ACCENT);
    anchorGeometry.setAttribute("colour", new THREE.Float32BufferAttribute([accent.x, accent.y, accent.z], 3));
    anchorGeometry.setAttribute("offset", new THREE.Float32BufferAttribute([0, 0], 2));
    this.anchorMarker = new THREE.Points(anchorGeometry, this.material.clone());
    (this.anchorMarker.material as THREE.ShaderMaterial).uniforms.uHover.value = -1;
    this.anchorMarker.frustumCulled = false;
    this.anchorMarker.renderOrder = 4;

    const lineGeometry = new THREE.BufferGeometry();
    lineGeometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(6), 3));
    this.line = new THREE.Line(
      lineGeometry,
      new THREE.LineBasicMaterial({ color: new THREE.Color(ICE), depthTest: false, depthWrite: false, transparent: true }),
    );
    this.line.frustumCulled = false;
    this.line.renderOrder = 2;
    this.line.visible = false;

    this.rings.renderOrder = 0;
    this.orbits.renderOrder = 1;
    this.object.add(this.rings, this.orbits, this.spheres, this.line, this.points, this.anchorMarker);
    this.object.visible = false;
    this.lineLabel = document.createElement("div");
    this.lineLabel.className = "poi-label system-label line-label";
    this.lineLabel.hidden = true;
    labelRoot.append(this.lineLabel);
  }

  /** Draws `map`, keeping the anchor and hover when they're still in it. */
  set(map: SystemMap, showCarriers: boolean): void {
    const items: Item[] = [];
    for (const b of map.bodies) {
      const moon = b.moon;
      items.push({
        key: `b${b.bodyId}`,
        pos: b.position,
        label: b.shortName,
        rank: b.kind === "star" ? 0 : moon ? 2 : 1,
        size: b.kind === "star" ? STAR_SIZE : moon ? MOON_SIZE : PLANET_SIZE,
        shown: true,
        body: b,
        offset: [0, 0],
      });
    }
    // Stations circle their body on screen, eight to a ring.
    const perBody = new Map<number | null, number>();
    map.stations.forEach((s) => {
      // Settlements are many and small: the list has them, folded per body.
      if (s.kind === "Settlement") return;
      const k = perBody.get(s.body) ?? 0;
      perBody.set(s.body, k + 1);
      const angle = Math.PI / 4 + (k % 8) * (Math.PI / 4);
      const radius = STATION_OFFSET + 7 * Math.floor(k / 8);
      items.push({
        key: stationKey(s),
        pos: s.position,
        label: s.name,
        rank: 3,
        size: STATION_SIZE,
        shown: !s.carrier || showCarriers,
        station: s,
        offset: [Math.cos(angle) * radius, Math.sin(angle) * radius],
      });
    });
    this.items = items;
    this.byKey.clear();
    items.forEach((it, i) => this.byKey.set(it.key, i));
    this.extent = Math.max(1, ...map.bodies.map((b) => Math.hypot(...b.position)));

    const main = map.bodies.find((b) => b.mainStar) ?? map.bodies[0];
    if (!this.anchor || !this.byKey.has(this.anchor)) this.anchor = main ? `b${main.bodyId}` : null;
    if (this.hover && !this.byKey.has(this.hover)) this.hover = null;
    this.rebuild();
    this.object.visible = true;
  }

  setCarriers(show: boolean): void {
    for (const it of this.items) if (it.station?.carrier) it.shown = show;
    if (this.hover && !this.isShown(this.hover)) this.hover = null;
    this.rebuild();
  }

  get anchorKey(): MapKey | null {
    return this.anchor;
  }

  setAnchor(key: MapKey): void {
    if (!this.byKey.has(key)) return;
    this.anchor = key;
    this.placeAnchor();
  }

  /** Highlights `key` and draws the anchor line to it, with `distance` at its middle. */
  setHover(key: MapKey | null, distance: string | null = null): void {
    this.hover = key && this.byKey.has(key) ? key : null;
    this.lineText = this.hover ? distance : null;
    this.placeAnchor();
  }

  /** A scene position back in the system frame. */
  toSystem(local: THREE.Vector3): V3 {
    const o = this.originPos;
    return [local.x + o[0], -local.z + o[1], local.y + o[2]];
  }

  /**
   * Makes `p` (system frame) the local origin. Returns how far everything
   * moved in the scene: add it to the camera and its target to keep the view.
   */
  setOrigin(p: V3): THREE.Vector3 {
    const o = this.originPos;
    const delta = this.axis([o[0] - p[0], o[1] - p[1], o[2] - p[2]]);
    this.originPos = [...p];
    this.rebuild();
    return delta;
  }

  origin(): V3 {
    return [...this.originPos];
  }

  /** Where a body or station is in the scene (origin-shifted). */
  worldOf(key: MapKey): THREE.Vector3 {
    const it = this.item(key);
    return it ? this.local(it.pos) : new THREE.Vector3();
  }

  /** Where a body or station is in the system frame (light-seconds). */
  positionOf(key: MapKey): V3 {
    return this.item(key)?.pos ?? [0, 0, 0];
  }

  bodyOf(key: MapKey): MapBody | undefined {
    return this.item(key)?.body;
  }

  stationOf(key: MapKey): MapStation | undefined {
    return this.item(key)?.station;
  }

  isShown(key: MapKey): boolean {
    return !!this.item(key)?.shown;
  }

  /** The marker under (x, y), CSS pixels from the canvas's top left. */
  pick(camera: THREE.PerspectiveCamera, width: number, height: number, x: number, y: number, radius: number): MapKey | null {
    const project = projector(camera, width, height);
    let best: MapKey | null = null;
    let bestD = Infinity;
    for (const it of this.items) {
      if (!it.shown) continue;
      const l = this.local(it.pos);
      const s = project(l.x, l.y, l.z);
      if (!s) continue;
      const d = Math.hypot(s.sx + it.offset[0] - x, s.sy - it.offset[1] - y);
      // Stations draw over bodies: among hits, the nearest centre wins, stations first on ties.
      if (d <= it.size / 2 + radius && d < bestD + (it.station ? 0.5 : 0)) {
        bestD = d;
        best = it.key;
      }
    }
    return best;
  }

  /** Per frame: sizes, orbit fades, true-size spheres and labels. */
  update(camera: THREE.PerspectiveCamera, width: number, height: number, pixelRatio: number): void {
    if (!this.object.visible) return;
    for (const m of [this.material, this.anchorMarker.material as THREE.ShaderMaterial]) {
      m.uniforms.uPixelRatio.value = pixelRatio;
      m.uniforms.uViewport.value.set(width, height);
    }
    const focal = height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    const toPx = (size: number, at: THREE.Vector3) => (size * focal) / Math.max(at.distanceTo(camera.position), 1e-9);

    for (const orbit of this.orbits.children as THREE.LineLoop[]) {
      const across = toPx(orbit.userData.across as number, orbit.userData.centre as THREE.Vector3);
      const mat = orbit.material as THREE.LineBasicMaterial;
      mat.opacity = 0.45 * THREE.MathUtils.clamp((across - ORBIT_FADE_PX) / ORBIT_FADE_PX, 0, 1);
      orbit.visible = mat.opacity > 0.01;
    }

    // A body bigger on screen than its marker is drawn at true size instead.
    const sizes = this.geometry.getAttribute("size") as THREE.BufferAttribute | undefined;
    for (const sphere of this.spheres.children as THREE.Mesh[]) {
      const i = sphere.userData.item as number;
      const big = toPx(sphere.scale.x, sphere.position) > this.items[i].size / 2;
      sphere.visible = big;
      if (sizes) sizes.setX(i, big || !this.items[i].shown ? 0 : this.items[i].size);
    }
    if (sizes) sizes.needsUpdate = true;

    this.placeLabels(camera, width, height);
  }

  /** Removes everything drawn. */
  clear(): void {
    this.items = [];
    this.byKey.clear();
    this.anchor = this.hover = null;
    this.originPos = [0, 0, 0];
    this.disposeGroups();
    this.geometry.setDrawRange(0, 0);
    for (const el of this.labelPool) el.remove();
    this.labelPool.length = 0;
    this.lineLabel.hidden = true;
    this.lineText = null;
    this.line.visible = false;
    this.object.visible = false;
  }

  private item(key: MapKey): Item | undefined {
    const i = this.byKey.get(key);
    return i === undefined ? undefined : this.items[i];
  }

  /** System frame → scene: the x–y orbital plane becomes three.js's x–z, minus the origin. */
  private local(p: V3): THREE.Vector3 {
    const o = this.originPos;
    return new THREE.Vector3(p[0] - o[0], p[2] - o[2], -(p[1] - o[1]));
  }

  /** A direction (no origin shift) into scene axes. */
  private axis(v: V3): THREE.Vector3 {
    return new THREE.Vector3(v[0], v[2], -v[1]);
  }

  private disposeGroups(): void {
    for (const g of [this.orbits, this.rings, this.spheres]) {
      for (const c of [...g.children] as THREE.Mesh[]) {
        if (c.geometry !== this.sphereGeometry) c.geometry.dispose();
        (c.material as THREE.Material).dispose();
        g.remove(c);
      }
    }
  }

  private rebuild(): void {
    this.disposeGroups();
    const n = this.items.length;
    const pos = new Float32Array(n * 3);
    const shape = new Float32Array(n);
    const size = new Float32Array(n);
    const colour = new Float32Array(n * 3);
    const offset = new Float32Array(n * 2);
    this.items.forEach((it, i) => {
      const l = this.local(it.pos);
      pos.set([l.x, l.y, l.z], i * 3);
      const b = it.body;
      const s = it.station;
      shape[i] = b
        ? b.positionKnown
          ? SHAPE.dot
          : SHAPE.ring
        : s?.link === "unknown"
          ? SHAPE.ring
          : s?.carrier
            ? SHAPE.diamond
            : SHAPE.square;
      size[i] = it.shown ? it.size : 0;
      const c = srgb(b ? bodyColour(b) : STATION_COLOUR);
      colour.set([c.x, c.y, c.z], i * 3);
      offset.set(it.offset, i * 2);
    });
    this.geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.geometry.setAttribute("shape", new THREE.BufferAttribute(shape, 1));
    this.geometry.setAttribute("size", new THREE.BufferAttribute(size, 1));
    this.geometry.setAttribute("colour", new THREE.BufferAttribute(colour, 3));
    this.geometry.setAttribute("offset", new THREE.BufferAttribute(offset, 2));
    this.geometry.setDrawRange(0, n);

    const lineColour = new THREE.Color(ACCENT);
    const bodies = this.items.flatMap((it) => (it.body ? [it.body] : []));
    this.items.forEach((it, i) => {
      const b = it.body;
      if (!b) return;
      if (b.orbit) {
        const { centre, u, v } = b.orbit;
        const c = this.local(centre);
        const au = this.axis(u);
        const av = this.axis(v);
        // The body's own angle on the ellipse, so it's a vertex; the rest
        // are spaced closer near it, where the chords would otherwise show.
        const d = [0, 1, 2].map((k) => b.position[k] - centre[k]);
        const dot = (a: V3, w: number[]) => a[0] * w[0] + a[1] * w[1] + a[2] * w[2];
        const th0 = Math.atan2(dot(v, d) / Math.max(dot(v, v), 1e-30), dot(u, d) / Math.max(dot(u, u), 1e-30));
        const pts: number[] = [];
        for (let k = 0; k < ORBIT_SEGMENTS; k++) {
          const s = (2 * k) / ORBIT_SEGMENTS - 1;
          const th = th0 + Math.PI * Math.sign(s) * s * s;
          const p = c.clone().addScaledVector(au, Math.cos(th)).addScaledVector(av, Math.sin(th));
          pts.push(p.x, p.y, p.z);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
        const loop = new THREE.LineLoop(
          g,
          new THREE.LineBasicMaterial({ color: lineColour, transparent: true, opacity: 0.45, depthTest: false, depthWrite: false }),
        );
        loop.frustumCulled = false;
        loop.renderOrder = 1;
        loop.userData = { centre: c, across: 2 * Math.max(au.length(), av.length()) };
        this.orbits.add(loop);
      }
      const [ax, ay] = b.ringAxes.map((a) => this.axis(a));
      const normal = ax.clone().cross(ay).normalize();
      const basis = new THREE.Matrix4().makeBasis(ax.clone().normalize(), ay.clone().normalize(), normal);
      for (const r of b.rings) {
        if (!(r.outerLs > r.innerLs)) continue;
        const mesh = new THREE.Mesh(
          new THREE.RingGeometry(r.innerLs, r.outerLs, 96, 1),
          new THREE.MeshBasicMaterial({
            color: new THREE.Color(ringColour(r.kind)),
            transparent: true,
            opacity: 0.15,
            side: THREE.DoubleSide,
            depthTest: false,
            depthWrite: false,
          }),
        );
        mesh.position.copy(this.local(b.position));
        mesh.quaternion.setFromRotationMatrix(basis);
        mesh.renderOrder = 0;
        mesh.frustumCulled = false;
        mesh.userData = { body: b.bodyId };
        this.rings.add(mesh);
      }
      if (b.radiusLs && b.radiusLs > 0) {
        // Planets and moons are lit from their star, so they show their
        // phases; stars are flat, and so is a planet with no star to take a
        // direction from: none in the system, or drawn where its star is
        // (an old record with no orbit).
        const star = litBy(bodies, b);
        const toStar = star ? this.local(star.position).sub(this.local(b.position)) : null;
        let material: THREE.Material;
        if (toStar && toStar.lengthSq() > 0) {
          const lit = litMaterial(bodyColour(b), false);
          lit.uniforms.uLight.value.copy(toStar.normalize());
          material = lit;
        } else {
          material = new THREE.MeshBasicMaterial({ color: new THREE.Color(bodyColour(b)), depthTest: false, depthWrite: false });
        }
        const sphere = new THREE.Mesh(this.sphereGeometry, material);
        sphere.position.copy(this.local(b.position));
        sphere.scale.setScalar(b.radiusLs);
        sphere.renderOrder = 2;
        sphere.visible = false;
        sphere.userData = { item: i };
        this.spheres.add(sphere);
      }
    });
    this.placeAnchor();
  }

  /** The anchor's ring, the hover highlight and the line between them. */
  private placeAnchor(): void {
    const hoverIndex = this.hover ? (this.byKey.get(this.hover) ?? -1) : -1;
    this.material.uniforms.uHover.value = hoverIndex;
    const anchor = this.anchor ? this.item(this.anchor) : undefined;
    this.anchorMarker.visible = !!anchor;
    if (anchor) {
      const l = this.local(anchor.pos);
      const g = this.anchorMarker.geometry;
      (g.getAttribute("position") as THREE.BufferAttribute).setXYZ(0, l.x, l.y, l.z).needsUpdate = true;
      (g.getAttribute("offset") as THREE.BufferAttribute).setXY(0, anchor.offset[0], anchor.offset[1]).needsUpdate = true;
    }
    const hovered = this.hover ? this.item(this.hover) : undefined;
    this.line.visible = !!(anchor && hovered && hovered !== anchor);
    if (anchor && hovered) {
      const a = this.local(anchor.pos);
      const h = this.local(hovered.pos);
      const attr = this.line.geometry.getAttribute("position") as THREE.BufferAttribute;
      attr.setXYZ(0, a.x, a.y, a.z);
      attr.setXYZ(1, h.x, h.y, h.z);
      attr.needsUpdate = true;
    }
  }

  /**
   * Names beside the markers, stars first, then planets, moons and
   * stations, skipping any that would overlap one already placed. The
   * anchor and the hovered marker always get theirs. A moon is named once
   * it's far enough from its planet on screen to tell apart.
   */
  private placeLabels(camera: THREE.PerspectiveCamera, width: number, height: number): void {
    const project = projector(camera, width, height);
    const screen = new Map<MapKey, { sx: number; sy: number }>();
    for (const it of this.items) {
      if (!it.shown) continue;
      const l = this.local(it.pos);
      const s = project(l.x, l.y, l.z);
      if (s) screen.set(it.key, { sx: s.sx + it.offset[0], sy: s.sy - it.offset[1] });
    }
    const candidates: { it: Item; sx: number; sy: number; rank: number }[] = [];
    for (const it of this.items) {
      const s = screen.get(it.key);
      if (!s || s.sx < 0 || s.sy < 0 || s.sx > width || s.sy > height) continue;
      const lit = it.key === this.anchor || it.key === this.hover;
      if (!lit && it.body && it.rank === 2 && it.body.listParent !== null) {
        const parent = screen.get(`b${it.body.listParent}`);
        if (parent && Math.hypot(parent.sx - s.sx, parent.sy - s.sy) < MOON_LABEL_PX) continue;
      }
      // Stations are named when their body is the anchor: a busy body's
      // stations would otherwise bury every other name.
      if (!lit && it.station && `b${it.station.body}` !== this.anchor) continue;
      candidates.push({ it, sx: s.sx, sy: s.sy, rank: lit ? -1 : it.rank });
    }
    candidates.sort((a, b) => a.rank - b.rank);
    const placed: [number, number, number, number][] = [];
    // The anchor line's distance, at its middle, goes first.
    const anchor = this.anchor ? this.item(this.anchor) : undefined;
    const hovered = this.hover ? this.item(this.hover) : undefined;
    const mid =
      this.line.visible && this.lineText && anchor && hovered
        ? this.local(anchor.pos).add(this.local(hovered.pos)).multiplyScalar(0.5)
        : null;
    const m = mid ? project(mid.x, mid.y, mid.z) : null;
    this.lineLabel.hidden = !m;
    if (m) {
      const width = this.lineText!.length * LABEL_FONT_PX * 0.56 + 8;
      const x0 = m.sx - width / 2;
      const y0 = m.sy - LABEL_FONT_PX * 1.6;
      if (this.lineLabel.textContent !== this.lineText) this.lineLabel.textContent = this.lineText;
      this.lineLabel.style.transform = `translate(${x0.toFixed(1)}px, ${y0.toFixed(1)}px)`;
      placed.push([x0, y0, x0 + width, y0 + LABEL_FONT_PX * 1.5]);
    }
    let used = 0;
    for (const c of candidates) {
      if (used >= MAX_LABELS) break;
      const x0 = c.sx + c.it.size / 2 + 3;
      let y0 = c.sy - LABEL_FONT_PX * 0.75;
      const width = c.it.label.length * LABEL_FONT_PX * 0.56 + 8;
      let box: [number, number, number, number] = [x0, y0, x0 + width, y0 + LABEL_FONT_PX * 1.5];
      const clashes = () => placed.some((b) => box[0] < b[2] && b[0] < box[2] && box[1] < b[3] && b[1] < box[3]);
      // The anchor's and the hovered marker's names always show: one that
      // would cover another steps down a line instead.
      for (let tries = 0; c.rank < 0 && tries < 4 && clashes(); tries++) {
        y0 += LABEL_FONT_PX * 1.5;
        box = [x0, y0, x0 + width, y0 + LABEL_FONT_PX * 1.5];
      }
      if (c.rank >= 0 && clashes()) continue;
      placed.push(box);
      const el = this.label(used++);
      if (el.textContent !== c.it.label) el.textContent = c.it.label;
      el.style.transform = `translate(${x0.toFixed(1)}px, ${y0.toFixed(1)}px)`;
      el.classList.toggle("lit", c.rank < 0);
      el.hidden = false;
    }
    for (let k = used; k < this.labelPool.length; k++) this.labelPool[k].hidden = true;
  }

  private label(k: number): HTMLDivElement {
    let el = this.labelPool[k];
    if (!el) {
      el = document.createElement("div");
      el.className = "poi-label system-label";
      this.labelRoot.append(el);
      this.labelPool.push(el);
    }
    return el;
  }
}
