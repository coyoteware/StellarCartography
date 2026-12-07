// The system map mode: switches the view to one system's orrery, keeps the
// map and the Bodies list in step (anchor, hover, distances), refreshes
// positions every minute, and hands the galaxy back exactly as it was.

import * as THREE from "three";
import { systemMap, type SystemInfo, type SystemMap } from "../api";
import type { SystemLayer, MapKey } from "../renderer/system";
import type { SystemSky } from "../renderer/system-sky";
import { BAND_NAMES, coreDirection, coreDistanceLy, skyBand, type SkyBand } from "../sky-bands";
import type { View } from "../renderer/view";
import type { SystemPanel } from "./details";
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
  /** The map was opened or closed: layers panel, help line, galaxy labels. */
  onModeChange: (on: boolean) => void;
}

export class SystemMapUi {
  private system: SystemInfo | null = null;
  private map: SystemMap | null = null;
  /** Bumped by each online load and on leaving: an answer to an older one is stale. */
  private seq = 0;
  /** An online load is in flight: the minute's cache read would only race it. */
  private loading = false;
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
    this.deps.onModeChange(true);
    panel.setMapMode(true, list.root);
    list.message("Loading bodies…");
    this.say("Loading bodies…");
    void this.load(false, true);
    this.timer = window.setInterval(() => void this.update(), UPDATE_MS);
  }

  /** Back to the galaxy. */
  leave(): void {
    if (!this.active) return;
    const { view, layer, panel } = this.deps;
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
    this.deps.onModeChange(false);
  }

  /** Asks the sites again (the pane's ↻). */
  refresh(): void {
    if (this.active) void this.load(true, false);
  }

  setCarriers(on: boolean): void {
    this.deps.layer.setCarriers(on);
    if (this.hovered && !this.deps.layer.isShown(this.hovered)) this.setHover(null);
    this.renderList();
    this.deps.view.wake();
  }

  /** Map hover at (x, y), CSS pixels from the canvas's top left. */
  hover(x: number, y: number): void {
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
    if (this.hovered) this.setHover(null);
  }

  /** The list's hover: the line and highlight, no label (the row has the distance). */
  listHover(key: MapKey | null): void {
    this.setHover(key, false);
  }

  /** Clicking something measures from it. */
  click(x: number, y: number): void {
    const key = this.pick(x, y, 6);
    if (key) this.setAnchor(key);
  }

  dblclick(x: number, y: number): void {
    const key = this.pick(x, y, 6);
    if (key) this.flyTo(key);
  }

  setAnchor(key: MapKey): void {
    this.deps.layer.setAnchor(key);
    if (this.hovered) this.setHover(this.hovered, !this.deps.hoverLabel.hidden);
    this.renderList();
    this.deps.list.highlight(key, false);
    if (this.map && this.hovered) this.deps.hoverLabel.textContent = hoverText(this.map, this.hovered, key);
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

  private async load(refresh: boolean, first: boolean): Promise<void> {
    const system = this.system;
    if (!system) return;
    const mine = ++this.seq;
    this.loading = true;
    let map: SystemMap;
    try {
      map = await systemMap(system.id64, system.name, refresh);
    } catch (e) {
      if (mine !== this.seq) return;
      this.loading = false;
      // A failed refresh leaves the map as it was.
      if (this.map) return;
      const text = `Couldn't load the bodies: ${errorText(e)}`;
      this.deps.list.message(text, () => void this.load(true, true));
      this.say(text);
      return;
    }
    if (mine !== this.seq || this.system !== system) return;
    this.loading = false;
    this.apply(map, first);
  }

  /**
   * The minute's update: orbits don't go stale, so this reads the cache and
   * makes no request. Nothing drawn means nothing cached, so it leaves the
   * error (and its retry) alone; and it yields to an online load.
   */
  private async update(): Promise<void> {
    const system = this.system;
    if (!system || !this.map || this.loading) return;
    const mine = this.seq;
    let map: SystemMap;
    try {
      map = await systemMap(system.id64, system.name, false, true);
    } catch {
      // A failed update leaves the map as it was.
      return;
    }
    if (mine !== this.seq || this.system !== system) return;
    this.apply(map, false);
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
    this.say(map.bodies.length === 1 ? "No other bodies recorded." : null);
    this.renderList();
    if (this.hovered && !layer.isShown(this.hovered)) this.setHover(null);
    view.wake();
  }
}
