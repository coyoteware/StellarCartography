// The planet map mode: one planet or moon of the system map as a globe,
// with its surface facilities, the commander when they're on it, and the
// stations in orbit round it in the list. Opened and closed by the system
// map (ui/system-map.ts), which keeps loading underneath; each new answer
// comes here through `update`.

import * as THREE from "three";
import type { CommanderSurface, MapBody, MapStation, SystemInfo, SystemMap } from "../api";
import { opensAsPlanet, ringColour } from "../renderer/body-look";
import type { PlanetKey, PlanetLayer, PlanetPoint } from "../renderer/planet";
import { bodyColour, stationKey } from "../renderer/system";
import type { View } from "../renderer/view";
import type { OrbitRow, PlanetList, SurfaceRow } from "./planet-list";
import {
  type LatLon,
  bearingDeg,
  clearOfRingPlane,
  commanderOn,
  facilityClass,
  formatBearing,
  formatLatLon,
  formatSurfaceDistance,
  hoverText,
  radiusKm,
  ringBands,
  stateText,
  surfaceDistanceKm,
  surfaceVector,
} from "./planet-format";
import { kindLabel, stationPlace } from "./system-format";

/** Live commander updates redraw no more often than this. */
const COMMANDER_MS = 1000;
/** Where the camera starts, in planet radii from the centre. */
const ENTRY_DISTANCE = 3;

export interface PlanetMapDeps {
  view: View;
  layer: PlanetLayer;
  list: PlanetList;
  hoverLabel: HTMLElement;
  carriers: () => boolean;
}

export class PlanetMapUi {
  private system: SystemInfo | null = null;
  private map: SystemMap | null = null;
  private body: MapBody | null = null;
  private commander: CommanderSurface | null = null;
  /** What distances are measured from: the chosen point, else the commander, else nothing. */
  private anchor: PlanetKey | null = null;
  /** The point the user chose to measure from (null: none chosen since the map opened). */
  private chosen: PlanetKey | null = null;
  private hovered: PlanetKey | null = null;
  /** What's drawn now, by key. */
  private points = new Map<PlanetKey, PlanetPoint>();
  private lastCommanderDraw = 0;
  private commanderTimer = 0;

  constructor(private readonly deps: PlanetMapDeps) {}

  get active(): boolean {
    return this.body !== null;
  }

  get bodyId(): number | null {
    return this.body?.bodyId ?? null;
  }

  get listRoot(): HTMLElement {
    return this.deps.list.root;
  }

  /** Opens the globe of `bodyId`, a landable planet or moon of `map`. Does nothing for anything else. */
  enter(system: SystemInfo, map: SystemMap, bodyId: number): void {
    const body = map.bodies.find(
      (b) => b.bodyId === bodyId && opensAsPlanet(b, map.stations, commanderOn(this.commander, system.id64, b.name)),
    );
    if (!body) return;
    if (this.active) this.leave();
    const { view } = this.deps;
    this.system = system;
    this.map = map;
    this.body = body;
    this.hovered = null;
    this.chosen = null;
    view.enterPlanet();
    this.draw();
    view.lookAt(new THREE.Vector3(), ENTRY_DISTANCE, this.entryDirection());
  }

  /** Back to the system map's camera; the layer and list are emptied. */
  leave(): void {
    if (!this.active) return;
    window.clearTimeout(this.commanderTimer);
    this.commanderTimer = 0;
    this.setHover(null);
    this.deps.layer.clear();
    this.deps.view.leavePlanet();
    this.system = this.map = this.body = null;
    this.anchor = this.chosen = null;
    this.points.clear();
  }

  /** A new answer for the system map. False when this body isn't in it any more. */
  update(map: SystemMap): boolean {
    if (!this.body) return false;
    const id64 = this.system?.id64 ?? null;
    const body = map.bodies.find(
      (b) => b.bodyId === this.body!.bodyId && opensAsPlanet(b, map.stations, commanderOn(this.commander, id64, b.name)),
    );
    if (!body) return false;
    this.map = map;
    this.body = body;
    this.draw();
    return true;
  }

