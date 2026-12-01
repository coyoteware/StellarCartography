//! Free-space checks before a build starts, so a short disk fails up front
//! with a clear message instead of part way through.
//!
//! A catalogue build needs room in two places: the new outputs are built in
//! the data folder beside the old ones until the swap, and SQLite sorts its
//! id64 index through temporary files in the system temp folder. When both
//! are on the same volume, the volume needs room for both.
//!
//! The data folder peaks while the sorted runs of rows are merged into the
//! table: both exist at once, until the runs are deleted. Everything after
//! that, the tiles and index included, takes less.

use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde::Deserialize;

const GIB: f64 = (1u64 << 30) as f64;

/// The data folder's peak, per system: the runs (about 45 bytes a row) beside
/// the table (about 48). Measured at 93 bytes on 4M systems (December 2026).
const PEAK_PER_SYSTEM: u64 = 95;
/// SQLite's sort files for the id64 index, per system: at most about the
/// index's own size (15 bytes a row).
const SORT_TEMP_PER_SYSTEM: u64 = 16;
/// When nothing else is known: a full build plus some growth.
const DEFAULT_SYSTEMS: u64 = 105_000_000;

/// Space a build needs: `data` bytes in the data folder, `temp` in the system temp folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Needs {
    pub data: u64,
    pub temp: u64,
}

/// What a catalogue build into `out` will need. `compressed` is the dump's
/// size when known, `limit` a record limit.
pub fn catalogue_needs(out: &Path, compressed: Option<u64>, limit: Option<u64>) -> Needs {
    let mut systems = previous_systems(out)
        .map(|n| n + n / 20)
        .or_else(|| compressed.map(|c| crate::expected_records(Some(c), None) as u64))
        .unwrap_or(DEFAULT_SYSTEMS);
    if let Some(limit) = limit {
        systems = systems.min(limit);
    }
    let peak = systems.saturating_mul(PEAK_PER_SYSTEM);
    let margin = (peak / 10).max(64 << 20);
    Needs { data: peak + margin, temp: systems.saturating_mul(SORT_TEMP_PER_SYSTEM) }
}

/// What a populated-systems update into `out` will need: the new file is
/// written beside the old one.
pub fn populated_needs(out: &Path) -> Needs {
    let current = std::fs::metadata(out.join(crate::populated::FILE_NAME)).map_or(0, |m| m.len());
    Needs { data: (2 * current).max(50 << 20) + (200 << 20), temp: 0 }
}

/// What a points-of-interest update into `out` will need: the new file is
/// written beside the old one. Nothing raw is kept, so it's small.
pub fn poi_needs(out: &Path) -> Needs {
    let current = std::fs::metadata(out.join(crate::poi::FILE_NAME)).map_or(0, |m| m.len());
    Needs { data: (2 * current).max(20 << 20) + (50 << 20), temp: 0 }
}

/// How many systems the previous build held, from its `ingest-stats.json`.
fn previous_systems(out: &Path) -> Option<u64> {
    #[derive(Deserialize)]
    struct Previous {
        systems_stored: u64,
    }
    let json = std::fs::read(out.join("ingest-stats.json")).ok()?;
    let p: Previous = serde_json::from_slice(&json).ok()?;
    Some(p.systems_stored).filter(|&n| n > 0)
}

/// Free space for `needs`, checked where `what` will write: `dir` and the
/// system temp folder.
pub fn check(dir: &Path, needs: Needs, what: &str) -> Result<()> {
    let temp = std::env::temp_dir();
    let dir_free = available(dir)?;
    let temp_free = if needs.temp > 0 { available(&temp)? } else { u64::MAX };
    check_with(dir, dir_free, &temp, temp_free, same_volume(dir, &temp), needs, what)
}

fn check_with(dir: &Path, dir_free: u64, temp: &Path, temp_free: u64, same: bool, needs: Needs, what: &str) -> Result<()> {
    if same || needs.temp == 0 {
        let total = needs.data + needs.temp;
        if dir_free < total {
            bail!("Not enough free space for {what}: it needs about {} on the drive holding {}, and {} is free.", gb(total), dir.display(), gb(dir_free));
        }
        return Ok(());
    }
    if dir_free < needs.data {
        bail!("Not enough free space for {what}: it needs about {} in {}, and {} is free.", gb(needs.data), dir.display(), gb(dir_free));
    }
    if temp_free < needs.temp {
        bail!(
            "Not enough free space for {what}: SQLite needs about {} for temporary files in {}, and {} is free.",
            gb(needs.temp),
            temp.display(),
            gb(temp_free)
        );
    }
    Ok(())
}

