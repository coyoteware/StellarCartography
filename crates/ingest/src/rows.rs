//! Puts the catalogue's rows into name order on their way into SQLite, so
//! the table itself serves name search and no name index is needed (the
//! index was about a third of `galaxy.sqlite`).
//!
//! Rows arrive in dump order. They're gathered into chunks; each chunk is
//! sorted and written to a run file in the staging folder, and the runs are
//! then merged into the `systems` table, numbered 1, 2, 3… in name order.
//! The runs take about as much disk as the table and are deleted once
//! merged. The merge also returns where every row moved, so the star tiles,
//! which hold row ids, can be numbered to match.

use std::cmp::Ordering;
use std::collections::BinaryHeap;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};

use anyhow::{bail, Context, Result};

use crate::catalogue::name_cmp;

/// One system on its way to the table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Row {
    /// Its number in dump order.
    pub rowid: u32,
    pub id64: Option<u64>,
    pub name: String,
    /// Coordinates in 1/32 ly, the game's own precision.
    pub pos32: [i32; 3],
}

impl Row {
    /// Name order, then dump order among equal names, so a build is repeatable.
    fn order(&self, other: &Self) -> Ordering {
        name_cmp(&self.name, &other.name).then(self.rowid.cmp(&other.rowid))
    }
}

/// Rows per run: about 200 MB of memory while a chunk fills, and about 50
/// runs for the full catalogue.
const CHUNK_ROWS: usize = 2_000_000;

/// Gathers rows into sorted run files.
pub(crate) struct RunWriter {
    dir: PathBuf,
    chunk: Vec<Row>,
    chunk_rows: usize,
    runs: Vec<Run>,
    max_rowid: u32,
}

struct Run {
    path: PathBuf,
    rows: u64,
}

/// Sorted runs, ready to merge.
pub(crate) struct Runs {
    dir: PathBuf,
    runs: Vec<Run>,
    max_rowid: u32,
}

impl RunWriter {
    pub fn new(dir: &Path) -> Result<Self> {
        Self::with_chunk_rows(dir, CHUNK_ROWS)
    }

    fn with_chunk_rows(dir: &Path, chunk_rows: usize) -> Result<Self> {
        std::fs::create_dir_all(dir).with_context(|| format!("create {}", dir.display()))?;
        Ok(Self { dir: dir.to_path_buf(), chunk: Vec::new(), chunk_rows, runs: Vec::new(), max_rowid: 0 })
    }

    pub fn push(&mut self, row: Row) -> Result<()> {
        self.max_rowid = self.max_rowid.max(row.rowid);
        self.chunk.push(row);
        if self.chunk.len() >= self.chunk_rows {
            self.flush()?;
        }
        Ok(())
    }

    fn flush(&mut self) -> Result<()> {
        if self.chunk.is_empty() {
            return Ok(());
        }
        self.chunk.sort_unstable_by(Row::order);
        let path = self.dir.join(format!("run-{:04}.bin", self.runs.len()));
        let mut out = BufWriter::with_capacity(1 << 20, File::create(&path).with_context(|| format!("create {}", path.display()))?);
        for row in &self.chunk {
            write_row(&mut out, row)?;
        }
        out.flush()?;
        self.runs.push(Run { path, rows: self.chunk.len() as u64 });
        self.chunk.clear();
        Ok(())
    }

    pub fn finish(mut self) -> Result<Runs> {
        self.flush()?;
        self.chunk = Vec::new();
        Ok(Runs { dir: self.dir, runs: self.runs, max_rowid: self.max_rowid })
    }
}

/// Run record, little-endian: u32 row id, u8 flags (bit 0: id64 follows),
/// [u64 id64], i32 x3 position, u16 name length, the name's bytes.
fn write_row(out: &mut impl Write, row: &Row) -> Result<()> {
    out.write_all(&row.rowid.to_le_bytes())?;
    match row.id64 {
        Some(id) => {
            out.write_all(&[1])?;
            out.write_all(&id.to_le_bytes())?;
        }
        None => out.write_all(&[0])?,
    }
    for v in row.pos32 {
        out.write_all(&v.to_le_bytes())?;
    }
    let Ok(len) = u16::try_from(row.name.len()) else { bail!("system name over 64 KB") };
    out.write_all(&len.to_le_bytes())?;
    out.write_all(row.name.as_bytes())?;
    Ok(())
}

fn read_row(input: &mut impl Read) -> Result<Row> {
    let mut head = [0u8; 5];
    input.read_exact(&mut head)?;
    let rowid = u32::from_le_bytes(head[..4].try_into().unwrap());
    let id64 = if head[4] & 1 == 1 {
        let mut b = [0u8; 8];
        input.read_exact(&mut b)?;
        Some(u64::from_le_bytes(b))
    } else {
        None
    };
    let mut rest = [0u8; 14];
    input.read_exact(&mut rest)?;
    let int = |i: usize| i32::from_le_bytes(rest[i * 4..i * 4 + 4].try_into().unwrap());
    let pos32 = [int(0), int(1), int(2)];
    let len = u16::from_le_bytes([rest[12], rest[13]]) as usize;
    let mut name = vec![0u8; len];
    input.read_exact(&mut name)?;
    Ok(Row { rowid, id64, name: String::from_utf8(name).context("name in run file isn't UTF-8")?, pos32 })
}

/// The next row of one run, ordered for a min-heap.
struct Head {
    row: Row,
    run: usize,
}

