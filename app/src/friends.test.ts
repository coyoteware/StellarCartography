// Overlapping friend refreshes (the poll, startup, a Settings change): the
// newest one's answer is what's shown, whichever finishes last.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { FriendStatus, SystemInfo } from "./api";
import { FriendTracker } from "./friends";
import type { FriendMarker } from "./renderer/friends";

function friend(name: string, system: string, pos: [number, number, number] | null): FriendStatus {
  return {
    name,
    position: {
      name,
      known: true,
      system,
      pos,
      date: "2026-12-07 09:00:00",
      dockedAt: null,
      ship: "Mandalay",
      profileUrl: `https://www.edsm.net/en/user/profile/cmdr/${name}`,
    },
    error: null,
  };
}

const ANNA = friend("Anna", "Sol", [0, 0, 0]);
const BOB = friend("Bob", "Achenar", [67.5, -119.47, 24.84]);
/** EDSM knows Carl's system but not where it is: placed from the catalogue. */
const CARL = friend("Carl", "Col 285 Sector AB-C d1", null);
const CARL_SYSTEM: SystemInfo = { rowid: 7, id64: "1", name: "Col 285 Sector AB-C d1", pos: [10, 20, 30] };

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** The backend's answers, in the order they were asked for. */
let positions: ReturnType<typeof deferred<FriendStatus[]>>[];
let searches: ReturnType<typeof deferred<SystemInfo[]>>[];
let shown: FriendMarker[][];
let tracker: FriendTracker;

beforeEach(() => {
  positions = [];
  searches = [];
  shown = [];
  mockIPC((cmd) => {
    const answer = cmd === "friend_positions" ? deferred<FriendStatus[]>() : cmd === "search_systems" ? deferred<SystemInfo[]>() : null;
    if (!answer) throw new Error(`unexpected command ${cmd}`);
    (cmd === "friend_positions" ? positions : searches).push(answer as never);
    return answer.promise;
  });
  tracker = new FriendTracker((markers) => shown.push(markers));
});

afterEach(() => clearMocks());

/** Lets the stand-in backend's answers arrive. */
const settle = () => new Promise((r) => setTimeout(r, 0));

const names = (markers: FriendMarker[] | undefined) => markers?.map((m) => m.name);

test("an older refresh finishing last doesn't bring back a removed friend", async () => {
  const poll = tracker.refresh();
  await settle();
  // Bob is removed in Settings while the poll is out.
  const afterRemoval = tracker.refresh();
  await settle();
  positions[1].resolve([ANNA]);
  await afterRemoval;
  positions[0].resolve([ANNA, BOB]);
  await poll;
  expect(names(shown.at(-1))).toEqual(["Anna"]);
  expect(tracker.statuses.map((s) => s.name)).toEqual(["Anna"]);
});

test("a refresh superseded while placing a friend from the catalogue is dropped", async () => {
  const poll = tracker.refresh();
  await settle();
  positions[0].resolve([ANNA, CARL]);
  await settle();
  // The poll is now looking Carl's system up; Carl is removed meanwhile.
  const afterRemoval = tracker.refresh();
  await settle();
  positions[1].resolve([ANNA]);
  await afterRemoval;
  searches[0].resolve([CARL_SYSTEM]);
  await poll;
  expect(names(shown.at(-1))).toEqual(["Anna"]);
  expect(tracker.statuses.map((s) => s.name)).toEqual(["Anna"]);
});

test("a friend with no coordinates on EDSM is placed from the catalogue", async () => {
  // Guards the fix above: one refresh on its own still finishes.
  const poll = tracker.refresh();
  await settle();
  positions[0].resolve([CARL]);
  await settle();
  searches[0].resolve([CARL_SYSTEM]);
  await poll;
  expect(shown.at(-1)).toEqual([
    { name: "Carl", system: "Col 285 Sector AB-C d1", pos: [10, 20, 30], date: "2026-12-07 09:00:00", dockedAt: null, ship: "Mandalay" },
  ]);
});
