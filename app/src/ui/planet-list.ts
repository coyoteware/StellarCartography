// The planet map's Bodies tab: the commander when they're on the planet,
// its surface facilities with distance and bearing from the anchor, and the
// stations in orbit round it. Clicking a row measures from it,
// double-clicking turns the globe to it, hovering draws the arc. The rows
// come sorted from the controller (ui/planet-map.ts).

import { PIN_COLOUR } from "../renderer/pins";
import type { PlanetKey } from "../renderer/planet";
import { STATION_COLOUR } from "../renderer/system";
import { h } from "./dom";
import type { FacilityClass } from "./planet-format";

export interface SurfaceRow {
  key: PlanetKey;
  name: string;
  kind: string;
  cls: FacilityClass | "commander";
  /** From the anchor; null without an anchor or a radius. */
  distance: string | null;
  bearing: string | null;
  /** False when no source gives its coordinates: it isn't on the globe. */
  located: boolean;
}

export interface OrbitRow {
  name: string;
  kind: string;
  /** How the system map ties it to this body ("near Mercury, inferred from distance"). */
  place: string;
}

export interface PlanetListModel {
  commander: SurfaceRow | null;
  surface: SurfaceRow[];
  orbit: OrbitRow[];
  anchor: PlanetKey | null;
  note: string | null;
}

export interface PlanetListDeps {
  onAnchor: (key: PlanetKey) => void;
  onFace: (key: PlanetKey) => void;
  onHover: (key: PlanetKey | null) => void;
}

const GLYPH: Record<SurfaceRow["cls"], string> = {
  commander: "g-diamond",
  port: "g-square",
  outpost: "g-square",
  settlement: "g-square g-small",
  construction: "g-frame",
};

function glyph(cls: SurfaceRow["cls"]): HTMLElement {
  const g = h("span", `glyph ${GLYPH[cls]}`);
  g.style.setProperty("--c", cls === "commander" ? PIN_COLOUR.you : STATION_COLOUR);
  return g;
}

/** What decides the rows and their order; the text in them can change in place. */
function shapeOf(model: PlanetListModel): string {
  const row = (r: SurfaceRow) => [r.key, r.name, r.cls, r.located];
  return JSON.stringify([model.note, model.anchor, model.commander && row(model.commander), model.surface.map(row), model.orbit]);
}

function setText(el: Element | null | undefined, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

export class PlanetList {
  private highlighted: PlanetKey | null = null;
  /** The shape of the rows on show; "" when they aren't (a message, nothing yet). */
  private shape = "";
  /** A rebuild is putting focus back: the row's focus and blur aren't the user's. */
  private restoring = false;

  constructor(
    readonly root: HTMLElement,
    private readonly deps: PlanetListDeps,
  ) {
    root.className = "system-list planet-list";
  }

  /** A message instead of the list. */
  message(text: string): void {
    this.shape = "";
    this.root.replaceChildren(h("p", "muted", text));
  }

  /**
   * Shows the model. When only distances, bearings or the commander's state
   * changed (a commander on the move), the rows stay and their text changes,
   * so a click, the focus and the hover aren't lost to every update.
   */
  render(model: PlanetListModel): void {
    const shape = shapeOf(model);
    if (shape === this.shape) return this.refresh(model);
    this.shape = shape;
    const parts: HTMLElement[] = [];
    if (model.note) parts.push(h("p", "map-note small", model.note));
    if (model.commander) parts.push(h("ul", "system-rows", this.surfaceRow(model.commander, model.anchor)));
    parts.push(h("h4", "list-section", `Surface (${model.surface.length})`));
    if (model.surface.length > 0) {
      parts.push(h("ul", "system-rows", ...model.surface.map((r) => this.surfaceRow(r, model.anchor))));
    }
    parts.push(h("h4", "list-section", `In orbit (${model.orbit.length})`));
    if (model.orbit.length > 0) {
      parts.push(h("ul", "system-rows", ...model.orbit.map((r) => this.orbitRow(r))));
    }
    // Keep keyboard focus on the same row across the re-render.
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && this.root.contains(active) ? active.dataset.key : undefined;
    this.restoring = true;
    try {
      this.root.replaceChildren(...parts);
      if (this.highlighted) this.highlight(this.highlighted, false);
      if (focused) this.row(focused as PlanetKey)?.focus();
    } finally {
      this.restoring = false;
    }
  }

  /** The same rows with new text. */
  private refresh(model: PlanetListModel): void {
    for (const row of model.commander ? [model.commander, ...model.surface] : model.surface) {
      const el = this.row(row.key);
      if (!el) continue;
      setText(el.querySelector(".kind"), row.kind);
      el.title = `${row.name} · ${row.kind}`;
      if (row.key === model.anchor || !row.located) continue;
      const [distance, bearing] = el.querySelectorAll(".value");
      setText(distance, row.distance ?? "");
      setText(bearing, row.bearing ?? "");
    }
  }

  /** Marks a row (from the globe's hover) and, when asked, scrolls it into view. */
  highlight(key: PlanetKey | null, scroll: boolean): void {
    this.highlighted = key;
    for (const el of this.root.querySelectorAll<HTMLElement>(".srow.hl")) el.classList.remove("hl");
    const el = key ? this.row(key) : null;
    if (!el) return;
    el.classList.add("hl");
    if (scroll) el.scrollIntoView({ block: "nearest" });
  }

  private row(key: PlanetKey): HTMLElement | null {
    return this.root.querySelector<HTMLElement>(`.srow[data-key="${CSS.escape(key)}"]`);
  }

  private surfaceRow(row: SurfaceRow, anchor: PlanetKey | null): HTMLElement {
    const isAnchor = row.key === anchor;
    const value = isAnchor
      ? [h("span", "value", "anchor")]
      : !row.located
        ? [h("span", "muted small value", "location unknown")]
        : [h("span", "value", row.distance ?? ""), h("span", "value bearing", row.bearing ?? "")];
    const el = h(
      "li",
      `srow${isAnchor ? " anchor" : ""}${row.located ? "" : " unlocated"}`,
      glyph(row.cls),
      h("span", "name", row.name),
      h("span", "muted small kind", row.kind),
      ...value,
    );
    el.dataset.key = row.key;
    el.title = `${row.name} · ${row.kind}`;
    if (!row.located) return el;
    // From the keyboard: focus draws the arc, Enter measures from it, Shift+Enter turns to it.
    el.tabIndex = 0;
    el.addEventListener("focus", () => {
      if (!this.restoring) this.deps.onHover(row.key);
    });
    // A row taken out by a rebuild loses focus on its way out.
    el.addEventListener("blur", () => {
      if (!this.restoring && el.isConnected) this.deps.onHover(null);
    });
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (e.shiftKey) this.deps.onFace(row.key);
      else this.deps.onAnchor(row.key);
    });
    el.addEventListener("click", () => this.deps.onAnchor(row.key));
    el.addEventListener("dblclick", () => this.deps.onFace(row.key));
    el.addEventListener("mouseenter", () => this.deps.onHover(row.key));
    el.addEventListener("mouseleave", () => this.deps.onHover(null));
    return el;
  }

  /** Stations in orbit: listed, not drawn, so the rows are plain. */
  private orbitRow(row: OrbitRow): HTMLElement {
    const g = h("span", "glyph g-square");
    g.style.setProperty("--c", STATION_COLOUR);
    const el = h("li", "srow plain", g, h("span", "name", row.name), h("span", "muted small kind", row.kind), h("span", "muted small where", row.place));
    el.title = `${row.name} · ${row.kind} · ${row.place}`;
    return el;
  }
}
