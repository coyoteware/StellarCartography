// The system map mode: switches the view to one system's orrery, keeps the
// map and the Bodies list in step (anchor, hover, distances), refreshes
// positions every minute, and hands the galaxy back exactly as it was.

import * as THREE from "three";
import { systemMap, type CommanderSurface, type MapBody, type SystemInfo, type SystemMap } from "../api";
import { opensAsPlanet } from "../renderer/body-look";
import type { SystemLayer, MapKey } from "../renderer/system";
import type { SystemSky } from "../renderer/system-sky";
import { BAND_NAMES, coreDirection, coreDistanceLy, skyBand, type SkyBand } from "../sky-bands";
import type { View, ViewMode } from "../renderer/view";
import type { SystemPanel } from "./details";
import { commanderOn } from "./planet-format";
import type { PlanetMapUi } from "./planet-map";
import type { SystemList } from "./system-list";
import { distance, formatDistance, hoverText, lineDistance, nameOf } from "./system-format";
import { errorText } from "./toast";

/** How often positions are brought up to date (moons move noticeably in minutes). */
const UPDATE_MS = 60_000;
/**
 * On the way in the camera keeps the galaxy map's heading; its pitch is held
 * to this range so the Milky Way band (on the plane) stays in view: with a
 * 55° field, the horizon leaves the top of the screen above about 27°.
 */
const ENTRY_PITCH = [THREE.MathUtils.degToRad(15), THREE.MathUtils.degToRad(22)] as const;

/**
 * The direction to put the camera on entry, from the galaxy camera's view
 * direction and its screen's up.
 */
function entryDirection(from: THREE.Vector3 | null, up: THREE.Vector3 | null): THREE.Vector3 {
  const flat = from ? Math.hypot(from.x, from.z) : 0;
  // Looking straight down, the heading is which way is up on screen: the
  // camera sits on the far side of that.
  const upFlat = up ? Math.hypot(up.x, up.z) : 0;
  const az =
    from && flat > 1e-9 ? Math.atan2(from.x, from.z) : up && upFlat > 1e-9 ? Math.atan2(-up.x, -up.z) : 0;
  const pitch = THREE.MathUtils.clamp(from && flat > 1e-9 ? Math.atan2(from.y, flat) : ENTRY_PITCH[1], ...ENTRY_PITCH);
  return new THREE.Vector3(Math.sin(az) * Math.cos(pitch), Math.sin(pitch), Math.cos(az) * Math.cos(pitch));
}

export interface SystemMapDeps {
  view: View;
  layer: SystemLayer;
  /** The banded Milky Way behind the orrery. */
  sky: SystemSky;
  list: SystemList;
  panel: SystemPanel;
  hoverLabel: HTMLElement;
  /** A line of text over the map (loading, errors, empty systems). */
  message: HTMLElement;
  carriers: () => boolean;
  /** The planet map, one level down. */
  planet: PlanetMapUi;
  /** The system or planet map was opened or closed: layers panel, help line, galaxy labels. */
  onModeChange: (mode: ViewMode) => void;
}

export class SystemMapUi {
  private system: SystemInfo | null = null;
  private map: SystemMap | null = null;
  /** The commander's position on a body, which can make it open as a globe. */
  private commander: CommanderSurface | null = null;
  private seq = 0;
  private timer = 0;
  private hovered: MapKey | null = null;
  /** The galaxy camera's view direction, and its screen's up, when the map opened. */
  private heading: THREE.Vector3 | null = null;
  private screenUp: THREE.Vector3 | null = null;
  private band: SkyBand | null = null;

  constructor(private readonly deps: SystemMapDeps) {}

  get active(): boolean {
    return this.system !== null;
  }

  /** The planet map is open (over the system map). */
  get planetActive(): boolean {
    return this.deps.planet.active;
  }

  /**
   * The planet or moon a key leads to: a body's own id, or the body a
   * surface station stands on. Null for stars, barycentres, orbital
   * stations and bodies that aren't landable.
   */
  planetFor(key: MapKey | null): number | null {
    if (!key || !this.map) return null;
    const station = key.startsWith("s") ? this.deps.layer.stationOf(key) : undefined;
    const id = key.startsWith("b") ? Number(key.slice(1)) : station?.link === "surface" ? station.body : null;
    if (id === null || id === undefined) return null;
    return this.map.bodies.some((b) => b.bodyId === id && this.opensAsPlanet(b)) ? id : null;
  }

