// Updates to the app itself. One check of GitHub's releases at startup stays
// quiet unless it finds a newer version; then a prompt offers it once the
// splash has lifted. Settings → Updates shows the same state and can check
// again. Installing is the backend's (app/src-tauri/src/updates.rs): it
// downloads the installer, checks its SHA-256, starts it and closes the
// app, and the installer starts the new version.

import { type AppUpdate, checkAppUpdate, installAppUpdate, openExternal } from "../api";
import { errorText, type Toasts } from "./toast";

export type AppUpdateState =
  | { kind: "unchecked" }
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "available"; update: AppUpdate }
  | { kind: "failed"; error: string }
  | { kind: "installing"; update: AppUpdate };

export interface AppUpdateDeps {
  toasts: Toasts;
  /** What updating now would stop ("the catalogue build"), or null when nothing runs. */
  busy: () => Promise<string | null>;
}

export class AppUpdates {
  state: AppUpdateState = { kind: "unchecked" };
  /** Called after every change of `state`: main.ts redraws Settings → Updates. */
  onChange: () => void = () => {};

  constructor(private readonly deps: AppUpdateDeps) {}

  /** The startup check: quiet unless it finds an update, then prompts once `ready` resolves. */
  async startup(ready: Promise<void>): Promise<void> {
    await this.check();
    if (this.state.kind === "failed") console.warn(`Couldn't check for a new version: ${this.state.error}`);
    if (this.state.kind !== "available") return;
    await ready;
    // Settings may have started the install meanwhile.
    if (this.state.kind === "available") this.prompt(this.state.update);
  }

  /** Settings' check: the outcome shows there, no toast. */
  async check(): Promise<void> {
    if (this.state.kind === "checking" || this.state.kind === "installing") return;
    this.set({ kind: "checking" });
    try {
      const update = await checkAppUpdate();
      this.set(update ? { kind: "available", update } : { kind: "current" });
    } catch (e) {
      this.set({ kind: "failed", error: errorText(e) });
    }
  }

  /** Installs the update found; asks first when `busy()` names something. Does nothing unless "available". */
  async install(force = false): Promise<void> {
    if (this.state.kind !== "available") return;
    const { update } = this.state;
    if (!force) {
      const what = await this.deps.busy();
      // Another click may have started it while busy() was asked.
      if (this.state.kind !== "available") return;
      if (what) {
        this.deps.toasts.show(`Updating restarts the app, which stops ${what}.`, "info", {
          timeout: 0,
          action: { label: "Update anyway", run: () => void this.install(true) },
        });
        return;
      }
    }
    this.set({ kind: "installing", update });
    const dismiss = this.deps.toasts.show(`Downloading Stellar Cartography ${update.version}…`, "info", { timeout: 0 });
    try {
      // When this succeeds the app closes.
      await installAppUpdate();
    } catch (e) {
      dismiss();
      this.set({ kind: "available", update });
      this.deps.toasts.error(`Couldn't update: ${errorText(e)}`, {
        action: { label: "Try again", run: () => void this.install() },
      });
    }
  }

  private prompt(update: AppUpdate): void {
    this.deps.toasts.show(
      `Stellar Cartography ${update.version} is out (you have ${update.current}). Updating restarts the app.`,
      "info",
      {
        timeout: 0,
        actions: [
          {
            label: "What's new",
            keep: true,
            run: () =>
              void openExternal(update.page).catch((e) =>
                this.deps.toasts.error(`Couldn't open the release page: ${errorText(e)}`),
              ),
          },
          { label: "Update", run: () => void this.install() },
        ],
      },
    );
  }

  private set(state: AppUpdateState): void {
    this.state = state;
    this.onChange();
  }
}

/** Settings → Updates: what to say about the state, and its button. */
export interface UpdateLine {
  text: string;
  /** Show the text as a problem. */
  problem: boolean;
  button: string;
  disabled: boolean;
}

export function updateLine(state: AppUpdateState): UpdateLine {
  const line = (text: string, button = "Check now", disabled = false): UpdateLine => ({
    text,
    problem: false,
    button,
    disabled,
  });
  switch (state.kind) {
    case "unchecked":
      return line("Not checked since the app started.");
    case "checking":
      return line("Checking GitHub…", "Check now", true);
    case "current":
      return line("Up to date.");
    case "available":
      return line(`${state.update.version} is available.`, `Update to ${state.update.version}`);
    case "failed":
      return { ...line(`Couldn't check for a new version: ${state.error}`), problem: true };
    case "installing":
      return line(`Downloading ${state.update.version}…`, `Update to ${state.update.version}`, true);
  }
}