  /** The commander's latest position (kept while closed too, for the next opening). */
  setCommander(s: CommanderSurface | null): void {
    this.commander = s;
    if (!this.active || this.commanderTimer) return;
    const wait = this.lastCommanderDraw + COMMANDER_MS - performance.now();
    if (wait <= 0) return this.commanderDraw();
    this.commanderTimer = window.setTimeout(() => this.commanderDraw(), wait);
  }

  /** The Fleet carriers checkbox changed: it governs the In orbit list. */
  setCarriers(): void {
    if (this.active) this.draw();
  }

  /** Globe hover at (x, y), CSS pixels from the canvas's top left. */
  hover(x: number, y: number): void {
    const key = this.pick(x, y, 5);
    if (key !== this.hovered) this.setHover(key);
    const label = this.deps.hoverLabel;
    const text = key ? this.hoverLabel(key) : null;
    if (text) {
      label.textContent = text;
      label.style.left = `${x}px`;
      label.style.top = `${y}px`;
      label.hidden = false;
    }
    this.deps.view.renderer.domElement.style.cursor = key ? "pointer" : "";
  }

  clearHover(): void {
    if (this.hovered) this.setHover(null);
  }

  /** The list's hover: the arc and highlight, no label (the row has the distance). */
  listHover(key: PlanetKey | null): void {
    this.setHover(key, false);
  }

  click(x: number, y: number): void {
    const key = this.pick(x, y, 6);
    if (key) this.setAnchor(key);
  }

  dblclick(x: number, y: number): void {
    const key = this.pick(x, y, 6);
    if (key) this.face(key);
  }

  /** Measures from `key`. */
  setAnchor(key: PlanetKey): void {
    if (!this.points.has(key)) return;
    this.anchor = this.chosen = key;
    this.deps.layer.setAnchor(key);
    this.renderList();
    this.deps.list.highlight(key, false);
    if (this.hovered) this.setHover(this.hovered, !this.deps.hoverLabel.hidden);
    this.deps.view.wake();
  }

  /** Turns the globe so `key` faces the camera. */
  face(key: PlanetKey): void {
    const dir = this.deps.layer.directionOf(key);
    if (dir) this.deps.view.turnTo(dir);
  }

  /** Per frame, from the view's loop. */
  frame(): void {
    const { view, layer } = this.deps;
    const canvas = view.renderer.domElement;
    layer.update(view.camera, canvas.clientWidth, canvas.clientHeight, view.pixelRatio);
  }

  /** The bottom-left readout's lines. */
  hudLines(): string[] {
    const { view } = this.deps;
    const body = this.body;
    if (!body) return [];
    const radius = this.radius();
    const above = view.camera.position.distanceTo(view.controls.target) - 1;
    const lines = [
      `body    ${body.name} (${this.system?.name ?? ""})`,
      `radius  ${radius === null ? "unknown" : formatSurfaceDistance(radius)}`,
      `height  ${radius === null ? `${above.toFixed(2)} radii` : formatSurfaceDistance(above * radius)}`,
    ];
    const anchor = this.anchor ? this.points.get(this.anchor) : undefined;
    if (anchor) lines.push(`anchor  ${anchor.name}`);
    const here = this.here();
    if (here) {
      const p = here.position;
      lines.push(`cmdr    ${formatLatLon({ lat: p.latitude, lon: p.longitude })} · ${this.commanderState(here)}`);
    }
    return lines;
  }

  /** The pane's title and tagline: "Mercury", "Sol · 2,440 km radius". */
  title(): { name: string; tagline: string } | null {
    if (!this.body || !this.system) return null;
    const radius = this.radius();
    return {
      name: this.body.name,
      tagline: `${this.system.name} · ${radius === null ? "radius unknown" : `${formatSurfaceDistance(radius)} radius`}`,
    };
  }

  /** The commander's position when it's on this body. */
  private here(): CommanderSurface | null {
    const s = this.commander;
    return this.body && this.system && commanderOn(s, this.system.id64, this.body.name) ? s : null;
  }

  private radius(): number | null {
    return this.body ? radiusKm(this.body, this.here()) : null;
  }