  /** Whether a body of this system's map opens as a globe. */
  opensAsPlanet(b: MapBody): boolean {
    const id64 = this.system?.id64 ?? null;
    return opensAsPlanet(b, this.map?.stations ?? [], commanderOn(this.commander, id64, b.name));
  }

  /** Opens the globe of a planet or moon of this system. */
  openPlanet(bodyId: number): void {
    const { planet, panel } = this.deps;
    if (!this.system || !this.map) return;
    this.setHover(null);
    planet.enter(this.system, this.map, bodyId);
    if (!planet.active) return;
    this.say(null);
    panel.setMapMode(true, planet.listRoot);
    this.deps.onModeChange("planet");
  }

  /** Back from the globe to the system map. */
  closePlanet(): void {
    const { planet, panel, list } = this.deps;
    if (!planet.active) return;
    planet.leave();
    panel.setMapMode(true, list.root);
    this.renderList();
    if (this.map) this.say(this.map.bodies.length === 1 ? "No other bodies recorded." : null);
    this.deps.onModeChange("system");
    this.deps.view.wake();
  }

  /** B: closes the globe, or opens the anchor's. */
  togglePlanet(): void {
    if (this.planetActive) return this.closePlanet();
    const id = this.planetFor(this.deps.layer.anchorKey);
    if (id !== null) this.openPlanet(id);
  }

  /** Esc: one level back, the planet map to the system map to the galaxy. */
  back(): void {
    if (this.planetActive) this.closePlanet();
    else this.leave();
  }

  /** The commander's position on a body, for the planet map. */
  setCommanderSurface(s: CommanderSurface | null): void {
    const where = (c: CommanderSurface | null) => (c ? `${c.id64}|${c.position.body.toLowerCase()}` : "");
    const moved = where(s) !== where(this.commander);
    this.commander = s;
    this.deps.planet.setCommander(s);
    // Being on a body the sources didn't mark landable offers its globe.
    if (moved && this.active) {
      this.renderList();
      this.deps.panel.refreshHeader();
    }
  }

  /** Opens `system`'s map (closing any other). */
  enter(system: SystemInfo): void {
    const { view, layer, panel, list } = this.deps;
    if (this.active) this.leave();
    this.system = system;
    this.map = null;
    this.heading = view.camera.position.clone().sub(view.controls.target).normalize();
    this.screenUp = new THREE.Vector3(0, 1, 0).applyQuaternion(view.camera.quaternion);
    this.band = skyBand(system.pos);
    this.deps.sky.set(this.band, coreDirection(system.pos));
    view.enterSystem();
    layer.clear();
    this.deps.onModeChange("system");
    panel.setMapMode(true, list.root);
    list.message("Loading bodies…");
    this.say("Loading bodies…");
    void this.load(false, true);
    // Orbits don't go stale: the minute's update reads the cache, no request.
    this.timer = window.setInterval(() => void this.load(false, false, true), UPDATE_MS);
  }

  /** Back to the galaxy. */
  leave(): void {
    if (!this.active) return;
    const { view, layer, panel } = this.deps;
    this.deps.planet.leave();
    window.clearInterval(this.timer);
    this.seq++;
    this.system = null;
    this.map = null;
    this.setHover(null);
    layer.clear();
    this.deps.sky.clear();
    this.band = null;
    view.leaveSystem();
    panel.setMapMode(false, null);
    this.say(null);
    this.deps.onModeChange("galaxy");
  }

  /** Asks the sites again (the pane's ↻). */
  refresh(): void {
    if (this.active) void this.load(true, false);
  }

  setCarriers(on: boolean): void {
    this.deps.layer.setCarriers(on);
    if (this.hovered && !this.deps.layer.isShown(this.hovered)) this.setHover(null);
    this.renderList();
    this.deps.planet.setCarriers();
    this.deps.view.wake();
  }

