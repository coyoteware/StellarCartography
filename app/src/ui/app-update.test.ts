// Updates to the app itself: the prompt after a startup check that finds a
// newer version, and the state Settings → Updates shows.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppUpdate } from "../api";
import { AppUpdates, type AppUpdateState, type UpdateLine, updateLine } from "./app-update";
import { Toasts } from "./toast";

const UPDATE: AppUpdate = {
  version: "0.5.0",
  current: "0.4.0",
  page: "https://github.com/coyoteware/StellarCartography/releases/tag/v0.5.0",
  size: 5545381,
};

/** check_app_update's answer: the update, null when up to date, or an Error whose message the backend sends. */
let latest: AppUpdate | null | Error;
/** What the stand-in backend was asked, in order. */
let calls: { cmd: string; args: Record<string, unknown> }[];
/** Ends the pending install_app_update with the backend's error. */
let failInstall: (error: string) => void;
/** What busy() names. */
let busy: string | null;

const make = () =>
  new AppUpdates({ toasts: new Toasts(document.getElementById("toasts")!), busy: async () => busy });
let updates: AppUpdates;

beforeEach(() => {
  vi.useFakeTimers();
  latest = UPDATE;
  calls = [];
  busy = null;
  mockIPC((cmd, payload) => {
    calls.push({ cmd, args: payload as Record<string, unknown> });
    switch (cmd) {
      case "check_app_update":
        if (latest instanceof Error) throw latest.message;
        return latest;
      case "install_app_update":
        // Success closes the app, so the answer only ever comes as an error.
        return new Promise((_, reject) => (failInstall = reject));
      case "open_external":
        return null;
    }
    throw new Error(`unexpected command ${cmd}`);
  });
  document.body.innerHTML = `<div id="toasts"></div>`;
  updates = make();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearMocks();
});

/** Lets the stand-in backend's answers arrive. */
const settle = () => vi.advanceTimersByTimeAsync(0);

const toasts = () => [...document.querySelectorAll<HTMLElement>(".toast")];
const texts = () => toasts().map((t) => t.querySelector("span")!.textContent);
const buttons = (toast: HTMLElement) => [...toast.querySelectorAll("button")].map((b) => b.textContent);
const sent = (cmd: string) => calls.filter((c) => c.cmd === cmd);

function click(label: string): void {
  const b = [...document.querySelectorAll<HTMLButtonElement>(".toast button")].find((b) => b.textContent === label);
  if (!b) throw new Error(`no ${label} button`);
  b.click();
}

test("startup prompts once the splash lifts, with What's new and Update", async () => {
  let lift!: () => void;
  const done = updates.startup(new Promise<void>((r) => (lift = r)));
  await settle();
  expect(toasts()).toHaveLength(0);
  expect(updates.state.kind).toBe("available");

  lift();
  await done;
  expect(texts()).toEqual(["Stellar Cartography 0.5.0 is out (you have 0.4.0). Updating restarts the app."]);
  expect(buttons(toasts()[0])).toEqual(["What's new", "Update", "×"]);
  // It stays until dismissed.
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(toasts()).toHaveLength(1);
});

test("What's new opens the release page and leaves the prompt up", async () => {
  await updates.startup(Promise.resolve());
  click("What's new");
  await settle();
  expect(sent("open_external").map((c) => c.args)).toEqual([{ url: UPDATE.page }]);
  expect(toasts()).toHaveLength(1);
});

test("startup stays quiet when up to date or when the check fails", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const seen: string[] = [];
  updates.onChange = () => seen.push(updates.state.kind);
  latest = null;
  await updates.startup(Promise.resolve());
  expect(toasts()).toHaveLength(0);
  expect(updates.state).toEqual({ kind: "current" });
  expect(seen).toEqual(["checking", "current"]);

  latest = new Error("GitHub answered 403 Forbidden");
  const failing = make();
  await failing.startup(Promise.resolve());
  expect(toasts()).toHaveLength(0);
  expect(failing.state).toEqual({ kind: "failed", error: "GitHub answered 403 Forbidden" });
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("GitHub answered 403 Forbidden"));
});

test("Update installs; a failure says why and keeps the offer", async () => {
  await updates.startup(Promise.resolve());
  click("Update");
  void updates.install(); // a second click at once
  await settle();
  expect(sent("install_app_update")).toHaveLength(1);
  expect(texts()).toEqual(["Downloading Stellar Cartography 0.5.0…"]);
  expect(updates.state.kind).toBe("installing");
  // The download may take a while: its notice stays.
  await vi.advanceTimersByTimeAsync(600_000);
  expect(texts()).toEqual(["Downloading Stellar Cartography 0.5.0…"]);

  failInstall("the installer doesn't match the SHA-256 GitHub lists for it");
  await settle();
  expect(texts()).toEqual(["Couldn't update: the installer doesn't match the SHA-256 GitHub lists for it"]);
  expect(buttons(toasts()[0])).toEqual(["Try again", "×"]);
  expect(updates.state).toEqual({ kind: "available", update: UPDATE });

  click("Try again");
  await settle();
  expect(sent("install_app_update")).toHaveLength(2);
});

test("Update while a build or download runs asks first", async () => {
  busy = "the catalogue build";
  await updates.startup(Promise.resolve());
  click("Update");
  await settle();
  expect(texts()).toEqual(["Updating restarts the app, which stops the catalogue build."]);
  expect(buttons(toasts()[0])).toEqual(["Update anyway", "×"]);
  expect(sent("install_app_update")).toHaveLength(0);

  click("Update anyway");
  await settle();
  expect(sent("install_app_update")).toHaveLength(1);
});

test("Settings' line follows the state", () => {
  const lines: [AppUpdateState, UpdateLine][] = [
    [{ kind: "unchecked" }, { text: "Not checked since the app started.", problem: false, button: "Check now", disabled: false }],
    [{ kind: "checking" }, { text: "Checking GitHub…", problem: false, button: "Check now", disabled: true }],
    [{ kind: "current" }, { text: "Up to date.", problem: false, button: "Check now", disabled: false }],
    [
      { kind: "available", update: UPDATE },
      { text: "0.5.0 is available.", problem: false, button: "Update to 0.5.0", disabled: false },
    ],
    [
      { kind: "failed", error: "GitHub answered 403 Forbidden" },
      {
        text: "Couldn't check for a new version: GitHub answered 403 Forbidden",
        problem: true,
        button: "Check now",
        disabled: false,
      },
    ],
    [
      { kind: "installing", update: UPDATE },
      { text: "Downloading 0.5.0…", problem: false, button: "Update to 0.5.0", disabled: true },
    ],
  ];
  for (const [state, line] of lines) expect(updateLine(state), state.kind).toEqual(line);
});
