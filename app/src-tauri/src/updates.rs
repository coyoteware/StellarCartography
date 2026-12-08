//! App updates. At startup the web view asks for the latest published
//! release on GitHub; when it's newer than this copy, the user may install
//! it: the backend downloads the release's NSIS installer, keeps it only if
//! it matches the SHA-256 GitHub lists for it, starts it in passive update
//! mode and quits. The installer then starts the new version.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use anyhow::{bail, Context};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// GitHub's latest published release (drafts and pre-releases never are).
pub const LATEST_URL: &str = "https://api.github.com/repos/coyoteware/StellarCartography/releases/latest";
/// Installers are only fetched from this project's release downloads.
pub const DOWNLOAD_PREFIX: &str = "https://github.com/coyoteware/StellarCartography/releases/download/";
/// The release pages "What's new" may open.
pub const RELEASES_PREFIX: &str = "https://github.com/coyoteware/StellarCartography/releases/";
/// The NSIS installer's options, as Tauri's own updater passes them: passive
/// (progress only, no questions, and it closes a copy of the app still
/// running), restart the app afterwards, and update mode (a desktop shortcut
/// the user deleted stays deleted).
pub const INSTALLER_ARGS: [&str; 3] = ["/P", "/R", "/UPDATE"];
/// Set to a version to make the app take itself for it, and check even in a
/// debug build: a way to try the whole flow against the real latest release.
pub const UPDATE_AS_VAR: &str = "STELLAR_UPDATE_AS";

/// How Tauri names the NSIS installer: `<product>_<version>_x64-setup.exe`.
const INSTALLER_SUFFIX: &str = "_x64-setup.exe";

/// The part of GitHub's release JSON the check reads.
#[derive(Debug, Clone, Deserialize)]
pub struct Release {
    pub tag_name: String,
    pub html_url: String,
    #[serde(default)]
    pub assets: Vec<Asset>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Asset {
    pub name: String,
    pub browser_download_url: String,
    pub size: u64,
    /// `sha256:<hex>`; null for files uploaded before GitHub kept digests.
    #[serde(default)]
    pub digest: Option<String>,
}

/// A newer release the app can install.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Update {
    pub version: semver::Version,
    /// The release's page on GitHub, for "What's new".
    pub page: String,
    pub installer: Installer,
}

/// A release's installer, as GitHub lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Installer {
    pub name: String,
    pub url: String,
    pub size: u64,
    /// SHA-256, lowercase hex.
    pub sha256: String,
}

/// The version a release tag names: `v0.5.0` or `0.5.0`.
pub fn parse_tag(tag: &str) -> Option<semver::Version> {
    semver::Version::parse(tag.strip_prefix('v').unwrap_or(tag)).ok()
}

/// The hex SHA-256 in a GitHub asset digest (`sha256:` and 64 hex digits), lowercased.
pub fn parse_digest(digest: &str) -> Option<String> {
    let hex = digest.strip_prefix("sha256:")?;
    (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then(|| hex.to_ascii_lowercase())
}

/// What to offer from the latest release: nothing when it isn't newer than
/// `current`, and why not when it is but its installer can't be fetched and
/// checked safely.
pub fn choose(release: &Release, current: &semver::Version) -> Result<Option<Update>, String> {
    let tag = &release.tag_name;
    let version = parse_tag(tag).ok_or_else(|| format!("The latest release's tag, \"{tag}\", isn't a version."))?;
    if version <= *current {
        return Ok(None);
    }
    let mut installers = release.assets.iter().filter(|a| a.name.ends_with(INSTALLER_SUFFIX));
    let asset = match (installers.next(), installers.next()) {
        (Some(asset), None) => asset,
        (None, _) => return Err(format!("{version} is out, but its release has no Windows installer.")),
        (Some(_), Some(_)) => return Err(format!("{version} is out, but its release has more than one Windows installer.")),
    };
    // It becomes a file name in the download folder.
    if asset.name.contains(['/', '\\']) {
        return Err(format!("{version}'s installer has an unusable name: {}", asset.name));
    }
    if !asset.browser_download_url.starts_with(DOWNLOAD_PREFIX) {
        return Err(format!("{version}'s installer isn't on this project's GitHub releases."));
    }
    let sha256 = asset.digest.as_deref().and_then(parse_digest).ok_or_else(|| {
        format!("{version} is out, but GitHub gives no SHA-256 for its installer, so it can't be checked.")
    })?;
    Ok(Some(Update {
        version,
        page: release.html_url.clone(),
        installer: Installer { name: asset.name.clone(), url: asset.browser_download_url.clone(), size: asset.size, sha256 },
    }))
}

/// The version the check compares releases with: `update_as`
/// (STELLAR_UPDATE_AS) when it's set, else the app's own. A debug build
/// without it doesn't check: it isn't the installed copy an update replaces.
pub fn check_as(own: &semver::Version, update_as: Option<&str>, debug: bool) -> Result<semver::Version, String> {
    match update_as.map(str::trim).filter(|v| !v.is_empty()) {
        Some(value) => parse_tag(value).ok_or_else(|| format!("{UPDATE_AS_VAR} is \"{value}\", which isn't a version.")),
        None if debug => Err(format!(
            "This is a development build, which doesn't check for updates. Set {UPDATE_AS_VAR} to a version to try it."
        )),
        None => Ok(own.clone()),
    }
}

/// What the web view is told about an update.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdate {
    pub version: String,
    /// The version it replaces.
    pub current: String,
    /// The release's page on GitHub.
    pub page: String,
    /// The installer's size in bytes.
    pub size: u64,
}

