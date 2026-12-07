// The system map's loading: the first online lookup, the ↻ refresh, and the
// minute's cache-only position update, against a stand-in backend.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MapBody, RemoteStatus, SystemInfo, SystemMap } from "../api";
import type { SystemLayer } from "../renderer/system";
import type { SystemSky } from "../renderer/system-sky";
import type { View } from "../renderer/view";
import type { SystemPanel } from "./details";
import { SystemList } from "./system-list";
import { SystemMapUi } from "./system-map";

const SOL: SystemInfo = { rowid: 1, id64: "10477373803", name: "Sol", pos: [0, 0, 0] };

function body(bodyId: number, name: string): MapBody {
  return {
    bodyId,
    name,
    shortName: name,
    kind: bodyId === 0 ? "star" : "planet",
    subtype: null,
    mainStar: bodyId === 0,
    listParent: bodyId === 0 ? null : 0,
    depth: bodyId === 0 ? 0 : 1,
    position: [bodyId * 500, 0, 0],
    orbit: null,
    radiusLs: 1,
    rings: [],
    ringAxes: [
      [1, 0, 0],
      [0, 0, 1],
    ],
    landable: false,
    positionKnown: true,
    approximate: false,
    moon: false,
  };
}

const SPANSH_OK: RemoteStatus = { source: "spansh", ok: true, missing: false, error: null, fetchedAt: "2026-12-07T10:00:00Z" };

function map(at: string, bodies: MapBody[]): SystemMap {
  return { source: "spansh", asOf: "2026-12-01T00:00:00Z", at, approximate: false, bodies, stations: [], remote: [SPANSH_OK] };
}

/** What the backend answers offline when it has no copy of the system. */
const NOTHING_CACHED: SystemMap = {
  source: null,
  asOf: null,
  at: "2026-12-07T10:01:00Z",
  approximate: false,
  bodies: [],
  stations: [],
  remote: [],
};

/** Both sites unreachable: the backend reports each failure, it doesn't reject. */
const UNREACHABLE: SystemMap = {
  ...NOTHING_CACHED,
  at: "2026-12-07T10:00:00Z",
  remote: [
    { source: "spansh", ok: false, missing: false, error: "couldn't reach Spansh (offline?)", fetchedAt: null },
    { source: "edsm", ok: false, missing: false, error: "couldn't reach EDSM (offline?)", fetchedAt: null },
  ],
};

interface MapArgs {
  refresh: boolean;
  offline: boolean;
}

/** Answers `system_map`; everything else is a test mistake. */
function backend(answer: (args: MapArgs) => SystemMap | Promise<SystemMap>): void {
  mockIPC((cmd, payload) => {
    if (cmd !== "system_map") throw new Error(`unexpected command ${cmd}`);
    return answer(payload as unknown as MapArgs);
  });
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Lets the stand-in backend's answers arrive. */
const settle = () => new Promise((r) => setTimeout(r, 0));

let ui: SystemMapUi;
let list: SystemList;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 10, 10);
  // The renderer's side, which these tests don't look at.
  const view = {
    camera,
    controls: { target: new THREE.Vector3() },
    systemExtent: 0,
    enterSystem() {},
    leaveSystem() {},
    lookAt() {},
    wake() {},
  } as unknown as View;
  const layer = {
    anchorKey: null,
    extent: 1000,
    clear() {},
    set() {},
    setOrigin: () => new THREE.Vector3(),
    setHover() {},
    isShown: () => true,
  } as unknown as SystemLayer;
  const sky = { set() {}, clear() {} } as unknown as SystemSky;
  const panel = { setMapMode() {} } as unknown as SystemPanel;
  list = new SystemList(document.createElement("div"), { onAnchor() {}, onFly() {}, onHover() {} });
  ui = new SystemMapUi({
    view,
    layer,
    sky,
    list,
    panel,
    hoverLabel: document.createElement("div"),
    message: document.createElement("div"),
    carriers: () => false,
    onModeChange() {},
  });
});

afterEach(() => {
  ui.leave();
  clearMocks();
  vi.useRealTimers();
});

const retry = () => list.root.querySelector("button");

test("a failed first load keeps its error and its retry through the minute's update", async () => {
  backend(({ offline }) => (offline ? NOTHING_CACHED : UNREACHABLE));
  ui.enter(SOL);
  await settle();
  const error = "Couldn't load the bodies: couldn't reach Spansh (offline?); couldn't reach EDSM (offline?)";
  expect(list.root.textContent).toContain(error);
  expect(retry()?.textContent).toBe("Try again");

  await vi.advanceTimersByTimeAsync(60_000);
  await settle();
  expect(list.root.textContent).toContain(error);
  expect(retry()?.textContent).toBe("Try again");
});

const CACHED = map("2026-12-07T10:00:00Z", [body(0, "Sol")]);
const FRESH = map("2026-12-07T10:01:05Z", [body(0, "Sol"), body(3, "Earth")]);

test("the minute's update doesn't undo a refresh still in flight", async () => {
  const fresh = deferred<SystemMap>();
  const minute = deferred<SystemMap>();
  backend(({ refresh, offline }) => (refresh ? fresh.promise : offline ? minute.promise : CACHED));
  ui.enter(SOL);
  await settle();
  expect(list.root.textContent).not.toContain("Earth");

  ui.refresh();
  await settle();
  await vi.advanceTimersByTimeAsync(60_000);
  await settle();
  fresh.resolve(FRESH);
  await settle();
  // A cache read begun before the refresh landed answers last.
  minute.resolve(CACHED);
  await settle();
  expect(list.root.textContent).toContain("Earth");
});

test("a refresh pressed during the minute's update wins", async () => {
  const fresh = deferred<SystemMap>();
  const minute = deferred<SystemMap>();
  backend(({ refresh, offline }) => (refresh ? fresh.promise : offline ? minute.promise : CACHED));
  ui.enter(SOL);
  await settle();

  await vi.advanceTimersByTimeAsync(60_000);
  await settle();
  ui.refresh();
  await settle();
  fresh.resolve(FRESH);
  await settle();
  minute.resolve(CACHED);
  await settle();
  expect(list.root.textContent).toContain("Earth");
});

test("the minute's update repositions the bodies from the cache", async () => {
  // Guards the fix above: the update still runs once a map is up.
  const opened = map("2026-12-07T10:00:00Z", [body(0, "Sol")]);
  const minuteLater = map("2026-12-07T10:01:00Z", [body(0, "Sol")]);
  backend(({ offline }) => (offline ? minuteLater : opened));
  ui.enter(SOL);
  await settle();
  const asOf = () => ui.hudLines().find((l) => l.startsWith("as of"));
  expect(asOf()).toBe(`as of   ${new Date(opened.at).toLocaleTimeString()}`);

  await vi.advanceTimersByTimeAsync(60_000);
  await settle();
  expect(asOf()).toBe(`as of   ${new Date(minuteLater.at).toLocaleTimeString()}`);
});