  private commanderState(s: CommanderSurface): string {
    if (s.live) return stateText(s);
    const at = new Date(s.position.timestamp);
    const time = Number.isNaN(at.getTime()) ? "" : ` ${at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    return `${stateText(s)} · last seen${time}`;
  }

  /**
   * Facing the commander, else the facilities' average direction, else 0°,
   * 0°; on a ringed body, from at least 25° above or below the rings.
   */
  private entryDirection(): THREE.Vector3 {
    const cmdr = this.points.get("cmdr");
    const sum = new THREE.Vector3();
    if (cmdr) sum.set(...surfaceVector(cmdr.at));
    else for (const p of this.points.values()) sum.add(new THREE.Vector3(...surfaceVector(p.at)));
    if (sum.lengthSq() <= 1e-6) sum.set(0, 0, 1);
    const ringed = this.body !== null && ringBands(this.body.rings, this.radius()).length > 0;
    return safeDirection(ringed ? new THREE.Vector3(...clearOfRingPlane(sum.toArray())) : sum);
  }

  private commanderDraw(): void {
    this.commanderTimer = 0;
    this.lastCommanderDraw = performance.now();
    if (!this.active) return;
    this.draw();
    // A hovered point's label measures from a commander who has moved.
    if (this.hovered && !this.deps.hoverLabel.hidden) {
      const text = this.hoverLabel(this.hovered);
      if (text) this.deps.hoverLabel.textContent = text;
    }
  }

  private facilities(): MapStation[] {
    const id = this.body?.bodyId;
    return (this.map?.stations ?? []).filter((s) => s.body === id && s.link === "surface");
  }

  /** Puts the globe and the list in step with the map, the commander and the anchor. */
  private draw(): void {
    const { layer } = this.deps;
    const body = this.body;
    if (!body) return;
    const points: PlanetPoint[] = [];
    const here = this.here();
    if (here) {
      const p = here.position;
      points.push({
        key: "cmdr",
        name: "You",
        at: { lat: p.latitude, lon: p.longitude },
        cls: "commander",
        heading: here.live ? p.heading : null,
      });
    }
    for (const s of this.facilities()) {
      if (s.latitude === null || s.longitude === null) continue;
      points.push({ key: stationKey(s), name: s.name, at: { lat: s.latitude, lon: s.longitude }, cls: facilityClass(s.kind), heading: null });
    }
    this.points = new Map(points.map((p) => [p.key, p]));
    // The commander takes over as the anchor when the chosen point goes, or
    // arrives on a map opened before them; the hover goes with its point.
    this.anchor = this.chosen && this.points.has(this.chosen) ? this.chosen : this.points.has("cmdr") ? "cmdr" : null;
    if (this.hovered && !this.points.has(this.hovered)) this.setHover(null);
    layer.set(points, bodyColour(body));
    // Rings at their true size need a radius: the body's, else the game's while you're on it.
    const bands = ringBands(body.rings, this.radius());
    layer.setRings(bands.map((b) => ({ inner: b.inner, outer: b.outer, colour: ringColour(b.kind) })));
    this.deps.view.setPlanetRings(
      bands.length ? { inner: Math.min(...bands.map((b) => b.inner)), outer: Math.max(...bands.map((b) => b.outer)) } : null,
    );
    layer.setAnchor(this.anchor);
    if (this.hovered) layer.setHover(this.hovered, this.arcText(this.hovered));
    this.renderList();
    this.deps.view.wake();
  }

  private renderList(): void {
    const map = this.map;
    if (!map || !this.body) return;
    const radius = this.radius();
    const anchorAt = this.anchor ? this.points.get(this.anchor)?.at : undefined;
    /** Distance and bearing from the anchor, with the raw km to sort by. */
    const measure = (at: LatLon | null) => {
      if (!at || !anchorAt || radius === null) return { km: Infinity, distance: null, bearing: null };
      const km = surfaceDistanceKm(anchorAt, at, radius);
      // At the anchor's own spot a bearing means nothing.
      const bearing = formatSurfaceDistance(km) === "0 m" ? null : formatBearing(bearingDeg(anchorAt, at));
      return { km, distance: formatSurfaceDistance(km), bearing };
    };

    const here = this.here();
    let commander: SurfaceRow | null = null;
    if (here) {
      const at = this.points.get("cmdr")!.at;
      const { distance, bearing } = measure(at);
      commander = { key: "cmdr", name: "You", kind: this.commanderState(here), cls: "commander", distance, bearing, located: true };
    }

    const surface = this.facilities().map((s) => {
      const at = s.latitude !== null && s.longitude !== null ? { lat: s.latitude, lon: s.longitude } : null;
      const m = measure(at);
      const row: SurfaceRow = {
        key: stationKey(s),
        name: s.name,
        kind: kindLabel(s),
        cls: facilityClass(s.kind),
        distance: m.distance,
        bearing: m.bearing,
        located: at !== null,
      };
      return { row, km: m.km };
    });
    // Nearest the anchor first (by name without one); those not on the globe last.
    surface.sort(
      (a, b) =>
        Number(!a.row.located) - Number(!b.row.located) ||
        (anchorAt && radius !== null ? a.km - b.km : 0) ||
        a.row.name.localeCompare(b.row.name),
    );

    const orbit: OrbitRow[] = map.stations
      .filter((s) => s.body === this.body!.bodyId && (s.link === "edsm" || s.link === "inferred") && (!s.carrier || this.deps.carriers()))
      .map((s) => ({ name: s.name, kind: kindLabel(s), place: stationPlace(map, s) }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const located = surface.some((s) => s.row.located);
    const note =
      surface.length === 0 && !here
        ? "No surface facilities recorded."
        : radius === null
          ? "radius unknown: no distances"
          : !this.anchor && located
            ? "Click a facility to measure from it."
            : null;
    this.deps.list.render({ commander, surface: surface.map((s) => s.row), orbit, anchor: this.anchor, note });
  }

  private pick(x: number, y: number, radius: number): PlanetKey | null {
    const { view, layer } = this.deps;
    if (!this.active) return null;
    const canvas = view.renderer.domElement;
    return layer.pick(view.camera, canvas.clientWidth, canvas.clientHeight, x, y, radius);
  }

  private setHover(key: PlanetKey | null, fromMap = true): void {
    this.hovered = key;
    this.deps.layer.setHover(key, key ? this.arcText(key) : null);
    this.deps.list.highlight(key, fromMap && !!key);
    if (!key || !fromMap) this.deps.hoverLabel.hidden = true;
    this.deps.view.wake();
  }

  /** The arc's text: "2,011 km at 121°". */
  private arcText(key: PlanetKey): string | null {
    const a = this.anchor ? this.points.get(this.anchor) : undefined;
    const p = this.points.get(key);
    const radius = this.radius();
    if (!a || !p || a === p || radius === null) return null;
    return `${formatSurfaceDistance(surfaceDistanceKm(a.at, p.at, radius))} at ${formatBearing(bearingDeg(a.at, p.at))}`;
  }

  /** The hover label: "Walz Depot · Planetary outpost (M) · 2,011 km at 121° from Ehrlich City · -50.5409, -41.7654". */
  private hoverLabel(key: PlanetKey): string | null {
    const p = this.points.get(key);
    if (!p) return null;
    const here = this.here();
    const station = this.facilities().find((s) => stationKey(s) === key);
    const kind = p.cls === "commander" && here ? this.commanderState(here) : station ? kindLabel(station) : "";
    const a = this.anchor ? this.points.get(this.anchor) : undefined;
    const anchor = a ? { name: a.name, at: a.at, you: a.key === "cmdr" } : null;
    return hoverText({ name: p.name, kind, at: p.at }, anchor, a === p, this.radius());
  }
}

/** A unit direction not quite over a pole, where the orbit controls lose their bearings. */
function safeDirection(v: THREE.Vector3): THREE.Vector3 {
  const s = new THREE.Spherical().setFromVector3(v);
  s.phi = THREE.MathUtils.clamp(s.phi, 0.01, Math.PI - 0.01);
  s.radius = 1;
  return new THREE.Vector3().setFromSpherical(s);
}