/// The latest published release, from GitHub's API at `url`.
pub async fn fetch_latest(client: &reqwest::Client, url: &str) -> anyhow::Result<Release> {
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .context("couldn't reach GitHub")?;
    let status = response.status();
    if !status.is_success() {
        let body = response.bytes().await.unwrap_or_default();
        match refusal_reason(&body).filter(|reason| Some(reason.as_str()) != status.canonical_reason()) {
            Some(reason) => bail!("GitHub answered {status}: {reason}"),
            None => bail!("GitHub answered {status}"),
        }
    }
    let body = response.bytes().await.context("couldn't read GitHub's answer")?;
    serde_json::from_slice(&body).context("GitHub's answer isn't a release")
}

/// The first sentence of the `message` GitHub's API gives with a refusal
/// ("API rate limit exceeded for …"), if the answer has one.
fn refusal_reason(body: &[u8]) -> Option<String> {
    #[derive(Deserialize)]
    struct Refusal {
        message: String,
    }
    let message = serde_json::from_slice::<Refusal>(body).ok()?.message;
    let first = message.split_inclusive(". ").next().unwrap_or_default().trim();
    (!first.is_empty()).then(|| first.to_string())
}

/// Downloads `installer` into `dir` (made if need be) and keeps it only if
/// it's the size GitHub lists and matches its SHA-256. Returns its path.
pub async fn download(client: &reqwest::Client, installer: &Installer, dir: &Path) -> anyhow::Result<PathBuf> {
    std::fs::create_dir_all(dir).with_context(|| format!("couldn't make {}", dir.display()))?;
    let partial = dir.join(format!("{}.partial", installer.name));
    let path = dir.join(&installer.name);
    let kept = async {
        save_checked(client, installer, &partial).await?;
        std::fs::rename(&partial, &path).with_context(|| format!("couldn't rename {}", partial.display()))
    }
    .await;
    if kept.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    kept.map(|()| path)
}

/// Streams the installer into `path`, hashing it on the way, and fails
/// unless it's exactly what GitHub lists. The file is closed on return.
async fn save_checked(client: &reqwest::Client, installer: &Installer, path: &Path) -> anyhow::Result<()> {
    let mut response = client
        .get(&installer.url)
        .timeout(Duration::from_secs(600))
        .send()
        .await
        .context("couldn't reach GitHub for the installer")?;
    let status = response.status();
    if !status.is_success() {
        bail!("GitHub answered {status} for the installer");
    }
    let mut file = std::fs::File::create(path).with_context(|| format!("couldn't write {}", path.display()))?;
    let mut sha256 = Sha256::new();
    let mut size = 0u64;
    while let Some(chunk) = response.chunk().await.context("the download broke off")? {
        size += chunk.len() as u64;
        if size > installer.size {
            bail!("the installer came to more than the {} bytes GitHub lists", installer.size);
        }
        sha256.update(&chunk);
        file.write_all(&chunk).with_context(|| format!("couldn't write {}", path.display()))?;
    }
    if size != installer.size {
        bail!("the installer came to {size} bytes, not the {} GitHub lists", installer.size);
    }
    if format!("{:x}", sha256.finalize()) != installer.sha256 {
        bail!("the installer doesn't match the SHA-256 GitHub lists for it");
    }
    Ok(())
}