/// Bytes free to this user on the volume holding `path`, or its nearest
/// existing parent (a data folder may not exist yet).
pub fn available(path: &Path) -> Result<u64> {
    let existing = existing_ancestor(path);
    fs4::available_space(&existing).with_context(|| format!("checking free space in {}", existing.display()))
}

fn existing_ancestor(path: &Path) -> PathBuf {
    let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    absolute.ancestors().find(|p| p.exists()).map_or(absolute.clone(), Path::to_path_buf)
}

/// Whether two paths are on the same volume: the same drive (or share) on
/// Windows, the same device elsewhere.
fn same_volume(a: &Path, b: &Path) -> bool {
    let (a, b) = (existing_ancestor(a), existing_ancestor(b));
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (std::fs::metadata(&a), std::fs::metadata(&b)) {
            (Ok(ma), Ok(mb)) => ma.dev() == mb.dev(),
            _ => true,
        }
    }
    #[cfg(not(unix))]
    {
        let prefix = |p: &Path| match p.components().next() {
            Some(std::path::Component::Prefix(pre)) => Some(pre.as_os_str().to_ascii_lowercase()),
            _ => None,
        };
        // Unknown counts as the same volume: that check is the stricter one.
        prefix(&a).is_none() || prefix(&a) == prefix(&b)
    }
}

pub fn gb(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / GIB)
}

#[cfg(test)]
mod tests {
    use super::*;

    const G: u64 = 1 << 30;

    #[test]
    fn same_volume_needs_room_for_both() {
        let needs = Needs { data: 11 * G, temp: 4 * G };
        let (d, t) = (Path::new("D:/galaxy"), Path::new("C:/Temp"));
        assert!(check_with(d, 16 * G, t, 16 * G, true, needs, "the build").is_ok());
        let err = check_with(d, 14 * G, t, 14 * G, true, needs, "the build").unwrap_err().to_string();
        assert!(err.contains("15.0 GB") && err.contains("14.0 GB is free"), "{err}");
    }

    #[test]
    fn separate_volumes_are_checked_separately() {
        let needs = Needs { data: 11 * G, temp: 4 * G };
        let (d, t) = (Path::new("D:/galaxy"), Path::new("C:/Temp"));
        assert!(check_with(d, 12 * G, t, 5 * G, false, needs, "the build").is_ok());
        let err = check_with(d, 10 * G, t, 50 * G, false, needs, "the build").unwrap_err().to_string();
        assert!(err.contains("galaxy") && err.contains("11.0 GB"), "{err}");
        let err = check_with(d, 50 * G, t, 3 * G, false, needs, "the build").unwrap_err().to_string();
        assert!(err.contains("SQLite") && err.contains("Temp"), "{err}");
    }

    #[test]
    fn estimates_use_the_previous_build_then_the_dump_size() {
        let dir = tempfile::tempdir().unwrap();
        // The October 2026 dump: about 102M systems with room to grow, so about 10 GB with the margin.
        let from_dump = catalogue_needs(dir.path(), Some(3_694_367_811), None);
        assert!(from_dump.data > 9 * G && from_dump.data < 11 * G, "{from_dump:?}");
        assert!(from_dump.temp > G && from_dump.temp < 2 * G, "{from_dump:?}");

        std::fs::write(dir.path().join("ingest-stats.json"), r#"{"systems_stored": 10000000, "sqlite_bytes": 1, "source": "x"}"#).unwrap();
        let from_previous = catalogue_needs(dir.path(), Some(3_694_367_811), None);
        assert_eq!(from_previous.data, 10_500_000 * 95 + 10_500_000 * 95 / 10);

        let limited = catalogue_needs(dir.path(), None, Some(1000));
        assert_eq!(limited, Needs { data: 95_000 + (64 << 20), temp: 16_000 });
    }

    #[test]
    fn available_space_walks_up_to_an_existing_folder() {
        let dir = tempfile::tempdir().unwrap();
        assert!(available(&dir.path().join("not").join("yet")).unwrap() > 0);
        assert!(same_volume(dir.path(), &dir.path().join("missing")));
    }
}
