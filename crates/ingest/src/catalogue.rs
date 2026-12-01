//! Reading `galaxy.sqlite`: name search, for both of its layouts.
//!
//! Current builds store the `systems` rows in name order (see
//! [`crate::rows`]), so a search bisects the row ids instead of using an
//! index; the meta table says so with `row_order = name`. Builds from before
//! December 2026 keep rows in dump order with an index on `name`, and are
//! searched through it.

use std::cmp::Ordering;

use rusqlite::{Connection, OptionalExtension};

/// Meta key and value marking a catalogue whose rows are in name order.
pub const ROW_ORDER_KEY: &str = "row_order";
pub const ROW_ORDER_NAME: &str = "name";

/// The catalogue's name order: byte order with ASCII letters folded to lower
/// case, the same comparison as SQLite's NOCASE.
pub fn name_cmp(a: &str, b: &str) -> Ordering {
    a.bytes().map(|c| c.to_ascii_lowercase()).cmp(b.bytes().map(|c| c.to_ascii_lowercase()))
}

fn has_prefix(name: &str, prefix: &str) -> bool {
    name.len() >= prefix.len() && name.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

/// Whether this catalogue keeps its rows in name order.
pub fn is_name_ordered(db: &Connection) -> rusqlite::Result<bool> {
    let order: Option<String> =
        db.query_row("SELECT value FROM meta WHERE key = ?1", [ROW_ORDER_KEY], |r| r.get(0)).optional()?;
    Ok(order.as_deref() == Some(ROW_ORDER_NAME))
}

/// Row ids of up to `limit` systems whose names start with `query`, ignoring
/// ASCII case: exact matches first, then the rest in name order.
pub fn search(db: &Connection, query: &str, limit: usize) -> rusqlite::Result<Vec<i64>> {
    if query.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    if is_name_ordered(db)? {
        search_ordered(db, query, limit)
    } else {
        search_indexed(db, query, limit)
    }
}

/// Rows in name order, numbered from 1 with no gaps: bisect to the first name
/// not before `query`, then read on while names start with it. Equal names
/// sort before longer ones, so exact matches come first by themselves.
fn search_ordered(db: &Connection, query: &str, limit: usize) -> rusqlite::Result<Vec<i64>> {
    let rows: i64 = db.query_row("SELECT coalesce(max(id), 0) FROM systems", [], |r| r.get(0))?;
    let mut name_at = db.prepare_cached("SELECT name FROM systems WHERE id = ?1")?;
    let (mut lo, mut hi) = (1i64, rows + 1);
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        let name: String = name_at.query_row([mid], |r| r.get(0))?;
        if name_cmp(&name, query) == Ordering::Less {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    let mut ids = Vec::with_capacity(limit);
    let mut from = db.prepare_cached("SELECT id, name FROM systems WHERE id >= ?1 ORDER BY id LIMIT ?2")?;
    let mut found = from.query(rusqlite::params![lo, limit as i64])?;
    while let Some(row) = found.next()? {
        let name: String = row.get(1)?;
        if !has_prefix(&name, query) {
            break;
        }
        ids.push(row.get(0)?);
    }
    Ok(ids)
}

/// Older builds: an index on `name` (NOCASE) answers both queries.
fn search_indexed(db: &Connection, query: &str, limit: usize) -> rusqlite::Result<Vec<i64>> {
    // `%` and `_` are LIKE wildcards; system names don't use them.
    let q: String = query.chars().filter(|c| *c != '%' && *c != '_').collect();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let mut ids: Vec<i64> = db
        .prepare_cached("SELECT id FROM systems WHERE name = ?1 LIMIT 5")?
        .query_map([&q], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    let prefix: Vec<i64> = db
        .prepare_cached("SELECT id FROM systems WHERE name LIKE ?1 ORDER BY name LIMIT ?2")?
        .query_map(rusqlite::params![format!("{q}%"), limit as i64], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    for id in prefix {
        if ids.len() >= limit {
            break;
        }
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids.truncate(limit);
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NAMES: [&str; 9] = [
        "Col 285 Sector AA-A a30-1",
        "Col 285 Sector AA-A a30-2",
        "Colonia",
        "Sol",
        "Sol",
        "Sola Prou",
        "solati",
        "Synuefe XO-P c22-17",
        "[Bracketed]",
    ];

    /// A catalogue in either layout holding `NAMES` (ids in name order for the new one).
    fn catalogue(ordered: bool) -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE systems (id INTEGER PRIMARY KEY, id64 INTEGER, name TEXT NOT NULL COLLATE NOCASE, x32 INTEGER, y32 INTEGER, z32 INTEGER);
             CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);",
        )
        .unwrap();
        let mut names = NAMES.to_vec();
        if ordered {
            names.sort_by(|a, b| name_cmp(a, b));
            db.execute("INSERT INTO meta VALUES (?1, ?2)", [ROW_ORDER_KEY, ROW_ORDER_NAME]).unwrap();
        } else {
            names.reverse();
            db.execute_batch("CREATE INDEX systems_name ON systems (name)").unwrap();
        }
        for (i, name) in names.iter().enumerate() {
            db.execute("INSERT INTO systems (id, name, x32, y32, z32) VALUES (?1, ?2, 0, 0, 0)", rusqlite::params![i as i64 + 1, name])
                .unwrap();
        }
        db
    }

    fn names(db: &Connection, ids: &[i64]) -> Vec<String> {
        ids.iter().map(|id| db.query_row("SELECT name FROM systems WHERE id = ?1", [id], |r| r.get(0)).unwrap()).collect()
    }

    #[test]
    fn name_order_folds_ascii_case_only() {
        assert_eq!(name_cmp("sol", "SOL"), Ordering::Equal);
        assert_eq!(name_cmp("Sol", "Sola"), Ordering::Less);
        assert_eq!(name_cmp("Col 285", "Colonia"), Ordering::Less);
        // As in SQLite's NOCASE, letters fold before comparing: plain byte
        // order would put 'A' (0x41) before '[' (0x5B), folded 'a' is 0x61.
        assert_eq!(name_cmp("[x", "Alpha"), Ordering::Less);
    }

    #[test]
    fn both_layouts_give_the_same_answers() {
        for ordered in [true, false] {
            let db = catalogue(ordered);
            assert_eq!(is_name_ordered(&db).unwrap(), ordered);
            let search = |q: &str, limit| names(&db, &search(&db, q, limit).unwrap());
            assert_eq!(search("sol", 20), ["Sol", "Sol", "Sola Prou", "solati"], "ordered {ordered}");
            assert_eq!(search("SOLA", 20), ["Sola Prou", "solati"]);
            assert_eq!(search("Sol", 2), ["Sol", "Sol"]);
            assert_eq!(search("col 285 sector aa-a a30-", 20), ["Col 285 Sector AA-A a30-1", "Col 285 Sector AA-A a30-2"]);
            assert_eq!(search("Colonia", 20), ["Colonia"]);
            assert!(search("Zzz", 20).is_empty());
            assert!(search("", 20).is_empty());
        }
    }

    #[test]
    fn ordered_search_reaches_both_ends() {
        let db = catalogue(true);
        let search = |q: &str| names(&db, &search(&db, q, 20).unwrap());
        assert_eq!(search("Col 285 Sector AA-A a30-1"), ["Col 285 Sector AA-A a30-1"]);
        assert_eq!(search("["), ["[Bracketed]"]);
        assert_eq!(search("Synuefe"), ["Synuefe XO-P c22-17"]);
        assert!(search("~").is_empty());
        assert!(search("A").is_empty());
    }

    #[test]
    fn an_empty_ordered_catalogue_finds_nothing() {
        let db = catalogue(true);
        db.execute("DELETE FROM systems", []).unwrap();
        assert!(search(&db, "Sol", 20).unwrap().is_empty());
    }
}