/// Starts the installer with INSTALLER_ARGS and doesn't wait for it.
pub fn launch(installer: &Path) -> std::io::Result<()> {
    std::process::Command::new(installer).args(INSTALLER_ARGS).spawn()?;
    Ok(())
}

/// Checks GitHub for a newer version and installs what the last check
/// found: the web view never names what to download.
pub struct Updater {
    client: reqwest::Client,
    /// `check_as`'s answer: the version to compare with, or why this build doesn't check.
    current: Result<semver::Version, String>,
    api_url: String,
    /// Where installers are downloaded; emptied at startup.
    dir: PathBuf,
    /// What the last check found.
    found: Mutex<Option<Update>>,
    /// Set by an install until it fails; after one succeeds the app closes.
    installing: AtomicBool,
}

impl Updater {
    pub fn new(own: &semver::Version, update_as: Option<&str>, debug: bool, dir: PathBuf) -> Self {
        // The installer an earlier update downloaded has done its work.
        let _ = std::fs::remove_dir_all(&dir);
        let client = reqwest::Client::builder()
            .user_agent(ingest::USER_AGENT)
            .connect_timeout(Duration::from_secs(10))
            .build()
            .expect("HTTP client");
        Updater {
            client,
            current: check_as(own, update_as, debug),
            api_url: LATEST_URL.into(),
            dir,
            found: Mutex::new(None),
            installing: AtomicBool::new(false),
        }
    }

    /// The update GitHub's latest release offers, if any. It's remembered
    /// for `install` until the next check.
    pub async fn check(&self) -> Result<Option<AppUpdate>, String> {
        let current = self.current.clone()?;
        let chosen = match fetch_latest(&self.client, &self.api_url).await {
            Ok(release) => choose(&release, &current),
            Err(e) => Err(format!("{e:#}")),
        };
        *self.found.lock().unwrap() = chosen.as_ref().ok().cloned().flatten();
        Ok(chosen?.map(|update| AppUpdate {
            version: update.version.to_string(),
            current: current.to_string(),
            page: update.page,
            size: update.installer.size,
        }))
    }

    /// Downloads and verifies the update the last check found, then starts
    /// its installer with `launch`.
    pub async fn install(&self, launch: impl FnOnce(&Path) -> std::io::Result<()>) -> Result<(), String> {
        let update = self.found.lock().unwrap().clone();
        let update = update.ok_or("There's no update to install: check for one first.")?;
        if self.installing.swap(true, Ordering::SeqCst) {
            return Err("The update is already being installed.".into());
        }
        let started = match download(&self.client, &update.installer, &self.dir).await {
            Ok(path) => launch(&path).map_err(|e| format!("Couldn't start the installer: {e}")),
            Err(e) => Err(format!("{e:#}")),
        };
        if started.is_err() {
            self.installing.store(false, Ordering::SeqCst);
        }
        started
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_http::serve;
    use semver::Version;
    use sha2::{Digest, Sha256};
    use std::cell::RefCell;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::AtomicBool;
    use std::sync::Mutex;

    /// GitHub's answer for v0.4.0, trimmed to a few of its fields.
    const V040: &str = r#"{"tag_name":"v0.4.0","name":"Stellar Cartography 0.4.0","draft":false,"prerelease":false,
      "html_url":"https://github.com/coyoteware/StellarCartography/releases/tag/v0.4.0",
      "assets":[{"name":"StellarCartography_0.4.0_x64-setup.exe","size":5545381,
        "digest":"sha256:538efe6685f3041c0a8fcdcdeea91fbb9029a92f95cf624dd32a99c5c1e77afa",
        "browser_download_url":"https://github.com/coyoteware/StellarCartography/releases/download/v0.4.0/StellarCartography_0.4.0_x64-setup.exe"}]}"#;

    fn v040() -> Release {
        serde_json::from_str(V040).unwrap()
    }

    #[test]
    fn tags_are_versions_with_or_without_a_v() {
        assert_eq!(parse_tag("v0.5.0"), Some(Version::new(0, 5, 0)));
        assert_eq!(parse_tag("0.5.0"), Some(Version::new(0, 5, 0)));
        assert_eq!(parse_tag("v1.2.3-rc.1"), Some(Version::parse("1.2.3-rc.1").unwrap()));
        assert_eq!(parse_tag("v0.5"), None);
        assert_eq!(parse_tag("latest"), None);
        assert_eq!(parse_tag(""), None);
    }

