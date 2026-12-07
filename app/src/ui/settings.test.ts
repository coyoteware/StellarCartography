// Settings → Updates: the app's version, what the last check found with the
// one button that checks or updates, and the switch for the check at startup.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, expect, test } from "vitest";
import page from "../../index.html?raw";
import type { AppUpdate, Settings, ViewSettings } from "../api";
import { AppUpdates } from "./app-update";
import { Bookmarks } from "./bookmarks";
import { SettingsPanel } from "./settings";
import { Toasts } from "./toast";

const UPDATE: AppUpdate = {
  version: "0.5.0",
  current: "0.4.0",
  page: "https://github.com/coyoteware/StellarCartography/releases/tag/v0.5.0",
  size: 5545381,
};

const VIEW: ViewSettings = {
  pointBudget: 5_000_000,
  exposure: 1,
  glow: true,
  stars: true,
  route: true,
  plot: true,
  overlay: "none",
  highlights: {},
  poi: true,
  poiHidden: [],
  friends: true,
  sky: true,
  regions: false,
  mappedRegions: true,
  carriers: false,
};

const SETTINGS: Settings = {
  dataDir: "C:\\data",
  dataDirOrigin: "default",
  journalDir: null,
  journalDirCustom: false,
  journalDirFound: false,
  detailsSource: "spansh",
  updateReminders: true,
  appVersion: "0.4.0",
  appUpdateCheck: true,
  friends: [],
  view: VIEW,
  keys: {},
  homeSystem: null,
  squadronSystem: null,
  visitedCaches: [],
};

/** What the stand-in backend was asked, in order. */
let calls: { cmd: string; args: Record<string, unknown> }[];
let panel: SettingsPanel;

beforeEach(() => {
  calls = [];
  mockIPC((cmd, payload) => {
    calls.push({ cmd, args: payload as Record<string, unknown> });
    switch (cmd) {
      case "get_settings":
        return SETTINGS;
      case "dataset_info":
        return { state: "missing", dir: "C:\\data" };
      case "journal_friends":
        return [];
      case "check_app_update":
        return UPDATE;
      case "install_app_update":
        // Success closes the app: no answer comes.
        return new Promise(() => {});
      case "set_app_update_check":
        return null;
    }
    throw new Error(`unexpected command ${cmd}`);
  });
  // The page as the app has it, without its script.
  const body = page.slice(page.indexOf("<body>") + "<body>".length, page.indexOf("</body>"));
  document.body.innerHTML = body.replace(/<script[^>]*>[^<]*<\/script>/g, "");
  const toasts = new Toasts(document.getElementById("toasts")!);
  const appUpdates = new AppUpdates({ toasts, busy: async () => null });
  panel = new SettingsPanel({
    toasts,
    bookmarks: new Bookmarks(toasts),
    view: () => VIEW,
    onView() {},
    onRebuild: async () => {},
    buildRunning: async () => false,
    populatedStatus: () => "Not downloaded yet.",
    populatedRunning: () => false,
    onPopulatedUpdate() {},
    poiStatus: () => "Not downloaded yet.",
    poiRunning: () => false,
    onPoiUpdate() {},
    onReminders() {},
    onKeys() {},
    friends: () => [],
    onFriends() {},
    onVisited() {},
    appUpdates,
  });
  appUpdates.onChange = () => panel.renderAppUpdate();
});

afterEach(() => clearMocks());

/** Lets the stand-in backend's answers arrive. */
const settle = () => new Promise((r) => setTimeout(r, 0));

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const sent = (cmd: string) => calls.filter((c) => c.cmd === cmd);

test("Settings → Updates shows the version and checks, then updates, from one button", async () => {
  await panel.open();
  const button = $<HTMLButtonElement>("set-app-update");
  const status = $("set-app-update-status");
  expect($("set-app-version").textContent).toBe("Stellar Cartography 0.4.0");
  expect(button.textContent).toBe("Check now");
  expect(status.textContent).toBe("Not checked since the app started.");
  expect($<HTMLInputElement>("set-app-update-check").checked).toBe(true);

  button.click();
  expect(status.textContent).toBe("Checking GitHub…");
  expect(button.disabled).toBe(true);
  await settle();
  expect(status.textContent).toBe("0.5.0 is available.");
  expect(button.textContent).toBe("Update to 0.5.0");
  expect(button.disabled).toBe(false);

  button.click();
  await settle();
  expect(sent("install_app_update")).toHaveLength(1);
  expect(status.textContent).toBe("Downloading 0.5.0…");
  expect(button.disabled).toBe(true);
});

test("the startup-check switch is saved", async () => {
  await panel.open();
  const box = $<HTMLInputElement>("set-app-update-check");
  box.checked = false;
  box.dispatchEvent(new Event("change"));
  await settle();
  expect(sent("set_app_update_check").map((c) => c.args)).toEqual([{ on: false }]);
});
