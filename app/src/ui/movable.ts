// Lets a panel be dragged off its place in the layout by a handle, and put
// back with a double-click on the handle. Where it was dropped is kept in
// localStorage (this machine's, like the window size), measured from the
// nearer side of the window so a panel dropped on the right stays on the
// right when the window is resized. Resizing keeps it inside the window.

/** Where a moved panel sits. */
interface Placement {
  /** The window edge `x` counts from. */
  side: "left" | "right";
  /** Distance from that edge, CSS pixels. */
  x: number;
  /** Distance from the top of the window. */
  top: number;
}

/** Kept clear of the window's edges (--space-3). */
const MARGIN = 12;
/** Room left below for the read-outs along the bottom, as under #right-column. */
const BOTTOM = 34;
/** At least this much of a panel stays in the window when it's moved low down. */
const MIN_HEIGHT = 160;
/** A press has to move this far to be a drag rather than a click. */
const DRAG_START_PX = 4;

/**
 * Makes `panel` movable by dragging `handle`. While moved it has the
 * `floating` class (style it `position: fixed`), and `dragging` during a drag.
 * `key` is where the placement is kept.
 */
export function makeMovable(panel: HTMLElement, handle: HTMLElement, key: string): void {
  let placement = load(key);

  // Zero while the panel is hidden; the stylesheet's width stands in then.
  const width = () => panel.offsetWidth || parseFloat(getComputedStyle(panel).width) || 0;

  /** Puts the panel where `placement` says, kept inside the window, or back in the layout. */
  function apply(): void {
    if (!placement) {
      panel.classList.remove("floating");
      panel.style.left = panel.style.right = panel.style.top = panel.style.maxHeight = "";
      return;
    }
    const x = clamp(placement.x, MARGIN, window.innerWidth - width() - MARGIN);
    const top = clamp(placement.top, MARGIN, window.innerHeight - BOTTOM - MIN_HEIGHT);
    panel.classList.add("floating");
    panel.style.left = placement.side === "left" ? `${x}px` : "";
    panel.style.right = placement.side === "right" ? `${x}px` : "";
    panel.style.top = `${top}px`;
    // Its content scrolls past this, as it does in the column.
    panel.style.maxHeight = `${window.innerHeight - top - BOTTOM}px`;
  }

  handle.addEventListener("pointerdown", (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    const start = panel.getBoundingClientRect();
    const grab = { x: down.clientX - start.left, y: down.clientY - start.top };
    let dragging = false;
    handle.setPointerCapture(down.pointerId);

    const move = (e: PointerEvent) => {
      if (!dragging && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_START_PX) return;
      dragging = true;
      panel.classList.add("dragging");
      placement = { side: "left", x: e.clientX - grab.x, top: e.clientY - grab.y };
      apply();
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      if (!dragging) return;
      panel.classList.remove("dragging");
      // Measured from the nearer side, where it landed.
      const r = panel.getBoundingClientRect();
      placement =
        r.left + r.width / 2 > window.innerWidth / 2
          ? { side: "right", x: window.innerWidth - r.right, top: r.top }
          : { side: "left", x: r.left, top: r.top };
      save(key, placement);
      apply();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  });

  handle.addEventListener("dblclick", () => {
    placement = null;
    save(key, null);
    apply();
  });

  // Re-placed from what was kept, so shrinking the window and growing it
  // again brings the panel back where it was.
  window.addEventListener("resize", () => {
    if (placement) apply();
  });

  apply();
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), Math.max(lo, hi));
}

function load(key: string): Placement | null {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<Placement> | null;
    if (p && (p.side === "left" || p.side === "right") && Number.isFinite(p.x) && Number.isFinite(p.top)) {
      return { side: p.side, x: p.x!, top: p.top! };
    }
  } catch {
    // Nothing kept, or not readable: it starts in the layout.
  }
  return null;
}

function save(key: string, placement: Placement | null): void {
  try {
    if (placement) localStorage.setItem(key, JSON.stringify(placement));
    else localStorage.removeItem(key);
  } catch {
    // Not remembered, then.
  }
}