    #[test]
    fn digests_must_be_sha256_in_hex() {
        assert_eq!(
            parse_digest("sha256:538EFE6685F3041C0A8FCDCDEEA91FBB9029A92F95CF624DD32A99C5C1E77AFA"),
            Some("538efe6685f3041c0a8fcdcdeea91fbb9029a92f95cf624dd32a99c5c1e77afa".into())
        );
        let none = [
            "sha512:538efe6685f3041c0a8fcdcdeea91fbb9029a92f95cf624dd32a99c5c1e77afa".to_string(),
            "sha256:538e".to_string(),
            format!("sha256:{}", "g".repeat(64)),
            "538efe6685f3041c0a8fcdcdeea91fbb9029a92f95cf624dd32a99c5c1e77afa".to_string(),
        ];
        for digest in none {
            assert_eq!(parse_digest(&digest), None, "{digest}");
        }
    }

    #[test]
    fn a_newer_release_is_offered_with_its_installer() {
        assert_eq!(
            choose(&v040(), &Version::new(0, 3, 0)),
            Ok(Some(Update {
                version: Version::new(0, 4, 0),
                page: "https://github.com/coyoteware/StellarCartography/releases/tag/v0.4.0".into(),
                installer: Installer {
                    name: "StellarCartography_0.4.0_x64-setup.exe".into(),
                    url: "https://github.com/coyoteware/StellarCartography/releases/download/v0.4.0/StellarCartography_0.4.0_x64-setup.exe"
                        .into(),
                    size: 5_545_381,
                    sha256: "538efe6685f3041c0a8fcdcdeea91fbb9029a92f95cf624dd32a99c5c1e77afa".into(),
                },
            }))
        );
    }

    #[test]
    fn the_running_version_or_an_older_one_is_not_offered() {
        let mut bare = v040();
        bare.assets.clear();
        for current in [Version::new(0, 4, 0), Version::new(0, 5, 0)] {
            assert_eq!(choose(&v040(), &current), Ok(None), "running {current}");
            assert_eq!(choose(&bare, &current), Ok(None), "running {current}, a release without an installer");
        }
    }

    #[test]
    fn a_newer_release_that_cant_be_checked_is_not_offered() {
        let current = Version::new(0, 3, 0);
        let refused = |change: fn(&mut Release), reason: &str| {
            let mut release = v040();
            change(&mut release);
            let error = choose(&release, &current).expect_err(reason);
            assert!(error.contains(reason), "{error:?} should say {reason:?}");
        };
        refused(|r| r.assets.clear(), "no Windows installer");
        refused(|r| r.assets.push(r.assets[0].clone()), "more than one Windows installer");
        refused(|r| r.assets[0].digest = None, "no SHA-256");
        refused(|r| r.assets[0].digest = Some("sha1:abc".into()), "no SHA-256");
        refused(
            |r| r.assets[0].browser_download_url = "https://example.com/StellarCartography_0.4.0_x64-setup.exe".into(),
            "isn't on this project's GitHub releases",
        );
        refused(|r| r.assets[0].name = "..\\StellarCartography_0.4.0_x64-setup.exe".into(), "unusable name");
        refused(|r| r.tag_name = "nightly".into(), "isn't a version");
    }

    #[test]
    fn dev_builds_check_only_when_told_to_pretend() {
        let own = Version::new(0, 4, 0);
        assert_eq!(check_as(&own, None, false), Ok(Version::new(0, 4, 0)));
        assert!(check_as(&own, None, true).unwrap_err().contains("development build"));
        assert_eq!(check_as(&own, Some("0.3.0"), true), Ok(Version::new(0, 3, 0)));
        assert_eq!(check_as(&own, Some("v0.3.0"), false), Ok(Version::new(0, 3, 0)));
        assert!(check_as(&own, Some(""), true).unwrap_err().contains("development build"), "empty is unset");
        assert_eq!(check_as(&own, Some(""), false), Ok(Version::new(0, 4, 0)), "empty is unset");
        assert!(check_as(&own, Some("soon"), false).unwrap_err().contains("isn't a version"));
    }

    fn client() -> reqwest::Client {
        reqwest::Client::builder().no_proxy().build().unwrap()
    }

    fn block_on<F: std::future::Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    fn updater(current: Result<Version, String>, api_url: String, dir: PathBuf) -> Updater {
        Updater { client: client(), current, api_url, dir, found: Mutex::new(None), installing: AtomicBool::new(false) }
    }

    /// What's left in a download folder; nothing when there's no folder.
    fn leftovers(dir: &Path) -> Vec<PathBuf> {
        std::fs::read_dir(dir).map(|d| d.map(|e| e.unwrap().path()).collect()).unwrap_or_default()
    }

