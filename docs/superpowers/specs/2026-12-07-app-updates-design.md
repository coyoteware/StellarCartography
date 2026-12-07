# App updates: design

Date: 2026-12-07. Status: draft for approval. Size: a small change (one
backend module, one prompt, a Settings section, docs).

## Intent

Installed copies go stale: a new version means a trip to the releases page.
At each startup the app asks GitHub for the latest published release and,
when it is newer than the running version, offers to download and install it
in place. About four users, all trusted, none put off by an unsigned
installer.

## Goals

- One automatic check per startup against the latest *published* release.
  Drafts and pre-releases are never offered.
- A prompt, as a toast that stays until dismissed: "Stellar Cartography 0.5.0
  is out (you have 0.4.0). Updating restarts the app." with **What's new**
  (opens the release page) and **Update**. Dismissed, it doesn't come back
  until the next startup.
- **Update** downloads the release's installer, checks it against the SHA-256
  GitHub publishes for it, runs it in passive update mode and closes the app.
  The installer shows its own progress and starts the new version.
- Settings → Updates shows the running version; a switch, "Check for a new
  version when the app starts" (on by default, saved as `appUpdateCheck`); a
  button that reads **Check now**, or **Update to 0.5.0** once a check found
  one; and why the last check failed, if it did.

## Non-goals

- Signed updates, delta updates, channels, "skip this version", rollback.
- Checking more than once per run.
- The data (catalogue, layers, places): the existing reminders cover it.

## Anti-goals

- Never install without a click.
- Never run a file whose SHA-256 doesn't match GitHub's, or one GitHub gives
  no SHA-256 for.
- No noise offline or when GitHub is down: a failed startup check is logged
  and shows only in Settings.
- Never stop a catalogue build or a download unannounced: Update while one
  runs says what it would stop and asks "Update anyway?".

## Constraints

- Windows only. The installer is per-user NSIS (no UAC prompt) and unsigned.
  A file the app downloads itself carries no mark of the web, so SmartScreen
  doesn't intervene.
- Releases: tag `v<version>`, one asset `StellarCartography_<version>_x64-setup.exe`,
  published by hand from CI's draft. GitHub's REST API gives each asset's
  digest as `sha256:<hex>` (0.4.0's has one).
- Unauthenticated GitHub API: 60 requests an hour per IP address.
- 0.4.0 and earlier don't check: the first version with this is installed by
  hand once.

## Approaches

1. **GitHub's releases API and GitHub's SHA-256 (chosen).** Read
   `api.github.com/repos/coyoteware/StellarCartography/releases/latest`,
   compare `tag_name` with the running version (semver), download the
   `_x64-setup.exe` asset, verify its digest, run it. No keys, no change to
   CI or the release steps, no new crates in `Cargo.lock` (reqwest is in use;
   sha2 and semver are already locked). Trust rests on GitHub and TLS.
2. **Tauri's updater plugin.** Minisign-signed artifacts and a `latest.json`
   per release. Its signatures don't depend on GitHub, but the private key
   must be kept as a CI secret for good (lost, installed copies can no
   longer update themselves), installer builds need it, and the release job
   must write `latest.json`.
3. **Swap the exe in place** (`self_update`-style). Skips the installer, so
   the installed-programs entry and shortcuts keep the old version.

Picked 1 (user's decision): four trusted users, unsigned downloads fine,
GitHub's SHA-256 sufficient.

## Decided

- The backend does the check, the download, the verification and the launch.
  The web view never supplies a URL: Update installs only what the backend's
  own check found, and only from
  `https://github.com/coyoteware/StellarCartography/releases/download/`.
- The installer runs with `/P /R /UPDATE`, as Tauri's own updater runs it:
  passive (progress only, no questions), restart the app afterwards, update
  mode (a desktop shortcut the user deleted stays deleted). In passive mode
  the installer closes a copy of the app that is still running.
- Debug builds (`tauri dev`, `debug.bat`) don't check.
  `STELLAR_UPDATE_AS=<version>` makes the app take itself for that version
  and check even in a debug build, to try the whole flow against the real
  latest release.
- The startup prompt waits for the splash to lift.

## Left to the builder

- Module layout, command names, wording of errors.
- Where the download goes (a temp folder, removed at the next start as far
  as possible), timeouts, how the download shows while it runs.
- Tests: version comparison, choice of asset, parsing and checking the
  digest, the installer's arguments; the prompt and the Settings section in
  vitest.
- README and CHANGELOG. The 0.5.0 release notes must say this version is
  installed by hand and later ones from the app.
