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
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    use anyhow::{bail, Result};

    use super::{Outcome, TARGETS};

    /// No console window flashing up behind the app.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    // wofapi.h
    const WOF_PROVIDER_FILE: u32 = 2;
    const FILE_PROVIDER_COMPRESSION_LZX: u32 = 1;

    #[link(name = "wofutil", kind = "raw-dylib")]
    extern "system" {
        /// Whether a file is backed by the Windows Overlay Filter, and how.
        /// For the file provider, `info` starts with FILE_PROVIDER_EXTERNAL_INFO_V1
        /// (version, algorithm, flags). Returns an HRESULT.
        fn WofIsExternalFile(path: *const u16, is_external: *mut i32, provider: *mut u32, info: *mut u32, length: *mut u32) -> i32;
    }

    /// The algorithm Windows compressed `path` with, or `None` if it isn't
    /// compressed this way. The file's attributes don't say: the filter hides
    /// the reparse point it keeps the compressed data behind.
    fn wof_algorithm(path: &Path) -> std::result::Result<Option<u32>, String> {
        let absolute = std::path::absolute(path).map_err(|e| e.to_string())?;
        let wide: Vec<u16> = absolute.as_os_str().encode_wide().chain([0]).collect();
        let (mut external, mut provider) = (0i32, 0u32);
        // Room for any provider's info (the WIM provider's is 32 bytes).
        let mut info = [0u32; 16];
        let mut length = std::mem::size_of_val(&info) as u32;
        // SAFETY: a NUL-terminated path and out-pointers to locals that outlive
        // the call, with `length` giving `info`'s size.
        let hr = unsafe { WofIsExternalFile(wide.as_ptr(), &mut external, &mut provider, info.as_mut_ptr(), &mut length) };
        if hr < 0 {
            return Err(format!("error {:#010x}", hr as u32));
        }
        Ok((external != 0 && provider == WOF_PROVIDER_FILE).then_some(info[1]))
    }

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
        // Don't take the exit code's word for it: ask Windows how the database is stored.
        match wof_algorithm(&dir.join(TARGETS[0].1)) {
            Ok(Some(FILE_PROVIDER_COMPRESSION_LZX)) => Ok(Outcome::Compressed),
            Ok(Some(other)) => Ok(Outcome::Failed(format!("galaxy.sqlite was compressed with algorithm {other}, not LZX"))),
            Ok(None) => Ok(Outcome::Failed("compact.exe finished, but galaxy.sqlite isn't compressed".into())),
            Err(e) => Ok(Outcome::Failed(format!("can't check galaxy.sqlite's compression: {e}"))),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// Temporary: how compact's options show up in WofIsExternalFile.
        #[test]
        fn calibration() {
            let dir = tempfile::tempdir().unwrap();
            let text: Vec<u8> = (0..200_000u32).flat_map(|i| format!("Col 285 Sector AA-A a{}-{i}\n", i % 97).into_bytes()).collect();
            let mut report = String::new();
            for (i, args) in [vec!["/c", "/exe:lzx", "/q"], vec!["/c", "/EXE:LZX"], vec!["/c", "/exe:xpress16k"], vec!["/c", "/exe"], vec!["/c", "/q", "/exe:lzx"]]
                .into_iter()
                .enumerate()
            {
                let name = format!("f{i}.bin");
                std::fs::write(dir.path().join(&name), &text).unwrap();
                let run = Command::new(compact_exe()).args(&args).arg(&name).current_dir(dir.path()).output().unwrap();
                let query = Command::new(compact_exe()).args(["/q", &name]).current_dir(dir.path()).output().unwrap();
                let stored = String::from_utf8_lossy(&query.stdout).lines().find(|l| l.contains("stored in")).unwrap_or("?").trim().to_string();
                let absolute = std::path::absolute(dir.path().join(&name)).unwrap();
                let wide: Vec<u16> = absolute.as_os_str().encode_wide().chain([0]).collect();
                let (mut external, mut provider) = (0i32, 0u32);
                let mut info = [0xEEEE_EEEEu32; 16];
                let mut length = std::mem::size_of_val(&info) as u32;
                let hr = unsafe { WofIsExternalFile(wide.as_ptr(), &mut external, &mut provider, info.as_mut_ptr(), &mut length) };
                report += &format!(
                    "\n{args:?}: exit {:?}, out {:?} | {stored} | hr {:#x} external {external} provider {provider} length {length} info {:x?}",
                    run.status.code(),
                    String::from_utf8_lossy(&run.stdout).split_whitespace().collect::<Vec<_>>().join(" "),
                    hr as u32,
                    &info[..4]
                );
            }
            panic!("calibration:{report}");
        }

        #[test]
        fn compresses_a_build_folder_and_it_reads_back_the_same() {
            let dir = tempfile::tempdir().unwrap();
            let text: Vec<u8> = (0..200_000u32).flat_map(|i| format!("Col 285 Sector AA-A a{}-{i}\n", i % 97).into_bytes()).collect();
            std::fs::write(dir.path().join("galaxy.sqlite"), &text).unwrap();
            std::fs::create_dir(dir.path().join("tiles")).unwrap();
            for i in 0..3 {
                std::fs::write(dir.path().join("tiles").join(format!("r{i}.bin")), &text[..100_000]).unwrap();
            }
            assert_eq!(wof_algorithm(&dir.path().join("galaxy.sqlite")), Ok(None), "not compressed yet");
            let outcome = compress(dir.path(), &AtomicBool::new(false)).unwrap();
            let query = Command::new(compact_exe()).args(["/q", "galaxy.sqlite"]).current_dir(dir.path()).output().unwrap();
            assert_eq!(
                outcome,
                Outcome::Compressed,
                "`compact /q` exited {} and said: {}",
                query.status,
                String::from_utf8_lossy(&query.stdout).trim()
            );
            let tile = dir.path().join("tiles").join("r0.bin");
            assert_eq!(wof_algorithm(&tile), Ok(Some(FILE_PROVIDER_COMPRESSION_LZX)), "tiles are compressed too");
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
