// The system map's Bodies tab: every body and station with its distance
// from the anchor, in orbit order (a tree) or by distance. Clicking a row
// measures from it, double-clicking flies there, hovering draws the line.

import type { MapBody, MapStation, SystemMap } from "../api";
import { STATION_COLOUR, bodyColour, stationKey, type MapKey } from "../renderer/system";
import { SOURCE_NAMES, ago } from "./details";
import { h } from "./dom";
import { distance, formatDistance, isApprox, kindLabel, positionOf, stationPlace } from "./system-format";

export type ListOrder = "orbit" | "distance";

export interface SystemListDeps {
  onAnchor: (key: MapKey) => void;
  onFly: (key: MapKey) => void;
  onHover: (key: MapKey | null) => void;
  /** A landable planet or moon row's globe button: open its planet map. */
  onPlanet: (bodyId: number) => void;
  /** Whether a body's row gets the globe button. */
  opensAsPlanet: (b: MapBody) => boolean;
}

interface Row {
  /** What the row is (its own key). */
  key: MapKey;
  /** What hovering and clicking act on: a settlement's body, since settlements aren't on the map. */
  target: MapKey;
  depth: number;
  glyph: HTMLElement;
  name: string;
  title: string;
  kind: string;
  /** Light-seconds from the anchor. */
  dist: number;
  approx: boolean;
  /** Distance order: what it orbits or stands on. */
  where: string;
  /** A landable planet or moon's body id: the row gets a globe button. */
  planet?: number;
}

function glyph(shape: "dot" | "square" | "diamond" | "ring", colour: string): HTMLElement {
  const g = h("span", `glyph g-${shape}`);
  g.style.setProperty("--c", colour);
  return g;
}

export class SystemList {
  private order: ListOrder = "orbit";
  private map: SystemMap | null = null;
  private anchor: MapKey | null = null;
  private carriers = false;
  /** Bodies whose settlements are unfolded. */
  private readonly open = new Set<number>();
  private highlighted: MapKey | null = null;

  constructor(
    readonly root: HTMLElement,
    private readonly deps: SystemListDeps,
  ) {
    root.className = "system-list";
  }

  /** A message instead of the list (loading, errors), with an optional retry. */
  message(text: string, retry?: () => void): void {
    this.map = null;
    const parts: (Node | string)[] = [h("p", "muted", text)];
    if (retry) {
      const b = h("button", undefined, "Try again");
      b.type = "button";
      b.addEventListener("click", retry);
      parts.push(b);
    }
    this.root.replaceChildren(...parts);
  }

  render(map: SystemMap, anchor: MapKey | null, carriers: boolean, note?: string): void {
    this.map = map;
    this.anchor = anchor;
    this.carriers = carriers;
    const tools = h(
      "div",
      "list-tools",
      h("span", "muted small", `${map.bodies.length} bodies · ${map.stations.filter((s) => carriers || !s.carrier).length} stations`),
      this.orderButtons(),
    );
    const list = h("ul", "system-rows");
    for (const row of this.order === "orbit" ? this.orbitRows(map) : this.distanceRows(map)) list.append(this.rowElement(row));
    const parts: HTMLElement[] = note ? [h("p", "map-note small", note)] : [];
    // Keep keyboard focus on the same row across the re-render.
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && this.root.contains(active) ? active.dataset.key : undefined;
    this.root.replaceChildren(...parts, tools, list, this.source(map));
    if (this.highlighted) this.highlight(this.highlighted, false);
    if (focused) this.root.querySelector<HTMLElement>(`.srow[data-key="${focused}"]`)?.focus();
  }

  /** Where the bodies came from and how old they are, and what went wrong on the way. */
  private source(map: SystemMap): HTMLElement {
    const lines: HTMLElement[] = [];
    if (map.source) {
      lines.push(h("div", undefined, `Bodies from ${SOURCE_NAMES[map.source]}${map.asOf ? `, data from ${ago(map.asOf)}` : ""}`));
    }
    for (const r of map.remote) {
      if (r.missing) lines.push(h("div", undefined, `${SOURCE_NAMES[r.source]} has no record of this system.`));
      else if (!r.ok) lines.push(h("div", "problem", `${SOURCE_NAMES[r.source]} unavailable: ${r.error ?? "unknown error"}`));
    }
    return h("footer", "map-source muted small", ...lines);
  }

  /** Marks a row (from the map's hover) and, when asked, scrolls it into view. */
  highlight(key: MapKey | null, scroll: boolean): void {
    this.highlighted = key;
    for (const el of this.root.querySelectorAll<HTMLElement>(".srow.hl")) el.classList.remove("hl");
    if (!key) return;
    const el = this.root.querySelector<HTMLElement>(`.srow[data-key="${key}"]`);
    if (!el) return;
    el.classList.add("hl");
    if (scroll) el.scrollIntoView({ block: "nearest" });
  }

  private orderButtons(): HTMLElement {
    const segs = h("div", "segs order");
    for (const [order, label] of [
      ["orbit", "Orbit"],
      ["distance", "Distance"],
    ] as const) {
      const b = h("button", undefined, label);
      b.type = "button";
      b.setAttribute("aria-pressed", String(this.order === order));
      b.addEventListener("click", () => {
        this.order = order;
        if (this.map) this.render(this.map, this.anchor, this.carriers);
      });
      segs.append(b);
    }
    return segs;
  }

  private from(map: SystemMap) {
    return this.anchor ? positionOf(map, this.anchor) : undefined;
  }

