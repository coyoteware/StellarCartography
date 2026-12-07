# App updates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** At startup the installed app asks GitHub for the latest published release and, when it is newer, offers to download, verify and install it in place.

**Architecture:** A backend module, `app/src-tauri/src/updates.rs`, does everything that touches the network or the disk: it reads GitHub's `releases/latest`, picks the release's NSIS installer, downloads it while hashing it, keeps it only if it matches GitHub's SHA-256, starts it with `/P /R /UPDATE` and quits the app. The web view gets two commands: check (returns the update, if any) and install (no arguments: it installs only what the backend's own check found). A frontend module, `app/src/ui/app-update.ts`, holds the check's state, shows the prompt toast, and feeds Settings → Updates.

**Tech Stack:** Rust (Tauri 2, reqwest 0.12, semver 1, sha2 0.10), TypeScript (Vite, vitest + happy-dom, `@tauri-apps/api/mocks`).

**Spec:** `docs/superpowers/specs/2026-12-07-app-updates-design.md`

## Global Constraints

- GitHub API URL: `https://api.github.com/repos/coyoteware/StellarCartography/releases/latest`, with headers `Accept: application/vnd.github+json` and `X-GitHub-Api-Version: 2022-11-28`, user agent `ingest::USER_AGENT`.
- Installers are downloaded only from URLs starting `https://github.com/coyoteware/StellarCartography/releases/download/`. "What's new" may open URLs starting `https://github.com/coyoteware/StellarCartography/releases/`.
- The installer is the release's one asset whose name ends `_x64-setup.exe`. Its digest must be `sha256:` followed by 64 hex digits.
- The installer runs with exactly `/P /R /UPDATE`.
- Setting `appUpdateCheck` (Rust `app_update_check`), default `true`. Environment variable `STELLAR_UPDATE_AS`.
- Debug builds (`cfg!(debug_assertions)`) don't check unless `STELLAR_UPDATE_AS` is set.
- One automatic check per startup, never an install without a click, and drafts or pre-releases are never offered. `releases/latest` takes care of the last point.
- No new crates in `Cargo.lock`: the only new direct dependencies are `semver = "1"` (locked at 1.0.28) and `sha2 = "0.10"` (locked at 0.10.9). No new npm packages. No change to CI or the release steps.
- Copy is fixed where this plan quotes it. The project writes British English ("colour").
- Rust tests that use the network run against the local stand-in server, with a client built with `.no_proxy()`. The one test that talks to GitHub is `#[ignore]`d.
- On Linux, `tests::data_paths_cannot_escape_the_data_dir` in `lib.rs` already fails before this work: its `/C:/Windows/win.ini` case follows Windows path rules, and CI runs on Windows, where it passes. Leave it alone. "All pass" below means all but that one.
- This container builds the Tauri crate on Linux (the WebKitGTK dev packages are installed). The first `cargo test -p stellar-cartography` takes about 7 minutes.

## Review Focus