impl PartialEq for Head {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}
impl Eq for Head {}
impl PartialOrd for Head {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Head {
    fn cmp(&self, other: &Self) -> Ordering {
        // BinaryHeap pops the largest: reverse, so the first name comes out first.
        other.row.order(&self.row)
    }
}

struct Reader {
    input: BufReader<File>,
    left: u64,
}

impl Reader {
    fn next(&mut self) -> Result<Option<Row>> {
        if self.left == 0 {
            return Ok(None);
        }
        self.left -= 1;
        read_row(&mut self.input).map(Some)
    }
}

impl Runs {
    /// Inserts every row into `systems` in name order, as rows 1, 2, 3…, and
    /// deletes the runs. Returns each row's new id, indexed by its old one
    /// (0 for ids no row had).
    pub fn merge_into(self, db: &mut rusqlite::Connection, cancel: &AtomicBool) -> Result<Vec<u32>> {
        let mut remap = vec![0u32; self.max_rowid as usize + 1];
        let mut readers = Vec::with_capacity(self.runs.len());
        let mut heap = BinaryHeap::with_capacity(self.runs.len());
        for (i, run) in self.runs.iter().enumerate() {
            let file = File::open(&run.path).with_context(|| format!("open {}", run.path.display()))?;
            let mut reader = Reader { input: BufReader::with_capacity(256 << 10, file), left: run.rows };
            if let Some(row) = reader.next()? {
                heap.push(Head { row, run: i });
            }
            readers.push(reader);
        }
        let txn = db.transaction()?;
        {
            let mut insert = txn.prepare("INSERT INTO systems (id, id64, name, x32, y32, z32) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
            let mut next_id = 0u32;
            while let Some(Head { row, run }) = heap.pop() {
                next_id += 1;
                remap[row.rowid as usize] = next_id;
                let [x, y, z] = row.pos32;
                insert.execute(rusqlite::params![next_id, row.id64.map(|v| v as i64), row.name, x, y, z])?;
                if let Some(next) = readers[run].next()? {
                    heap.push(Head { row: next, run });
                }
                if next_id.is_multiple_of(100_000) && cancel.load(AtomicOrdering::Relaxed) {
                    bail!("cancelled");
                }
            }
        }
        txn.commit()?;
        drop(readers);
        let _ = std::fs::remove_dir_all(&self.dir);
        Ok(remap)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(rowid: u32, name: &str) -> Row {
        Row { rowid, id64: rowid.is_multiple_of(2).then_some(u64::from(rowid) * 1_000_003), name: name.into(), pos32: [rowid as i32, -7, i32::MIN] }
    }

    fn table(dir: &Path) -> rusqlite::Connection {
        let db = rusqlite::Connection::open(dir.join("t.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE systems (id INTEGER PRIMARY KEY, id64 INTEGER, name TEXT NOT NULL, x32 INTEGER, y32 INTEGER, z32 INTEGER)")
            .unwrap();
        db
    }

    #[test]
    fn run_records_round_trip() {
        let mut buf = Vec::new();
        for r in [row(1, "Sol"), row(2, "Sagittarius A*"), row(3, ""), row(4, "Ünïcödé Sector AB-C d1-2")] {
            write_row(&mut buf, &r).unwrap();
            assert_eq!(read_row(&mut buf.as_slice()).unwrap(), r);
            buf.clear();
        }
    }

    #[test]
    fn merges_runs_into_name_order_and_maps_old_ids_to_new() {
        let dir = tempfile::tempdir().unwrap();
        let names = ["sol", "Colonia", "Col 285 Sector AA-A a30-2", "achenar", "Col 285 Sector AA-A a30-1", "SOL", "Beagle Point"];
        // Two rows per run, so the merge has four runs to interleave.
        let mut runs = RunWriter::with_chunk_rows(&dir.path().join("runs"), 2).unwrap();
        for (i, name) in names.iter().enumerate() {
            runs.push(row(i as u32 + 1, name)).unwrap();
        }
        let runs = runs.finish().unwrap();
        assert_eq!(runs.runs.len(), 4);
        let mut db = table(dir.path());
        let remap = runs.merge_into(&mut db, &AtomicBool::new(false)).unwrap();
        assert!(!dir.path().join("runs").exists());

        let stored: Vec<(u32, String, Option<i64>, i64)> = db
            .prepare("SELECT id, name, id64, x32 FROM systems ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let order: Vec<&str> = stored.iter().map(|s| s.1.as_str()).collect();
        // Case folded; equal names keep dump order ("sol" was read before "SOL").
        assert_eq!(order, ["achenar", "Beagle Point", "Col 285 Sector AA-A a30-1", "Col 285 Sector AA-A a30-2", "Colonia", "sol", "SOL"]);
        assert_eq!(stored.iter().map(|s| s.0).collect::<Vec<_>>(), (1..=7).collect::<Vec<_>>());
        for (old, name) in names.iter().enumerate() {
            let new = remap[old + 1];
            let s = &stored[new as usize - 1];
            assert_eq!(s.1, *name);
            assert_eq!(s.3, old as i64 + 1, "x32 travels with its row");
            assert_eq!(s.2, row(old as u32 + 1, name).id64.map(|v| v as i64));
        }
        assert_eq!(remap[0], 0);
    }

    #[test]
    fn a_cancelled_merge_stops() {
        let dir = tempfile::tempdir().unwrap();
        let mut runs = RunWriter::with_chunk_rows(&dir.path().join("runs"), 1000).unwrap();
        for i in 1..=250_000 {
            runs.push(row(i, &format!("System {i}"))).unwrap();
        }
        let mut db = table(dir.path());
        let err = runs.finish().unwrap().merge_into(&mut db, &AtomicBool::new(true)).unwrap_err();
        assert!(err.to_string().contains("cancelled"));
    }
}
