// Friends' last known positions on EDSM, as map markers. Refreshed by the
// poll, at startup and when Settings changes the list; when refreshes
// overlap, the newest one's answer is the one shown.

import { friendPositions, searchSystems, type FriendStatus } from "./api";
import type { FriendMarker } from "./renderer/friends";

export class FriendTracker {
  /** The latest lookup per friend, for the settings panel's status lines. */
  statuses: FriendStatus[] = [];
  private seq = 0;

  /** `onUpdate` gets the markers to show (and the statuses are new). */
  constructor(private readonly onUpdate: (markers: FriendMarker[]) => void) {}

  /** Fetches every friend's last known position and hands on the markers. */
  async refresh(refresh = false): Promise<void> {
    const mine = ++this.seq;
    let statuses: FriendStatus[];
    try {
      statuses = await friendPositions(refresh);
    } catch (e) {
      console.error("friend positions:", e);
      return;
    }
    const markers: FriendMarker[] = [];
    for (const f of statuses) {
      const p = f.position;
      if (!p?.system) continue;
      let pos = p.pos;
      if (!pos) {
        // EDSM knows the system but not its coordinates: try the catalogue.
        const name = p.system.toLowerCase();
        const found = await searchSystems(p.system).catch(() => []);
        pos = found.find((s) => s.name.toLowerCase() === name)?.pos ?? null;
      }
      if (pos) markers.push({ name: p.name, system: p.system, pos, date: p.date, dockedAt: p.dockedAt, ship: p.ship });
    }
    if (mine !== this.seq) return;
    this.statuses = statuses;
    this.onUpdate(markers);
  }
}
