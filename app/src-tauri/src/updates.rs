//! App updates. At startup the web view asks for the latest published
//! release on GitHub; when it's newer than this copy, the user may install
//! it: the backend downloads the release's NSIS installer, keeps it only if
//! it matches the SHA-256 GitHub lists for it, starts it in passive update
//! mode and quits. The installer then starts the new version.

use serde::Deserialize;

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

#[cfg(test)]
mod tests {
    use super::*;
    use semver::Version;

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
}