- **GitHub unreachable, offline or rate-limited at startup** (403 "API rate limit exceeded"): no toast; Settings says why. Pinned by Task 2 `githubs_refusals_are_reported` and Task 4 "startup stays quiet when up to date or when the check fails".
- **A download cut short or altered** (fewer bytes than GitHub lists, or bytes that don't hash to its digest): nothing runs, no file is left behind, and the offer stays for another try. Pinned by Task 2 `a_download_that_doesnt_match_leaves_nothing` and Task 4 "Update installs; a failure says why and keeps the offer".
- **Update clicked twice** (the toast and Settings' button, or a double click): one download and one installer. Pinned by Task 2 `install_needs_a_check_and_runs_the_verified_installer_once` and Task 4's double call.
- **A newer release that can't be installed safely** (no installer, two installers, no SHA-256, an installer hosted elsewhere, a name with a path in it, a tag that isn't a version): not offered, and Settings says why. Pinned by Task 1 `a_newer_release_that_cant_be_checked_is_not_offered`.
- **Update while a catalogue build or a download runs**: the app asks first and names what it would stop. Pinned by Task 4 "Update while a build or download runs asks first".

---

### Task 1: Which release to offer

The pure decisions: parsing tags and digests, choosing the installer, and the version the check compares with.

**Files:**
- Create: `app/src-tauri/src/updates.rs`
- Modify: `app/src-tauri/src/lib.rs` (add `mod updates;` after `mod settings;`)
- Modify: `app/src-tauri/Cargo.toml` (add `semver = "1"`), `Cargo.lock` (dependency list only)

**Interfaces:**
- Produces (all in `updates.rs`; later tasks rely on these exact names):
  ```rust
  pub const LATEST_URL: &str = "https://api.github.com/repos/coyoteware/StellarCartography/releases/latest";
  pub const DOWNLOAD_PREFIX: &str = "https://github.com/coyoteware/StellarCartography/releases/download/";
  pub const RELEASES_PREFIX: &str = "https://github.com/coyoteware/StellarCartography/releases/";
  pub const INSTALLER_ARGS: [&str; 3] = ["/P", "/R", "/UPDATE"];
  pub const UPDATE_AS_VAR: &str = "STELLAR_UPDATE_AS";

  #[derive(Debug, Clone, Deserialize)]
  pub struct Release { pub tag_name: String, pub html_url: String, #[serde(default)] pub assets: Vec<Asset> }
  #[derive(Debug, Clone, Deserialize)]
  pub struct Asset { pub name: String, pub browser_download_url: String, pub size: u64, #[serde(default)] pub digest: Option<String> }

  /// A newer release the app can install.
  #[derive(Debug, Clone, PartialEq, Eq)]
  pub struct Update { pub version: semver::Version, pub page: String, pub installer: Installer }
  #[derive(Debug, Clone, PartialEq, Eq)]
  pub struct Installer { pub name: String, pub url: String, pub size: u64, /** lowercase hex */ pub sha256: String }

  pub fn parse_tag(tag: &str) -> Option<semver::Version>
  pub fn parse_digest(digest: &str) -> Option<String>
  pub fn choose(release: &Release, current: &semver::Version) -> Result<Option<Update>, String>
  pub fn check_as(own: &semver::Version, update_as: Option<&str>, debug: bool) -> Result<semver::Version, String>
  ```
- Rules:
  - `parse_tag` drops one leading `v`, then needs full semver.
  - `parse_digest` gives the hex lowercased, or `None` for anything but `sha256:` plus 64 hex digits.
  - `choose` returns `Ok(None)` when the tag isn't newer than `current`, without looking at assets. Otherwise it returns `Err` with the reason when the release can't be installed, and `Update { page: html_url, .. }` when it can.
  - `check_as`: a non-empty `update_as` wins (a leading `v` is allowed). With an empty or absent variable, a debug build gets `Err` and a release build gets `own`.

- [ ] **Step 1: Write the failing tests** in `updates.rs` under `#[cfg(test)] mod tests`, with a fixture `V040` that is GitHub's real answer for v0.4.0, trimmed:

```rust
const V040: &str = r#"{"tag_name":"v0.4.0","name":"Stellar Cartography 0.4.0","draft":false,"prerelease":false,
  "html_url":"https://github.com/coyoteware/StellarCartography/releases/tag/v0.4.0",
  "assets":[{"name":"StellarCartography_0.4.0_x64-setup.exe","size":5545381,
    "digest":"sha256:538efe6685f3041c0a8fcdcdeea91fbb9029a92f95cf624dd32a99c5c1e77afa",
    "browser_download_url":"https://github.com/coyoteware/StellarCartography/releases/download/v0.4.0/StellarCartography_0.4.0_x64-setup.exe"}]}"#;

#[test] fn tags_are_versions_with_or_without_a_v()
// parse_tag("v0.5.0") == Some(Version::new(0, 5, 0)); parse_tag("0.5.0") the same;
// parse_tag("v1.2.3-rc.1") == Some(Version::parse("1.2.3-rc.1").unwrap());
// parse_tag("v0.5"), parse_tag("latest"), parse_tag("") are None.

#[test] fn digests_must_be_sha256_in_hex()
// parse_digest("sha256:538EFE6685F3041C0A8FCDCDEEA91FBB9029A92F95CF624DD32A99C5C1E77AFA")
//   == Some("538efe6685f3041c0a8fcdcdeea91fbb9029a92f95cf624dd32a99c5c1e77afa".into());
// None for: "sha512:<64 hex>", "sha256:538e", "sha256:" + "g".repeat(64), the bare 64 hex digits.

#[test] fn a_newer_release_is_offered_with_its_installer()
// choose(&V040 parsed, &Version::new(0, 3, 0)) == Ok(Some(Update { version: Version::new(0, 4, 0),
//   page: "https://github.com/coyoteware/StellarCartography/releases/tag/v0.4.0",
//   installer: Installer { name: "StellarCartography_0.4.0_x64-setup.exe",
//     url: "https://github.com/coyoteware/StellarCartography/releases/download/v0.4.0/StellarCartography_0.4.0_x64-setup.exe",
//     size: 5545381, sha256: "538efe6685f3041c0a8fcdcdeea91fbb9029a92f95cf624dd32a99c5c1e77afa" } }))

#[test] fn the_running_version_or_an_older_one_is_not_offered()
// current 0.4.0 and current 0.5.0 both give Ok(None), also with `assets` emptied.

#[test] fn a_newer_release_that_cant_be_checked_is_not_offered()
// Starting from V040 with current 0.3.0, each change gives Err containing:
//   assets emptied → "no Windows installer"; the asset twice → "more than one Windows installer";
//   digest None → "no SHA-256"; digest "sha1:abc" → "no SHA-256";
//   browser_download_url "https://example.com/StellarCartography_0.4.0_x64-setup.exe" → "isn't on this project's GitHub releases";
//   name "..\\StellarCartography_0.4.0_x64-setup.exe" → "unusable name";
//   tag_name "nightly" → "isn't a version".

#[test] fn dev_builds_check_only_when_told_to_pretend()
// own = 0.4.0: check_as(&own, None, false) == Ok(0.4.0);
// check_as(&own, None, true) is Err containing "development build";
// check_as(&own, Some("0.3.0"), true) == Ok(0.3.0) and Some("v0.3.0") the same;
// Some("") behaves as None (Err in a debug build, Ok(own) in a release build);
// Some("soon") is Err containing "isn't a version".

#[test] fn the_installer_runs_passive_restarts_the_app_and_keeps_shortcuts()
// assert_eq!(INSTALLER_ARGS, ["/P", "/R", "/UPDATE"]);
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cargo test -p stellar-cartography updates`
Expected: compile errors, `cannot find function parse_tag` and similar.

- [ ] **Step 3: Implement the constants, types and four functions** in `updates.rs`, with a module doc comment stating what the module does. Error wording (tests match the quoted parts):
  - `The latest release's tag, "{tag}", isn't a version.`
  - `{version} is out, but its release has no Windows installer.`
  - `{version} is out, but its release has more than one Windows installer.`
  - `{version}'s installer has an unusable name: {name}` (the name contains `/` or `\`)
  - `{version}'s installer isn't on this project's GitHub releases.`
  - `{version} is out, but GitHub gives no SHA-256 for its installer, so it can't be checked.`
  - `This is a development build, which doesn't check for updates. Set STELLAR_UPDATE_AS to a version to try it.`
  - `STELLAR_UPDATE_AS is "{value}", which isn't a version.`

  Add `semver = "1"` to `[dependencies]` in `app/src-tauri/Cargo.toml`.

- [ ] **Step 4: Run the tests to see them pass**

Run: `cargo test -p stellar-cartography updates`
Expected: 7 passed. Dead-code warnings are expected until Task 3 wires the module in. Then run `git diff --stat Cargo.lock`: the only change is `semver` added to stellar-cartography's dependency list (1 line).

- [ ] **Step 5: Commit**

```bash
git add app/src-tauri/src/updates.rs app/src-tauri/src/lib.rs app/src-tauri/Cargo.toml Cargo.lock
git commit -m "App updates: choose a newer GitHub release with a checkable installer"
```

### Task 2: Fetch, download and verify, and the Updater

**Files:**
- Modify: `app/src-tauri/src/updates.rs`
- Create: `app/src-tauri/src/test_http.rs`, the stand-in server moved out of `details.rs` so both modules share it
- Modify: `app/src-tauri/src/details.rs` (its tests use `crate::test_http::serve`), `app/src-tauri/src/lib.rs` (`#[cfg(test)] mod test_http;`)
- Modify: `app/src-tauri/Cargo.toml` (add `sha2 = "0.10"`), `Cargo.lock`

**Interfaces:**
- Consumes: Task 1's types, `choose`, `check_as`, `INSTALLER_ARGS`.
- Produces:
  ```rust
  // test_http.rs (#[cfg(test)]): the same server as details.rs's `serve`, bodies as bytes.
  pub fn serve(routes: Vec<(&'static str, u16, Vec<u8>)>) -> String

  // updates.rs
  /// What the web view is told about an update.
  #[derive(Debug, Clone, Serialize, PartialEq)] #[serde(rename_all = "camelCase")]
  pub struct AppUpdate { pub version: String, /** the version it replaces */ pub current: String, pub page: String, pub size: u64 }

  pub async fn fetch_latest(client: &reqwest::Client, url: &str) -> anyhow::Result<Release>
  pub async fn download(client: &reqwest::Client, installer: &Installer, dir: &Path) -> anyhow::Result<PathBuf>
  pub fn launch(installer: &Path) -> std::io::Result<()>

  pub struct Updater {
      client: reqwest::Client,
      /// `check_as`'s answer: the version to compare with, or why this build doesn't check.
      current: Result<semver::Version, String>,
      api_url: String,
      dir: PathBuf,
      found: Mutex<Option<Update>>,
      installing: AtomicBool,
  }
  impl Updater {
      pub fn new(own: &semver::Version, update_as: Option<&str>, debug: bool, dir: PathBuf) -> Self
      pub async fn check(&self) -> Result<Option<AppUpdate>, String>
      pub async fn install(&self, launch: impl FnOnce(&Path) -> std::io::Result<()>) -> Result<(), String>
  }
  ```
- Behaviour:
  - `fetch_latest` sends the two GitHub headers (Global Constraints) with a 20 s timeout. A non-2xx answer is an error reading `GitHub answered {status}`.
  - `download` uses a 10-minute timeout and streams with `response.chunk()`. It writes `<name>.partial` in `dir` and hashes it with `sha2::Sha256` as it goes. It stops early once the bytes pass `size`. Only after the size and the hash match does it rename the file to `<name>` and return that path. On any error, the partial file is removed before returning.
  - Error wording: `GitHub answered {status} for the installer`, `the installer came to {n} bytes, not the {size} GitHub lists`, and `the installer doesn't match the SHA-256 GitHub lists for it`.
  - `launch` is `Command::new(installer).args(INSTALLER_ARGS).spawn()`.
  - `Updater::new` builds a client with `ingest::USER_AGENT` and a 10 s connect timeout, sets `api_url = LATEST_URL`, and removes `dir` (best effort, errors ignored).
  - `check` returns the `current` error without making a request. It sets `found` (`None` when up to date or on error) and maps `Update` to `AppUpdate` with `current` set to the compared version.
  - `install` fails with `There's no update to install: check for one first.` when `found` is `None`, and with `The update is already being installed.` while `installing` is set. Download errors are formatted `{e:#}`; a launch failure is `Couldn't start the installer: {e}`. Every failure resets `installing`.

- [ ] **Step 1: Move the stand-in server.** Move `serve` from `details.rs`'s tests to `test_http.rs`, taking `Vec<u8>` bodies and answering `Content-Type: application/octet-stream`. In `details.rs`, remove the function and add `use crate::test_http::serve;` to its tests module. The existing `.into()` call sites already compile, because `&str: Into<Vec<u8>>`.

Run: `cargo test -p stellar-cartography details`
Expected: the same tests pass as before the move.

- [ ] **Step 2: Write the failing tests** in `updates.rs`. Their client is `reqwest::Client::builder().no_proxy().build()`, and Updaters are built as struct literals around that client.

```rust
#[test] fn the_latest_release_is_read_from_githubs_answer()
// serve([("/latest", 200, V040)]) → fetch_latest(&client, &format!("{base}/latest")) → tag_name "v0.4.0", 1 asset.

#[test] fn githubs_refusals_are_reported()
// ("/latest", 403, r#"{"message":"API rate limit exceeded"}"#) → Err; format!("{e:#}") contains "403".

#[test] fn a_matching_download_is_kept_under_its_own_name()
// body = b"pretend installer"; Installer { name: "SC_0.5.0_x64-setup.exe", url: base + "/dl", size: body.len(),
//   sha256: format!("{:x}", Sha256::digest(body)) } → Ok(path); path == dir.join(name);
//   fs::read(path) == body; dir holds exactly 1 entry.

#[test] fn a_download_that_doesnt_match_leaves_nothing()
// Same server; each case gives Err and leaves `dir` empty:
//   sha256 of other bytes → message contains "SHA-256"; size body.len() + 1 → contains "bytes";
//   url base + "/missing" (404) → contains "404".

#[test] fn check_remembers_what_it_found()
// serve V040 at "/latest"; Updater { current: Ok(0.3.0), api_url: base + "/latest", .. }:
//   check() == Ok(Some(AppUpdate { version: "0.4.0", current: "0.3.0",
//     page: "https://github.com/coyoteware/StellarCartography/releases/tag/v0.4.0", size: 5545381 })),
//   and `found` is Some. With current Ok(0.4.0): Ok(None), and `found` is None.
//   With current Err("dev".into()) and api_url pointing at a closed port: Err("dev").

#[test] fn install_needs_a_check_and_runs_the_verified_installer_once()
// `found` None → Err containing "check for one first", launcher not called.
// `found` = an Update whose installer is the matching "/dl" one → install(|p| { calls.push(p.to_owned()); Ok(()) })
//   is Ok, and calls == [dir.join(name)].
// `installing` set by hand → Err containing "already being installed".
// A launcher returning Err(io::Error::other("no")) → Err containing "Couldn't start the installer";
//   a second install after that is Ok (the flag was reset).

#[test] fn new_clears_earlier_downloads()
// dir with a stale file → Updater::new(&Version::new(0, 4, 0), None, false, dir.clone()) → !dir.join(file).exists().

#[test] #[ignore = "talks to GitHub"] fn the_real_latest_release_downloads_and_matches()
// Updater::new(&Version::new(0, 0, 1), None, false, tempdir) → check() is Ok(Some(_));
//   install(|p| { assert!(p.is_file()); Ok(()) }) is Ok.
```

- [ ] **Step 3: Run the tests to see them fail**

Run: `cargo test -p stellar-cartography updates`
Expected: compile errors, `cannot find function fetch_latest` and similar.

- [ ] **Step 4: Implement** `AppUpdate`, `fetch_latest`, `download`, `launch` and `Updater` as specified under Interfaces. Add `sha2 = "0.10"` to `[dependencies]`. Don't hold the `found` lock across an `.await`: clone the `Update`, then drop the guard.

- [ ] **Step 5: Run the tests to see them pass**

Run: `cargo test -p stellar-cartography updates`, then `cargo test -p stellar-cartography -- --ignored the_real_latest_release`
Expected: 14 passed (7 + 7) and 1 ignored, then 1 passed. The ignored test needs the network. If it fails on TLS through this container's proxy, read `/root/.ccr/README.md` and report the result; don't skip it silently. `git diff --stat Cargo.lock` shows only `sha2` added to stellar-cartography's list.

- [ ] **Step 6: Commit**

```bash
git add app/src-tauri/src/updates.rs app/src-tauri/src/test_http.rs app/src-tauri/src/details.rs app/src-tauri/src/lib.rs app/src-tauri/Cargo.toml Cargo.lock
git commit -m "App updates: fetch the latest release, download and verify its installer"
```

### Task 3: Backend wiring: setting, commands, link allowlist

**Files:**
- Modify: `app/src-tauri/src/settings.rs` (field and tests)
- Modify: `app/src-tauri/src/lib.rs` (state, commands, `SettingsView`, `open_external`, setup, handler list)
- Modify: `app/src/api.ts` (types and wrappers)

**Interfaces:**
- Consumes: `updates::{Updater, AppUpdate, launch, UPDATE_AS_VAR, RELEASES_PREFIX}`.
- Produces:
  - Rust: `Settings::app_update_check: bool`, documented "Ask GitHub for a newer version of the app at startup", default `true`, JSON `appUpdateCheck`.
  - `AppState::updates: updates::Updater`.
  - `SettingsView` gains `app_version: String` (from `app.package_info().version`; `get_settings` takes `app: AppHandle`) and `app_update_check: bool`.
  - Commands:
    ```rust
    #[tauri::command] fn set_app_update_check(state: State<AppState>, on: bool) -> CmdResult<()>       // like set_update_reminders
    #[tauri::command] async fn check_app_update(state: State<'_, AppState>) -> CmdResult<Option<updates::AppUpdate>>
    #[tauri::command] async fn install_app_update(app: AppHandle, state: State<'_, AppState>) -> CmdResult<()>
    // install: state.updates.install(updates::launch).await?; then app.exit(0)
    fn external_allowed(url: &str) -> bool   // open_external's check, now with RELEASES_PREFIX in EXTERNAL_SITES
    ```
    `open_external`'s refusal becomes: `not opening {url}: only Spansh, Inara, EDSM, EDAstro and this project's GitHub releases are allowed`.
  - Setup: `updates: updates::Updater::new(&app.package_info().version, std::env::var(updates::UPDATE_AS_VAR).ok().as_deref(), cfg!(debug_assertions), std::env::temp_dir().join("StellarCartography-update"))`.
  - TypeScript (`api.ts`):
    ```ts
    // Settings gains:
    /** The app's own version. */
    appVersion: string;
    /** Ask GitHub for a newer version of the app at startup. */
    appUpdateCheck: boolean;

    /** A newer version of the app that can be installed (app/src-tauri/src/updates.rs). */
    export interface AppUpdate { version: string; /** the version it replaces */ current: string; /** its release page */ page: string; /** installer bytes */ size: number }
    export const checkAppUpdate = () => invoke<AppUpdate | null>("check_app_update");
    export const installAppUpdate = () => invoke<void>("install_app_update");
    export const setAppUpdateCheck = (on: boolean) => invoke<void>("set_app_update_check", { on });
    ```

- [ ] **Step 1: Write the failing tests**
  - `settings.rs`, in `round_trips_and_tolerates_missing_or_partial_files`: `assert!(partial.app_update_check, "files from before app updates");` and `{"appUpdateCheck":false}` loads with `!app_update_check`.
  - `lib.rs` tests:

```rust
#[test] fn external_links_stay_on_the_allowed_sites()
// allowed: "https://github.com/coyoteware/StellarCartography/releases/tag/v0.5.0", "https://spansh.co.uk/system/10477373803"
// refused: "https://github.com/coyoteware/StellarCartography/issues/1", "https://github.com/someone/else/releases/",
//          "https://evil.example/?https://spansh.co.uk/"
```

- [ ] **Step 2: Run them to see them fail**

Run: `cargo test -p stellar-cartography -- settings external_links`
Expected: compile errors for `app_update_check` and `external_allowed`.

- [ ] **Step 3: Implement** the field, the state, the three commands (registered in `generate_handler!`), `external_allowed`, the setup line and the `SettingsView` fields. Add the `api.ts` changes.

- [ ] **Step 4: Run the checks**

Run: `cargo test -p stellar-cartography` → all pass, with no dead-code warnings from `updates.rs`.
Run: `cargo clippy --workspace --all-targets --locked -- -D warnings` → no warnings.
Run: `pnpm --dir app build` → typecheck and build succeed.

- [ ] **Step 5: Commit**

```bash
git add app/src-tauri/src/settings.rs app/src-tauri/src/lib.rs app/src/api.ts
git commit -m "App updates: check and install commands, the startup-check setting"
```

### Task 4: Frontend: the update state, the prompt, toast buttons

**Files:**
- Modify: `app/src/ui/toast.ts`
- Create: `app/src/ui/app-update.ts`
- Test: `app/src/ui/app-update.test.ts`

**Interfaces:**
- Consumes: `checkAppUpdate`, `installAppUpdate`, `openExternal`, `AppUpdate` from `api.ts`; `Toasts` and `errorText`.
- Produces:
  ```ts
  // toast.ts
  export interface ToastAction { label: string; run: () => void; /** Leave the toast up after a click (it closes by default). */ keep?: boolean }
  export interface ToastOptions { timeout?: number; action?: ToastAction; /** Several buttons in order; `action` is shorthand for one. */ actions?: ToastAction[] }

  // app-update.ts
  export type AppUpdateState =
    | { kind: "unchecked" } | { kind: "checking" } | { kind: "current" }
    | { kind: "available"; update: AppUpdate } | { kind: "failed"; error: string }
    | { kind: "installing"; update: AppUpdate };
  export interface AppUpdateDeps {
    toasts: Toasts;
    /** What updating now would stop ("the catalogue build"), or null when nothing runs. */
    busy: () => Promise<string | null>;
  }
  export class AppUpdates {
    state: AppUpdateState;            // starts "unchecked"
    onChange: () => void;             // set by main.ts: redraw Settings → Updates
    constructor(deps: AppUpdateDeps);
    /** The startup check: quiet unless it finds an update, then prompts once `ready` resolves. */
    startup(ready: Promise<void>): Promise<void>;
    /** Settings' check: the outcome shows there, no toast. */
    check(): Promise<void>;
    /** Installs the update found; asks first when `busy()` names something. Does nothing unless "available". */
    install(force?: boolean): Promise<void>;
  }
  export interface UpdateLine { text: string; problem: boolean; button: string; disabled: boolean }
  export function updateLine(state: AppUpdateState): UpdateLine;
  ```
- Copy, exact:
  - Prompt (info, stays until dismissed): `Stellar Cartography ${version} is out (you have ${current}). Updating restarts the app.` with buttons `What's new` (`keep: true`, runs `openExternal(page)`) and `Update`.
  - Busy (info, stays): `Updating restarts the app, which stops ${what}.` with button `Update anyway` (runs `install(true)`).
  - Downloading (info, stays until it fails): `Downloading Stellar Cartography ${version}…`
  - Failure (error): `Couldn't update: ${errorText(e)}` with button `Try again` (runs `install()`). The state goes back to `available`.
  - `updateLine`, as text and button for each state; only `failed` sets `problem`, only `checking` and `installing` set `disabled`:
    - unchecked: `Not checked since the app started.`, `Check now`
    - checking: `Checking GitHub…`, `Check now`
    - current: `Up to date.`, `Check now`
    - available: `${version} is available.`, `Update to ${version}`
    - failed: `Couldn't check for a new version: ${error}`, `Check now`
    - installing: `Downloading ${version}…`, `Update to ${version}`
  - A failed startup check goes to `console.warn` and nowhere else.
  - `install` checks the state again after awaiting `busy()`, so two quick calls make one `install_app_update`.

- [ ] **Step 1: Write the failing tests** in `app-update.test.ts`. Use `mockIPC` as in `route.test.ts`, with `<div id="toasts"></div>` as the body. The stand-in update is `{ version: "0.5.0", current: "0.4.0", page: "https://github.com/coyoteware/StellarCartography/releases/tag/v0.5.0", size: 5545381 }`.

```ts
test("startup prompts once the splash lifts, with What's new and Update")
// check_app_update → the update; startup(ready) with ready unresolved: after settle, no .toast; state.kind "available".
// Resolve ready: one .toast whose span reads "Stellar Cartography 0.5.0 is out (you have 0.4.0). Updating restarts the app."
// and whose buttons read ["What's new", "Update", "×"].

test("What's new opens the release page and leaves the prompt up")
// click What's new → open_external called with { url: page }; the .toast is still there.

test("startup stays quiet when up to date or when the check fails")
// check_app_update → null: no .toast, state "current".
// check_app_update throws "GitHub answered 403 Forbidden": no .toast,
//   state { kind: "failed", error: "GitHub answered 403 Forbidden" }.

test("Update installs; a failure says why and keeps the offer")
// busy → null. Click Update: install_app_update called once (calling install() a second time at once adds nothing),
// a .toast reads "Downloading Stellar Cartography 0.5.0…", state "installing".
// When install_app_update throws "the installer doesn't match the SHA-256 GitHub lists for it":
//   an error .toast reads "Couldn't update: the installer doesn't match the SHA-256 GitHub lists for it"
//   with a Try again button, the downloading toast is gone, and state is back to "available".

test("Update while a build or download runs asks first")
// busy → "the catalogue build": install() shows "Updating restarts the app, which stops the catalogue build."
// with Update anyway; install_app_update not called. Click Update anyway → called once.

test("Settings' line follows the state")
// updateLine for each of the six states equals the table above, e.g.
// updateLine({ kind: "available", update }) == { text: "0.5.0 is available.", problem: false, button: "Update to 0.5.0", disabled: false }.
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm --dir app test app-update`
Expected: FAIL, cannot resolve `./app-update`.

- [ ] **Step 3: Implement** `ToastAction` and `actions` in `toast.ts` (existing `action` callers unchanged), then `app-update.ts` as specified.

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm --dir app test` → all pass (13 existing + 6 new). Run `pnpm --dir app build` → it succeeds.

- [ ] **Step 5: Commit**

```bash
git add app/src/ui/toast.ts app/src/ui/app-update.ts app/src/ui/app-update.test.ts
git commit -m "App updates: the prompt and the state behind Settings"
```

### Task 5: Frontend wiring: Settings → Updates, the startup check, the splash

**Files:**
- Modify: `app/index.html` (Settings → Updates section)
- Modify: `app/src/ui/settings.ts`, `app/src/ui/splash.ts`, `app/src/main.ts`
- Test: `app/src/ui/settings.test.ts`

**Interfaces:**
- Consumes: `AppUpdates`, `updateLine` (Task 4); `setAppUpdateCheck`, `Settings.appVersion`, `Settings.appUpdateCheck` (Task 3).
- Produces:
  - `SettingsDeps.appUpdates: AppUpdates` and `SettingsPanel.renderAppUpdate(): void`. It sets `#set-app-version` to `Stellar Cartography ${appVersion}`, and applies `updateLine` to `#set-app-update-status` (text, plus the `problem` class) and to `#set-app-update` (label, `disabled`).
  - `Splash.lifted: Promise<void>`, resolved when `dismiss()` starts the fade. Declare the resolver field before `lifted`: ES2022 class fields would otherwise reset it to `undefined`.
- The new Updates section, which replaces the current one in `index.html`:

```html
<section>
  <h2>Updates</h2>
  <div id="set-app-version"></div>
  <div id="set-app-update-status" class="muted small"></div>
  <div class="buttons">
    <button id="set-app-update" type="button">Check now</button>
  </div>
  <label class="row">
    Check for a new version when the app starts
    <input type="checkbox" id="set-app-update-check" />
  </label>
  <label class="row">
    Remind me when the catalogue, map layers or places are over a week old
    <input type="checkbox" id="set-update-reminders" />
  </label>
  <p class="muted small">Nothing downloads until you click Update, Rebuild or Download.</p>
</section>
```

- Behaviour:
  - The button runs `appUpdates.install()` when the state is `available` and `appUpdates.check()` otherwise.
  - The checkbox saves with `setAppUpdateCheck`. On failure it shows the toast `Couldn't save the setting: …`, as the reminders switch does.
  - `render()` sets the checkbox and calls `renderAppUpdate()`.
  - In `main.ts`, the `busy` dep passed to `new AppUpdates` names the running job: `"the catalogue build"` when `catalogue.running()`, `"the populated-systems download"` when `overlay.running`, `"the points-of-interest download"` when `places.running`, else `null`.
  - Also in `main.ts`: `appUpdates.onChange = () => settingsPanel.renderAppUpdate()`, and `appUpdates` goes on the dev `sc` handle.
  - In `boot()`, right after the settings are read: `if (settings.appUpdateCheck) void appUpdates.startup(splash.lifted);`.

- [ ] **Step 1: Write the failing tests** in `settings.test.ts`. Load the page with `import page from "../../index.html?raw"`, and set `document.body.innerHTML` to the part between `<body>` and `</body>`. Mock `get_settings` (a full `Settings` with `appVersion: "0.4.0"` and `appUpdateCheck: true`), `dataset_info` (`{ state: "missing", dir: "C:\\data" }`), `journal_friends` (`[]`), `check_app_update` (the Task 4 update), `install_app_update` and `set_app_update_check`. Build the `SettingsPanel` with stub deps and a real `AppUpdates`, and wire `onChange` to `renderAppUpdate`.

```ts
test("Settings → Updates shows the version and checks, then updates, from one button")
// await panel.open(): #set-app-version "Stellar Cartography 0.4.0"; #set-app-update "Check now";
// #set-app-update-status "Not checked since the app started."; #set-app-update-check checked.
// Click #set-app-update, settle: status "0.5.0 is available.", button "Update to 0.5.0".
// Click it again: install_app_update called once.

test("the startup-check switch is saved")
// Uncheck #set-app-update-check and dispatch "change": set_app_update_check called with { on: false }.
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm --dir app test settings`
Expected: FAIL. `#set-app-version` doesn't exist yet, and `appUpdates` isn't a dep yet (a type error at build time).

- [ ] **Step 3: Implement** the markup, `settings.ts`, `splash.ts` and the `main.ts` wiring.

- [ ] **Step 4: Run the checks**

Run: `pnpm --dir app test` → all pass (21). Run: `pnpm --dir app build` → it succeeds.

- [ ] **Step 5: Commit**

```bash
git add app/index.html app/src/ui/settings.ts app/src/ui/settings.test.ts app/src/ui/splash.ts app/src/main.ts
git commit -m "App updates: Settings → Updates, and the check at startup"
```

### Task 6: Docs, full verification, seeing it run

**Files:**
- Modify: `README.md` (new `## App updates` section after `## Installer`; one line in `## Releases`)
- Modify: `CHANGELOG.md` (`## Unreleased` → `### New`, first entry)

- [ ] **Step 1: Write the README section.** It covers:
  - the check at each start (one request to GitHub's API) and the prompt with What's new and Update;
  - what Update does: download, check against GitHub's SHA-256, passive install, and the app restarts with settings and data untouched;
  - nothing downloads without a click, and a dismissed prompt comes back at the next start;
  - Settings → Updates (the version, Check now, the switch);
  - drafts and pre-releases are never offered;
  - development builds don't check, and `STELLAR_UPDATE_AS=0.3.0` makes one check as that version and install the latest release over the installed copy;
  - 0.4.0 and earlier don't check, so the next version is installed by hand once.

  In `## Releases`, step 3 gains: "Publishing it is what installed copies see: they offer it at their next start."

- [ ] **Step 2: Write the CHANGELOG entry.**

```markdown
- **App updates.** At startup the app asks GitHub for the latest release and,
  when there's a newer one, offers to install it: Update downloads the
  installer, checks it against the SHA-256 GitHub lists for it, runs it and
  restarts the app. Settings → Updates shows the version, checks again and
  turns the startup check off. This version itself is installed by hand.
```

- [ ] **Step 3: Run the CI pipeline locally** (the same steps as `.github/workflows/ci.yml`)

Run, in order:
```bash
pnpm --dir app install --frozen-lockfile
pnpm --dir app build
pnpm --dir app test
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```
Expected: each succeeds, apart from the known Linux-only `data_paths_cannot_escape_the_data_dir` failure (see Global Constraints). The frontend has 21 tests, all passing.

- [ ] **Step 4: See it run.** Install `xvfb` with apt. Start the debug build under `xvfb-run` with `STELLAR_UPDATE_AS=0.3.0` and the Vite dev server (`pnpm --dir app dev` in the background, then `cargo run -p stellar-cartography`). After the splash, about 15 s, screenshot the root window with `import -window root` (imagemagick) into the scratchpad.

Expected: the setup card (no catalogue here) and the toast "Stellar Cartography 0.4.0 is out (you have 0.3.0). Updating restarts the app." with What's new and Update. If WebKitGTK can't start in the container, report that and rely on the tests.

- [ ] **Step 5: Commit and push**

```bash
git add README.md CHANGELOG.md
git commit -m "App updates: README and changelog"
git push -u origin claude/modest-hopper-9ujq1f
```

## Manual check on Windows (for the user; can't run here)

1. Run `debug.bat` with `set STELLAR_UPDATE_AS=0.3.0` first. Once the splash lifts, the prompt offers 0.4.0.
2. What's new opens the v0.4.0 release page in the browser.
3. Update: the app closes, the installer's progress window shows, and the installed 0.4.0 starts by itself. Settings and the data are untouched.
4. Without the variable, `debug.bat` makes no check: Settings → Updates → Check now says it's a development build.
