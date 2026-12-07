// The route planner's ship: the fuel-exact plotter must get the ship being
// flown now, for the commander picked, not whichever one the app started with.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { PlottedRoute, RouteRequest, ShipSpec, Waypoint } from "../api";
import type { PlotLayer } from "../renderer/route";
import { RouteUi } from "./route";
import { Toasts } from "./toast";

/** The Corsair from galaxy-core's ship.rs tests. */
const CORSAIR: ShipSpec = {
  timestamp: "2026-11-10T05:38:35Z",
  ship: "corsair",
  shipName: "Wanderer",
  shipIdent: "CO-31C",
  baseMass: 738.099976,
  tankSize: 32,
  internalTankSize: 0.41,
  cargoCapacity: 64,
  maxJumpRange: 29.397066,
  fuelPower: 2.45,
  fuelMultiplier: 0.013,
  optimalMass: 1894.099976,
  maxFuelPerJump: 5.2,
  rangeBoost: 7.75,
  superchargeMultiplier: 4,
};

const PYTHON: ShipSpec = {
  timestamp: "2026-12-07T09:12:00Z",
  ship: "python_nx",
  shipName: "Long Haul",
  shipIdent: "PN-02L",
  baseMass: 450.2,
  tankSize: 32,
  internalTankSize: 0.83,
  cargoCapacity: 128,
  maxJumpRange: 40.123,
  fuelPower: 2.45,
  fuelMultiplier: 0.012,
  optimalMass: 1050,
  maxFuelPerJump: 5,
  rangeBoost: 0,
  superchargeMultiplier: 4,
};

function waypoint(name: string, distance: number, distanceLeft: number): Waypoint {
  return {
    name,
    id64: null,
    pos: [0, 0, distance],
    distance,
    distanceLeft,
    jumps: null,
    neutron: false,
    scoopable: true,
    refuel: false,
    restock: null,
    icyRing: false,
    pristine: false,
    fuelUsed: null,
    fuelLeft: null,
    destination: false,
  };
}

const ROUTE: PlottedRoute = {
  mode: "galaxy",
  source: "Sol",
  destination: "Achenar",
  waypoints: [waypoint("Sol", 0, 139.6), waypoint("Achenar", 139.6, 0)],
  totalDistance: 139.6,
  totalJumps: null,
  plottedAt: 1_765_100_000,
};

/** Each commander's newest Loadout, as the journals have it now. */
let ships: Record<string, ShipSpec>;
let fid: string;
/** What was sent to Spansh. */
let plotted: RouteRequest[];
let ui: RouteUi;

beforeEach(() => {
  ships = {};
  fid = "F1";
  plotted = [];
  mockIPC((cmd, payload) => {
    const args = payload as Record<string, unknown>;
    switch (cmd) {
      case "saved_route":
      case "save_route":
        return null;
      case "ship_loadout":
        return ships[args.fid as string] ?? null;
      case "plot_route":
        plotted.push(args.request as RouteRequest);
        return ROUTE;
    }
    throw new Error(`unexpected command ${cmd}`);
  });
  document.body.innerHTML = `<div id="route-panel"></div><div id="toasts"></div>`;
  ui = new RouteUi({
    toasts: new Toasts(document.getElementById("toasts")!),
    // The map's side, which these tests don't look at.
    layer: { setRoute() {}, setProgress() {} } as unknown as PlotLayer,
    fid: () => fid,
    currentSystem: () => null,
    onPick() {},
    onChange() {},
  });
});

afterEach(() => clearMocks());

/** Lets the stand-in backend's answers arrive. */
const settle = () => new Promise((r) => setTimeout(r, 0));

const panel = () => document.getElementById("route-panel")!;

function click(label: string): void {
  const b = [...panel().querySelectorAll("button")].find((b) => b.textContent === label);
  if (!b) throw new Error(`no ${label} button`);
  b.click();
}

function input(placeholder: string): HTMLInputElement {
  return panel().querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)!;
}

function rangeField(): HTMLInputElement {
  const label = [...panel().querySelectorAll("label")].find((l) => l.textContent?.startsWith("Jump range"));
  return label!.querySelector("input")!;
}

async function plotShipRoute(): Promise<void> {
  click("Ship");
  input("From").value = "Sol";
  input("To").value = "Achenar";
  click("Plot route");
  await settle();
}

async function reopen(): Promise<void> {
  ui.setOpen(false);
  ui.setOpen(true);
  await settle();
}

test("a Ship-mode plot sends the ship flown now, not the one at startup", async () => {
  ships = { F1: CORSAIR };
  await ui.load();
  // Swapped ships in game: a new Loadout.
  ships = { F1: PYTHON };
  await plotShipRoute();
  expect(plotted).toHaveLength(1);
  expect(plotted[0]).toMatchObject({ mode: "galaxy", source: "Sol", destination: "Achenar", ship: PYTHON });
});

test("a Ship-mode plot sends the picked commander's ship", async () => {
  ships = { F1: CORSAIR, F2: PYTHON };
  await ui.load();
  fid = "F2";
  await plotShipRoute();
  expect(plotted).toHaveLength(1);
  expect(plotted[0]).toMatchObject({ mode: "galaxy", ship: PYTHON });
});

test("opening the panel shows the ship flown now", async () => {
  ships = { F1: CORSAIR };
  await ui.load();
  click("Ship");
  ui.setOpen(true);
  expect(panel().textContent).toContain("Wanderer (Corsair CO-31C) · 29.4 ly");
  ships = { F1: PYTHON };
  await reopen();
  expect(panel().textContent).toContain("Long Haul (Python Nx PN-02L) · 40.1 ly");
});

test("picking another commander shows their ship", async () => {
  ships = { F1: CORSAIR, F2: PYTHON };
  await ui.load();
  click("Ship");
  ui.setOpen(true);
  fid = "F2";
  await ui.refreshShip();
  expect(panel().textContent).toContain("Long Haul (Python Nx PN-02L) · 40.1 ly");
});

test("the jump range filled in from the journals follows the ship", async () => {
  ships = { F1: CORSAIR };
  await ui.load();
  expect(rangeField().value).toBe("29.40");
  ships = { F1: PYTHON };
  await reopen();
  expect(rangeField().value).toBe("40.12");
});

test("a jump range typed in stays when the ship changes", async () => {
  ships = { F1: CORSAIR };
  await ui.load();
  rangeField().value = "35";
  ships = { F1: PYTHON };
  await reopen();
  expect(rangeField().value).toBe("35");
});