  private bodyRow(map: SystemMap, b: MapBody): Row {
    const from = this.from(map);
    const parent = b.listParent !== null ? map.bodies.find((x) => x.bodyId === b.listParent) : undefined;
    return {
      key: `b${b.bodyId}`,
      target: `b${b.bodyId}`,
      depth: b.depth,
      glyph: glyph(b.positionKnown ? "dot" : "ring", bodyColour(b)),
      name: b.shortName,
      title: b.name,
      kind: kindLabel(b),
      dist: from ? distance(from, b.position) : 0,
      approx: isApprox(map, `b${b.bodyId}`) || (!!this.anchor && isApprox(map, this.anchor)),
      where: parent ? parent.shortName : "",
      planet: this.deps.opensAsPlanet(b) ? b.bodyId : undefined,
    };
  }

  private stationRow(map: SystemMap, s: MapStation, depth: number): Row {
    const from = this.from(map);
    const settlement = s.kind === "Settlement";
    const key = stationKey(s);
    return {
      key,
      target: settlement && s.body !== null ? `b${s.body}` : key,
      depth,
      glyph: glyph(s.link === "unknown" ? "ring" : s.carrier ? "diamond" : "square", STATION_COLOUR),
      name: s.name,
      title: `${s.name} · ${stationPlace(map, s)}`,
      kind: kindLabel(s),
      dist: from ? distance(from, s.position) : 0,
      approx: true,
      where: stationPlace(map, s),
    };
  }

  private shownStations(map: SystemMap): MapStation[] {
    return map.stations.filter((s) => this.carriers || !s.carrier);
  }

  /** The tree: bodies in orbit order, each followed by its stations and its folded settlements. */
  private orbitRows(map: SystemMap): (Row | HTMLElement)[] {
    const stations = this.shownStations(map);
    const rows: (Row | HTMLElement)[] = [];
    const byDistance = (a: Row, b: Row) => a.dist - b.dist;
    for (const b of map.bodies) {
      rows.push(this.bodyRow(map, b));
      const own = stations.filter((s) => s.body === b.bodyId);
      rows.push(
        ...own
          .filter((s) => s.kind !== "Settlement")
          .map((s) => this.stationRow(map, s, b.depth + 1))
          .sort(byDistance),
      );
      const settlements = own.filter((s) => s.kind === "Settlement");
      if (settlements.length) {
        const opened = this.open.has(b.bodyId);
        const fold = h("button", "srow fold", `${opened ? "▾" : "▸"} Settlements (${settlements.length})`);
        fold.type = "button";
        fold.style.setProperty("--depth", String(b.depth + 1));
        fold.addEventListener("click", () => {
          if (opened) this.open.delete(b.bodyId);
          else this.open.add(b.bodyId);
          this.render(map, this.anchor, this.carriers);
        });
        rows.push(fold);
        if (opened) rows.push(...settlements.map((s) => this.stationRow(map, s, b.depth + 2)));
      }
    }
    // Stations with no body to go under (nothing to place them by).
    rows.push(...stations.filter((s) => s.body === null).map((s) => this.stationRow(map, s, 0)));
    return rows;
  }

  /** Everything, nearest to the anchor first. */
  private distanceRows(map: SystemMap): Row[] {
    const rows = [
      ...map.bodies.map((b) => this.bodyRow(map, b)),
      ...this.shownStations(map).map((s) => this.stationRow(map, s, 0)),
    ];
    for (const r of rows) r.depth = 0;
    return rows.sort((a, b) => a.dist - b.dist);
  }

  /** Opens the planet map; its clicks and keys don't reach the row. */
  private planetButton(bodyId: number, name: string): HTMLElement {
    const b = h("button", "planet-open");
    b.type = "button";
    b.title = "Planet map";
    b.setAttribute("aria-label", `Planet map of ${name}`);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      this.deps.onPlanet(bodyId);
    });
    for (const type of ["dblclick", "keydown"] as const) b.addEventListener(type, (e) => e.stopPropagation());
    return b;
  }

  private rowElement(row: Row | HTMLElement): HTMLElement {
    if (row instanceof HTMLElement) return h("li", undefined, row);
    const isAnchor = row.key === this.anchor;
    const where = this.order === "distance" && row.where ? h("span", "muted small where", row.where) : null;
    // Stations share their body's position: at the anchor's body they're "at anchor", not "≈ 0 km".
    const text = isAnchor ? "anchor" : row.dist < 1e-9 && row.key.startsWith("s") ? "at anchor" : formatDistance(row.dist, row.approx);
    const value = h("span", "value", text);
    const el = h(
      "li",
      `srow${isAnchor ? " anchor" : ""}`,
      row.glyph,
      h("span", "name", row.name),
      h("span", "muted small kind", row.kind),
      where,
      value,
      row.planet !== undefined ? this.planetButton(row.planet, row.title) : null,
    );
    el.dataset.key = row.key;
    el.title = row.title;
    el.style.setProperty("--depth", String(row.depth));
    // From the keyboard: focus shows the line, Enter measures from it, Shift+Enter flies there.
    el.tabIndex = 0;
    el.addEventListener("focus", () => this.deps.onHover(row.target));
    el.addEventListener("blur", () => this.deps.onHover(null));
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (e.shiftKey) this.deps.onFly(row.target);
      else this.deps.onAnchor(row.target);
    });
    el.addEventListener("click", () => this.deps.onAnchor(row.target));
    el.addEventListener("dblclick", () => this.deps.onFly(row.target));
    el.addEventListener("mouseenter", () => this.deps.onHover(row.target));
    el.addEventListener("mouseleave", () => this.deps.onHover(null));
    return el;
  }
}