    /// A URL nothing answers at.
    fn closed_port() -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}/latest", listener.local_addr().unwrap())
    }

    const BODY: &[u8] = b"pretend installer";

    /// The stand-in's installer at `{base}/dl`, listed as GitHub would.
    fn listed(base: &str) -> Installer {
        Installer {
            name: "SC_0.5.0_x64-setup.exe".into(),
            url: format!("{base}/dl"),
            size: BODY.len() as u64,
            sha256: format!("{:x}", Sha256::digest(BODY)),
        }
    }

    fn update_to(installer: Installer) -> Update {
        Update { version: Version::new(0, 5, 0), page: format!("{RELEASES_PREFIX}tag/v0.5.0"), installer }
    }

    #[test]
    fn the_latest_release_is_read_from_githubs_answer() {
        let base = serve(vec![("/latest", 200, V040.into())]);
        let release = block_on(fetch_latest(&client(), &format!("{base}/latest"))).unwrap();
        assert_eq!(release.tag_name, "v0.4.0");
        assert_eq!(release.assets.len(), 1);
    }

    #[test]
    fn githubs_refusals_are_reported_with_its_reason() {
        let base = serve(vec![
            // GitHub's answer once the 60 requests an hour are used up.
            (
                "/limited",
                403,
                br#"{"message":"API rate limit exceeded for 203.0.113.5. (But here's the good news: Authenticated requests get a higher rate limit. Check out the documentation for more details.)","documentation_url":"https://docs.github.com/rest/overview/resources-in-the-rest-api#rate-limiting"}"#.to_vec(),
            ),
            ("/missing", 404, br#"{"message":"Not Found","documentation_url":"https://docs.github.com/rest/releases/releases#get-the-latest-release","status":"404"}"#.to_vec()),
            ("/proxy", 502, b"<html>Bad gateway</html>".to_vec()),
        ]);
        let refusal = |path: &str| format!("{:#}", block_on(fetch_latest(&client(), &format!("{base}{path}"))).unwrap_err());
        assert_eq!(refusal("/limited"), "GitHub answered 403 Forbidden: API rate limit exceeded for 203.0.113.5.");
        assert_eq!(refusal("/missing"), "GitHub answered 404 Not Found", "no reason beyond the status");
        assert_eq!(refusal("/proxy"), "GitHub answered 502 Bad Gateway", "not GitHub's JSON");
    }

    #[test]
    fn a_matching_download_is_kept_under_its_own_name() {
        let base = serve(vec![("/dl", 200, BODY.to_vec())]);
        let tmp = tempfile::tempdir().unwrap();
        // Updater::new has removed it: the download makes it again.
        let dir = tmp.path().join("updates");
        let path = block_on(download(&client(), &listed(&base), &dir)).unwrap();
        assert_eq!(path, dir.join("SC_0.5.0_x64-setup.exe"));
        assert_eq!(std::fs::read(&path).unwrap(), BODY);
        assert_eq!(leftovers(&dir), [path]);
    }

    #[test]
    fn a_download_that_doesnt_match_leaves_nothing() {
        let base = serve(vec![("/dl", 200, BODY.to_vec())]);
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("updates");
        let refused = |change: fn(&mut Installer), reason: &str| {
            let mut installer = listed(&base);
            change(&mut installer);
            let error = block_on(download(&client(), &installer, &dir)).unwrap_err();
            assert!(format!("{error:#}").contains(reason), "{error:#} should say {reason:?}");
            assert_eq!(leftovers(&dir), Vec::<PathBuf>::new(), "after {reason:?}");
        };
        refused(|i| i.sha256 = format!("{:x}", Sha256::digest(b"another installer")), "SHA-256");
        refused(|i| i.size += 1, "bytes");
        refused(|i| i.size -= 1, "bytes");
        refused(|i| i.url = i.url.replace("/dl", "/missing"), "404");
    }

    #[test]
    fn check_remembers_what_it_found() {
        let base = serve(vec![("/latest", 200, V040.into()), ("/down", 503, Vec::new())]);
        let tmp = tempfile::tempdir().unwrap();
        let older = updater(Ok(Version::new(0, 3, 0)), format!("{base}/latest"), tmp.path().join("updates"));
        assert_eq!(
            block_on(older.check()),
            Ok(Some(AppUpdate {
                version: "0.4.0".into(),
                current: "0.3.0".into(),
                page: "https://github.com/coyoteware/StellarCartography/releases/tag/v0.4.0".into(),
                size: 5_545_381,
            }))
        );
        assert_eq!(older.found.lock().unwrap().as_ref().map(|u| u.version.clone()), Some(Version::new(0, 4, 0)));

        // A later check forgets an earlier find: up to date, or failed.
        let earlier = || Some(update_to(listed(&base)));
        let same = updater(Ok(Version::new(0, 4, 0)), format!("{base}/latest"), tmp.path().join("updates"));
        *same.found.lock().unwrap() = earlier();
        assert_eq!(block_on(same.check()), Ok(None));
        assert!(same.found.lock().unwrap().is_none());
        let down = updater(Ok(Version::new(0, 3, 0)), format!("{base}/down"), tmp.path().join("updates"));
        *down.found.lock().unwrap() = earlier();
        assert!(block_on(down.check()).unwrap_err().contains("503"));
        assert!(down.found.lock().unwrap().is_none());

        // A build that doesn't check says why, without asking anyone.
        let dev = updater(Err("dev".into()), closed_port(), tmp.path().join("updates"));
        assert_eq!(block_on(dev.check()), Err("dev".into()));
    }

    #[test]
    fn install_needs_a_check_and_runs_the_verified_installer_once() {
        let base = serve(vec![("/dl", 200, BODY.to_vec())]);
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("updates");
        let updater = updater(Ok(Version::new(0, 4, 0)), closed_port(), dir.clone());
        let started = RefCell::new(Vec::new());
        let starts = |p: &Path| -> std::io::Result<()> {
            started.borrow_mut().push(p.to_owned());
            Ok(())
        };
        let fails = |_: &Path| -> std::io::Result<()> { Err(std::io::Error::other("no")) };
        let install = |launch: &dyn Fn(&Path) -> std::io::Result<()>| block_on(updater.install(launch));

        let error = install(&starts).unwrap_err();
        assert!(error.contains("check for one first"), "{error}");

        // Failures can be tried again: a download that doesn't match, and an
        // installer that doesn't start.
        let mut missing = listed(&base);
        missing.url = format!("{base}/missing");
        *updater.found.lock().unwrap() = Some(update_to(missing));
        let error = install(&starts).unwrap_err();
        assert!(error.contains("404"), "{error}");
        *updater.found.lock().unwrap() = Some(update_to(listed(&base)));
        let error = install(&fails).unwrap_err();
        assert!(error.contains("Couldn't start the installer"), "{error}");
        assert!(started.borrow().is_empty(), "{started:?}");

        install(&starts).unwrap();
        assert_eq!(*started.borrow(), [dir.join("SC_0.5.0_x64-setup.exe")]);

        // The app is closing: a second click doesn't start a second installer.
        let error = install(&starts).unwrap_err();
        assert!(error.contains("already being installed"), "{error}");
        assert_eq!(started.borrow().len(), 1);
    }

    #[test]
    fn new_clears_earlier_downloads() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("updates");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SC_0.4.0_x64-setup.exe"), b"old").unwrap();
        let _ = Updater::new(&Version::new(0, 4, 0), None, false, dir.clone());
        assert!(!dir.join("SC_0.4.0_x64-setup.exe").exists());
    }

    #[cfg(unix)]
    #[test]
    fn launch_passes_the_installer_its_update_arguments() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let said = tmp.path().join("said");
        let installer = tmp.path().join("installer");
        // Written aside and moved into place, so it's never seen half-written.
        let script = format!("#!/bin/sh\necho \"$@\" > '{0}.part' && mv '{0}.part' '{0}'\n", said.display());
        std::fs::write(&installer, script).unwrap();
        std::fs::set_permissions(&installer, std::fs::Permissions::from_mode(0o755)).unwrap();
        launch(&installer).unwrap();
        // launch doesn't wait for the installer.
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !said.exists() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(std::fs::read_to_string(&said).unwrap().trim(), "/P /R /UPDATE");
    }

    #[test]
    #[ignore = "talks to GitHub"]
    fn the_real_latest_release_downloads_and_matches() {
        let tmp = tempfile::tempdir().unwrap();
        let updater = Updater::new(&Version::new(0, 0, 1), None, false, tmp.path().join("updates"));
        let update = block_on(updater.check()).unwrap();
        assert!(update.is_some(), "every release is newer than 0.0.1");
        block_on(updater.install(|p| {
            assert!(p.is_file());
            Ok(())
        }))
        .unwrap();
    }
}