  /** Map hover at (x, y), CSS pixels from the canvas's top left. */
  hover(x: number, y: number): void {
    if (this.planetActive) return this.deps.planet.hover(x, y);
    const key = this.pick(x, y, 5);
    // Only a change of marker redraws and moves the list; the label just follows.
    if (key !== this.hovered) this.setHover(key);
    const label = this.deps.hoverLabel;
    if (key && this.map) {
      label.textContent = hoverText(this.map, key, this.deps.layer.anchorKey);
      label.style.left = `${x}px`;
      label.style.top = `${y}px`;
      label.hidden = false;
    }
    this.deps.view.renderer.domElement.style.cursor = key ? "pointer" : "";
  }

  /** The pointer left the map. */
  clearHover(): void {
    if (this.planetActive) return this.deps.planet.clearHover();
    if (this.hovered) this.setHover(null);
  }

  /** The list's hover: the line and highlight, no label (the row has the distance). */
  listHover(key: MapKey | null): void {
    this.setHover(key, false);
  }

  /** Clicking something measures from it. */
  click(x: number, y: number): void {
    if (this.planetActive) return this.deps.planet.click(x, y);
    const key = this.pick(x, y, 6);
    if (key) this.setAnchor(key);
  }

  dblclick(x: number, y: number): void {
    if (this.planetActive) return this.deps.planet.dblclick(x, y);
    const key = this.pick(x, y, 6);
    if (key) this.flyTo(key);
  }

  setAnchor(key: MapKey): void {
    this.deps.layer.setAnchor(key);
    if (this.hovered) this.setHover(this.hovered, !this.deps.hoverLabel.hidden);
    this.renderList();
    this.deps.list.highlight(key, false);
    if (this.map && this.hovered) this.deps.hoverLabel.textContent = hoverText(this.map, this.hovered, key);
    // The Planet map button follows the anchor.
    this.deps.panel.refreshHeader();
    this.deps.view.wake();
  }

  /** Centres the view on a body or station, close enough to see its neighbourhood. */
  flyTo(key: MapKey): void {
    const { layer, view } = this.deps;
    if (!this.map) return;
    const here = layer.positionOf(key);
    // Re-base on it first, so it's sharp up close; move the camera with it.
    const delta = layer.setOrigin(here);
    view.camera.position.add(delta);
    view.controls.target.add(delta);
    // Close enough to see it, far enough to see its nearest neighbour
    // (a planet's moons, a star's first planet) beside it.
    const body = layer.bodyOf(key) ?? this.map.bodies.find((b) => b.bodyId === layer.stationOf(key)?.body);
    const size = (body?.radiusLs ?? 0) * 40;
    const others = this.map.bodies.map((b) => distance(b.position, here)).filter((d) => d > 1e-6);
    const neighbour = others.length ? Math.min(...others) * 2.5 : 10;
    const range = size ? Math.max(size, Math.min(neighbour, size * 100)) : neighbour;
    view.flyTo(new THREE.Vector3(), Math.max(range, 0.5));
  }

  /** Per frame, from the view's loop. */
  frame(): void {
    if (this.planetActive) return this.deps.planet.frame();
    const { view, layer } = this.deps;
    if (this.deps.sky.step()) view.wake();
    this.deps.sky.setPixel(view.camera, view.renderer.domElement.height);
    // Far from the scene's origin, float precision on the GPU runs out:
    // re-centre on what the camera is looking at, moving the camera with it.
    const target = view.controls.target;
    const range = view.camera.position.distanceTo(target);
    if (this.map && !view.flying && target.length() > Math.max(100 * range, 1)) {
      const delta = layer.setOrigin(layer.toSystem(target));
      view.camera.position.add(delta);
      target.add(delta);
    }
    const canvas = view.renderer.domElement;
    layer.update(view.camera, canvas.clientWidth, canvas.clientHeight, view.pixelRatio);
  }

