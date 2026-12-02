//! Windows' own file compression for a finished catalogue.
//!
//! Once built, the catalogue is only ever read, which suits the compression
//! Windows applies with `compact /exe` (the Windows Overlay Filter): each
//! file is stored compressed and read back transparently, a chunk at a time,
//! so SQLite and the tile reader need no changes. LZX, its strongest
//! algorithm, should take `galaxy.sqlite` to about 40% of its size (LZMA in
//! 32 KB chunks, standing in for it, did). It is slow to compress, but that
//! happens once per build, in the staging folder before the swap, so nothing
//! has the files open. Writing to a file would undo its
//! compression, which a catalogue never does.
//!
//! It needs NTFS. Elsewhere, or when `compact` fails, the build keeps its
//! uncompressed files: compression only saves space, so a failure is noted,
//! not fatal.

use std::path::Path;
use std::sync::atomic::AtomicBool;

use anyhow::Result;

/// What compression did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Compressed,
    /// Not attempted, and why.
    Skipped(String),
    /// Attempted and failed; the files are left as they were.
    Failed(String),
}

impl Outcome {
    pub fn describe(&self) -> String {
        match self {
            Self::Compressed => "LZX".into(),
            Self::Skipped(why) => format!("skipped: {why}"),
            Self::Failed(why) => format!("failed: {why}"),
        }
    }
}

/// The files compressed, relative to the build folder: the database, and
/// every tile in `tiles` (the folder, then a pattern `compact` expands).
pub const TARGETS: [(&str, &str); 2] = [(".", "galaxy.sqlite"), ("tiles", "*.bin")];

/// Compresses the build in `dir` with LZX. Returns an error only when
/// `cancel` is set, which stops `compact` part way (files it already
/// compressed stay compressed, and still read back as they were).
pub fn compress(dir: &Path, cancel: &AtomicBool) -> Result<Outcome> {
    imp::compress(dir, cancel)
}

#[cfg(windows)]
mod imp {
    use std::io::{BufRead, BufReader};
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    use anyhow::{bail, Result};

    use super::{Outcome, TARGETS};

    /// No console window flashing up behind the app.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

    /// `compact.exe` from the Windows folder, not whatever is first on PATH.
    fn compact_exe() -> PathBuf {
        let root = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from(r"C:\Windows"), PathBuf::from);
        root.join("System32").join("compact.exe")
    }

    pub fn compress(dir: &Path, cancel: &AtomicBool) -> Result<Outcome> {
        for (folder, pattern) in TARGETS {
            let mut child = match Command::new(compact_exe())
                .args(["/c", "/exe:lzx", "/q", pattern])
                .current_dir(dir.join(folder))
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
            {
                Ok(child) => child,
                Err(e) => return Ok(Outcome::Failed(format!("couldn't start compact.exe: {e}"))),
            };
            // Read its output as it comes, so a full pipe can't stall it; keep the end for errors.
            let streams: Vec<Box<dyn std::io::Read + Send>> = vec![
                Box::new(child.stdout.take().expect("piped")),
                Box::new(child.stderr.take().expect("piped")),
            ];
            let readers: Vec<_> = streams
                .into_iter()
                .map(|s| {
                    std::thread::spawn(move || {
                        let mut tail = std::collections::VecDeque::new();
                        for line in BufReader::new(s).lines().map_while(Result::ok) {
                            if !line.trim().is_empty() {
                                tail.push_back(line.trim().to_string());
                                if tail.len() > 4 {
                                    tail.pop_front();
                                }
                            }
                        }
                        tail
                    })
                })
                .collect();
            let status = loop {
                if let Some(status) = child.try_wait()? {
                    break status;
                }
                if cancel.load(Ordering::Relaxed) {
                    let _ = child.kill();
                    let _ = child.wait();
                    bail!("cancelled");
                }
                std::thread::sleep(Duration::from_millis(200));
            };
            let output: Vec<String> = readers.into_iter().filter_map(|r| r.join().ok()).flatten().collect();
            if !status.success() {
                let detail = if output.is_empty() { status.to_string() } else { output.join(" ") };
                return Ok(Outcome::Failed(format!("compact.exe on {pattern}: {detail}")));
            }
        }
        // Don't take the exit code's word for it: a file Windows compresses
        // this way becomes a reparse point.
        let db = dir.join(TARGETS[0].1);
        match std::fs::metadata(&db) {
            Ok(m) if m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 => Ok(Outcome::Compressed),
            Ok(_) => Ok(Outcome::Failed("compact.exe finished, but galaxy.sqlite isn't compressed".into())),
            Err(e) => Ok(Outcome::Failed(format!("can't check galaxy.sqlite: {e}"))),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn compresses_a_build_folder_and_it_reads_back_the_same() {
            let dir = tempfile::tempdir().unwrap();
            let text: Vec<u8> = (0..200_000u32).flat_map(|i| format!("Col 285 Sector AA-A a{}-{i}\n", i % 97).into_bytes()).collect();
            std::fs::write(dir.path().join("galaxy.sqlite"), &text).unwrap();
            std::fs::create_dir(dir.path().join("tiles")).unwrap();
            for i in 0..3 {
                std::fs::write(dir.path().join("tiles").join(format!("r{i}.bin")), &text[..100_000]).unwrap();
            }
            let outcome = compress(dir.path(), &AtomicBool::new(false)).unwrap();
            let attributes = std::fs::metadata(dir.path().join("galaxy.sqlite")).unwrap().file_attributes();
            let query = Command::new(compact_exe()).args(["/q", "galaxy.sqlite"]).current_dir(dir.path()).output().unwrap();
            assert_eq!(
                outcome,
                Outcome::Compressed,
                "attributes {attributes:#x}; `compact /q` exited {} and said: {}",
                query.status,
                String::from_utf8_lossy(&query.stdout).trim()
            );
            assert_eq!(std::fs::read(dir.path().join("galaxy.sqlite")).unwrap(), text);
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use std::path::Path;
    use std::sync::atomic::AtomicBool;

    use anyhow::Result;

    use super::Outcome;

    pub fn compress(_dir: &Path, _cancel: &AtomicBool) -> Result<Outcome> {
        Ok(Outcome::Skipped("Windows only".into()))
    }
}