  /** The bottom-left readout's lines. */
  hudLines(): string[] {
    if (this.planetActive) return this.deps.planet.hudLines();
    const { view, layer } = this.deps;
    const anchor = layer.anchorKey;
    const lines = [
      `system  ${this.system?.name ?? ""}`,
      `range   ${formatDistance(view.camera.position.distanceTo(view.controls.target))}`,
    ];
    if (this.map && anchor) lines.push(`anchor  ${nameOf(this.map, anchor)}`);
    if (this.map) lines.push(`as of   ${new Date(this.map.at).toLocaleTimeString()}${this.map.approximate ? " (approximate)" : ""}`);
    if (this.system) {
      const ly = coreDistanceLy(this.system.pos);
      lines.push(`core    ${ly < 1000 ? `${Math.round(ly).toLocaleString()} ly` : `${(ly / 1000).toFixed(1)} kly`}`);
    }
    if (this.band) lines.push(`sky     ${BAND_NAMES[this.band.distance]}`);
    return lines;
  }

  private pick(x: number, y: number, radius: number): MapKey | null {
    const { view, layer } = this.deps;
    if (!this.map) return null;
    const canvas = view.renderer.domElement;
    return layer.pick(view.camera, canvas.clientWidth, canvas.clientHeight, x, y, radius);
  }

  private setHover(key: MapKey | null, fromMap = true): void {
    this.hovered = key;
    const anchor = this.deps.layer.anchorKey;
    this.deps.layer.setHover(key, key && this.map ? lineDistance(this.map, key, anchor) : null);
    this.deps.list.highlight(key, fromMap && !!key);
    if (!key || !fromMap) this.deps.hoverLabel.hidden = true;
    this.deps.view.wake();
  }

  private say(text: string | null): void {
    this.deps.message.textContent = text ?? "";
    this.deps.message.hidden = !text;
  }

  private renderList(note?: string): void {
    if (this.map && this.map.bodies.length) {
      this.deps.list.render(this.map, this.deps.layer.anchorKey, this.deps.carriers(), note ?? this.note());
    }
  }

  private note(): string | undefined {
    return this.map?.approximate ? "Positions approximate: EDSM has no orbital positions." : undefined;
  }

  private async load(refresh: boolean, first: boolean, offline = false): Promise<void> {
    const system = this.system;
    if (!system) return;
    const mine = ++this.seq;
    let map: SystemMap;
    try {
      map = await systemMap(system.id64, system.name, refresh, offline);
    } catch (e) {
      if (mine !== this.seq) return;
      // A failed minute's update leaves the map as it was.
      if (this.map) return;
      const text = `Couldn't load the bodies: ${errorText(e)}`;
      this.deps.list.message(text, () => void this.load(true, true));
      this.say(text);
      return;
    }
    if (mine !== this.seq || this.system !== system) return;
    this.apply(map, first);
  }

  private apply(map: SystemMap, first: boolean): void {
    const { view, layer, list } = this.deps;
    if (map.bodies.length === 0) {
      // Keep what's drawn when an update comes back empty-handed.
      if (this.map) return;
      const failed = map.remote.filter((r) => !r.ok && !r.missing);
      const text =
        map.remote.length === 0
          ? "Online lookups are off (Settings → System details), so there's nothing to draw."
          : failed.length === map.remote.length
            ? `Couldn't load the bodies: ${failed.map((r) => r.error ?? "unknown error").join("; ")}`
            : "No bodies recorded for this system.";
      list.message(text, failed.length ? () => void this.load(true, true) : undefined);
      this.say(text);
      return;
    }
    const wasEmpty = !this.map;
    this.map = map;
    layer.set(map, this.deps.carriers());
    view.systemExtent = layer.extent;
    if (first || wasEmpty) {
      const main = map.bodies.find((b) => b.mainStar) ?? map.bodies[0];
      layer.setOrigin(main.position);
      const range = Math.max(layer.extent * 2.2, 10);
      view.lookAt(new THREE.Vector3(), range, entryDirection(this.heading, this.screenUp));
    }
    this.renderList();
    if (this.hovered && !layer.isShown(this.hovered)) this.setHover(null);
    // The globe redraws from the new answer, or goes if its body has.
    const { planet } = this.deps;
    if (planet.active && !planet.update(map)) this.closePlanet();
    if (!planet.active) this.say(map.bodies.length === 1 ? "No other bodies recorded." : null);
    // The anchor may have come or gone: the Planet map button follows.
    this.deps.panel.refreshHeader();
    view.wake();
  }
}
