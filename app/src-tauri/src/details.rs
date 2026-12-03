//! Online system details: fetches a system from Spansh or EDSM, keeps the
//! raw answers in a small SQLite cache, and falls back to the other site or
//! to a stale cached copy when a lookup fails. Mapping the answers onto the
//! shared model lives in `galaxy_core::details`.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, bail, Context, Result};
use galaxy_core::details::{self, iso_from_unix, RemoteStatus, Source, SystemDetails};
use galaxy_core::orrery::{self, SystemBodies};
use galaxy_core::friends::{self, FriendPosition};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// Which site to ask first (settings). The other one is the fallback.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OnlineSource {
    #[default]
    Spansh,
    Edsm,
    /// Journals only: no network requests.
    Off,
}

/// Answers younger than this are served from the cache without asking again.
const FRESH: Duration = Duration::from_secs(60 * 60);
/// Cached answers older than this are deleted at startup.
const KEEP_DAYS: i64 = 30;
/// Minimum gap between requests to the same site.
const MIN_GAP: Duration = Duration::from_millis(250);
/// Friend positions younger than this are served from memory; EDSM only
/// learns a move when the friend's journal uploader sends it anyway.
const FRIEND_FRESH: Duration = Duration::from_secs(60);

pub struct Online {
    client: reqwest::Client,
    cache: Option<Mutex<Connection>>,
    last_request: Mutex<HashMap<&'static str, Instant>>,
    /// Friend positions by lowercased commander name (in memory only:
    /// they're stale the moment the friend jumps).
    friends: Mutex<HashMap<String, (Instant, FriendPosition)>>,
    /// Tests only: send every request to this base (scheme and host) instead.
    base: Option<String>,
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

impl Online {
    pub fn new(cache_path: &Path) -> Self {
        let client = reqwest::Client::builder()
            .user_agent(ingest::USER_AGENT)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .build()
            .expect("HTTP client");
        let cache = open_cache(cache_path).map_err(|e| eprintln!("details cache unavailable: {e:#}")).ok().map(Mutex::new);
        Self { client, cache, last_request: Mutex::new(HashMap::new()), friends: Mutex::new(HashMap::new()), base: None }
    }

    /// Tests only: requests go to `base` (a local stand-in for the sites).
    #[cfg(test)]
    fn with_base(cache_path: &Path, base: &str) -> Self {
        let client = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(5)).build().expect("HTTP client");
        Self { client, base: Some(base.to_string()), ..Self::new(cache_path) }
    }

    /// A commander's last known position from EDSM. `refresh` skips the
    /// short in-memory cache.
    pub async fn friend_position(&self, name: &str, refresh: bool) -> Result<FriendPosition> {
        let key = name.to_lowercase();
        if !refresh {
            let cached = self.friends.lock().unwrap_or_else(|e| e.into_inner()).get(&key).cloned();
            if let Some((at, p)) = cached {
                if at.elapsed() < FRIEND_FRESH {
                    return Ok(p);
                }
            }
        }
        let body = self.get("EDSM", &friends::url(name)).await?;
        let p = friends::parse(name, &body)?;
        self.friends.lock().unwrap_or_else(|e| e.into_inner()).insert(key, (Instant::now(), p.clone()));
        Ok(p)
    }

    /// Looks the system up on `first`, and on the other site unless `first`
    /// gave a fresh answer: when it failed, only had an old cached copy, or
    /// has no record of the system. A stale copy still fills the gaps of the
    /// other site's answer (Powerplay, pads). The statuses say what happened
    /// with each attempt.
    pub async fn lookup(&self, first: OnlineSource, id64: Option<u64>, name: &str, refresh: bool) -> SystemDetails {
        let order = match first {
            OnlineSource::Off => return SystemDetails::default(),
            OnlineSource::Spansh => [Source::Spansh, Source::Edsm],
            OnlineSource::Edsm => [Source::Edsm, Source::Spansh],
        };
        let mut statuses = Vec::new();
        let mut stale: Option<SystemDetails> = None;
        for source in order {
            match self.lookup_one(source, id64, name, refresh).await {
                Ok((d, status)) if status.ok && !status.missing => {
                    statuses.push(status);
                    let d = match stale.take() {
                        Some(s) => details::merge(d, s),
                        None => d,
                    };
                    return SystemDetails { remote: statuses, ..d };
                }
                Ok((d, status)) => {
                    statuses.push(status);
                    if !d.is_empty() && stale.is_none() {
                        stale = Some(d);
                    }
                }
                Err(e) => statuses.push(RemoteStatus {
                    source,
                    ok: false,
                    missing: false,
                    error: Some(format!("{e:#}")),
                    fetched_at: None,
                }),
            }
        }
        SystemDetails { remote: statuses, ..stale.unwrap_or_default() }
    }

    async fn lookup_one(&self, source: Source, id64: Option<u64>, name: &str, refresh: bool) -> Result<(SystemDetails, RemoteStatus)> {
        let key = match id64 {
            Some(id) => id.to_string(),
            None if source == Source::Spansh => bail!("Spansh needs the system's id64"),
            None => format!("name:{}", name.to_lowercase()),
        };
        // A successful answer with nothing in it means the site has no record.
        let answered = |d: SystemDetails, fetched: i64| {
            let missing = d.is_empty();
            (d, RemoteStatus { source, ok: true, missing, error: None, fetched_at: Some(iso_from_unix(fetched)) })
        };
        let cached = self.cached(source, &key);
        if let Some((fetched, body)) = &cached {
            if !refresh && now() - fetched < FRESH.as_secs() as i64 {
                return Ok(answered(parse(source, body)?, *fetched));
            }
        }
        match self.fetch(source, id64, name).await {
            Ok(body) => {
                // Parse before caching, so a garbled answer isn't kept.
                let d = parse(source, &body)?;
                self.store(source, &key, &body);
                Ok(answered(d, now()))
            }
            Err(e) if e.is::<NotFound>() => Ok(answered(SystemDetails::default(), now())),
            Err(e) => match cached {
                Some((fetched, body)) => {
                    let d = parse(source, &body)?;
                    let error = format!("{e:#}; showing the copy from {}", iso_from_unix(fetched));
                    let status = RemoteStatus {
                        source,
                        ok: false,
                        missing: false,
                        error: Some(error),
                        fetched_at: Some(iso_from_unix(fetched)),
                    };
                    Ok((d, status))
                }
                None => Err(e),
            },
        }
    }

    async fn fetch(&self, source: Source, id64: Option<u64>, name: &str) -> Result<String> {
        match source {
            Source::Spansh => {
                let id64 = id64.ok_or_else(|| anyhow!("Spansh needs the system's id64"))?;
                self.get("Spansh", &details::spansh::url(id64)).await
            }
            Source::Edsm => {
                let [system, factions, stations] = details::edsm::urls(id64, name);
                let body = EdsmBody {
                    system: self.get("EDSM", &system).await?,
                    factions: self.get("EDSM", &factions).await?,
                    stations: self.get("EDSM", &stations).await?,
                };
                Ok(serde_json::to_string(&body)?)
            }
            Source::Journal => bail!("not an online source"),
        }
    }

    async fn get(&self, site: &'static str, url: &str) -> Result<String> {
        self.throttle(site).await;
        let rebased;
        let url = match &self.base {
            Some(base) => {
                let path = url.split_once("://").and_then(|(_, rest)| rest.find('/').map(|i| &rest[i..])).unwrap_or("/");
                rebased = format!("{base}{path}");
                rebased.as_str()
            }
            None => url,
        };
        let resp = self.client.get(url).send().await.map_err(|e| {
            if e.is_timeout() {
                anyhow!("{site} didn't answer in time")
            } else if e.is_connect() {
                anyhow!("couldn't reach {site} (offline?)")
            } else {
                anyhow!("{site} request failed: {e}")
            }
        })?;
        let status = resp.status();
        match status.as_u16() {
            200..=299 => resp.text().await.with_context(|| format!("reading the {site} answer")),
            404 => Err(NotFound.into()),
            429 => bail!("{site} is rate limiting requests; try again in a minute"),
            // Spansh answers systems it doesn't have with a 500 and a JSON
            // `{"error": ...}` body; a real outage tends to be an HTML page.
            500 if site == "Spansh" => {
                let body = resp.text().await.unwrap_or_default();
                let json_error = serde_json::from_str::<serde_json::Value>(&body).is_ok_and(|v| v.get("error").is_some());
                if json_error {
                    Err(NotFound.into())
                } else {
                    bail!("{site} answered HTTP {status}")
                }
            }
            _ => bail!("{site} answered HTTP {status}"),
        }
    }

    async fn throttle(&self, site: &'static str) {
        let wait = {
            let mut last = self.last_request.lock().unwrap_or_else(|e| e.into_inner());
            let now = Instant::now();
            let next = last.get(site).map_or(now, |t| (*t + MIN_GAP).max(now));
            last.insert(site, next);
            next - now
        };
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
    }

    fn cached(&self, source: Source, key: &str) -> Option<(i64, String)> {
        let db = self.cache.as_ref()?.lock().ok()?;
        db.query_row(
            "SELECT fetched_at, body FROM remote WHERE source = ?1 AND key = ?2",
            [source_key(source), key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()?
    }

    fn store(&self, source: Source, key: &str, body: &str) {
        let Some(db) = self.cache.as_ref().and_then(|c| c.lock().ok()) else { return };
        let r = db.execute(
            "INSERT OR REPLACE INTO remote (source, key, fetched_at, body) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![source_key(source), key, now(), body],
        );
        if let Err(e) = r {
            eprintln!("details cache write failed: {e}");
        }
    }

    /// The system's bodies and stations for the system map, from the sites
    /// in the order the settings give, with the same caching and fallbacks
    /// as [`Online::lookup`]. A Spansh answer also gets EDSM's word on which
    /// body each station belongs to, when EDSM has it. `offline` makes no
    /// request and takes any cached copy, however old: orbits don't go
    /// stale, so the map's periodic position update needs nothing more.
    pub async fn system_map(
        &self,
        first: OnlineSource,
        id64: Option<u64>,
        name: &str,
        refresh: bool,
        offline: bool,
    ) -> MapLookup {
        let order = match first {
            OnlineSource::Off => return MapLookup { bodies: None, remote: vec![] },
            OnlineSource::Spansh => [Source::Spansh, Source::Edsm],
            OnlineSource::Edsm => [Source::Edsm, Source::Spansh],
        };
        if offline {
            let mut bodies = order.into_iter().find_map(|source| {
                let (_, body) = self.cached(source, &map_key(source, id64, name)?)?;
                parse_map(source, &body).ok().filter(|b| !b.bodies.is_empty())
            });
            if let Some(b) = bodies.as_mut().filter(|b| b.source == Source::Spansh) {
                if let Some((_, body)) = self.cached(Source::Edsm, &stations_key(id64, name)) {
                    if let Ok(links) = orrery::edsm::station_bodies(&body) {
                        orrery::apply_edsm_links(b, &links);
                    }
                    if let Ok(coords) = orrery::edsm::station_coords(&body) {
                        orrery::apply_edsm_coords(b, &coords);
                    }
                }
            }
            return MapLookup { bodies, remote: vec![] };
        }
        let mut remote = Vec::new();
        let mut stale: Option<SystemBodies> = None;
        let mut found = None;
        for source in order {
            match self.map_one(source, id64, name, refresh).await {
                Ok((b, status)) if status.ok && !status.missing => {
                    remote.push(status);
                    found = Some(b);
                    break;
                }
                Ok((b, status)) => {
                    remote.push(status);
                    if !b.bodies.is_empty() && stale.is_none() {
                        stale = Some(b);
                    }
                }
                Err(e) => remote.push(RemoteStatus {
                    source,
                    ok: false,
                    missing: false,
                    error: Some(format!("{e:#}")),
                    fetched_at: None,
                }),
            }
        }
        // Orbits don't go stale, so an old exact copy beats a fresh
        // approximate answer (EDSM's); the statuses say it's a copy.
        let mut bodies = match (found, stale) {
            (Some(fresh), Some(old)) if fresh.approximate && !old.approximate => Some(old),
            (fresh, old) => fresh.or(old),
        };
        if let Some(b) = bodies.as_mut().filter(|b| b.source == Source::Spansh) {
            self.link_stations(b, id64, name, refresh).await;
        }
        MapLookup { bodies, remote }
    }

    async fn map_one(
        &self,
        source: Source,
        id64: Option<u64>,
        name: &str,
        refresh: bool,
    ) -> Result<(SystemBodies, RemoteStatus)> {
        let Some(key) = map_key(source, id64, name) else { bail!("Spansh needs the system's id64") };
        // A successful answer with no bodies means the site has no record.
        let answered = |b: SystemBodies, fetched: i64| {
            let missing = b.bodies.is_empty();
            (b, RemoteStatus { source, ok: true, missing, error: None, fetched_at: Some(iso_from_unix(fetched)) })
        };
        let cached = self.cached(source, &key);
        if let Some((fetched, body)) = &cached {
            if !refresh && now() - fetched < FRESH.as_secs() as i64 {
                return Ok(answered(parse_map(source, body)?, *fetched));
            }
        }
        match self.fetch_map(source, id64, name).await {
            Ok(body) => {
                let b = parse_map(source, &body)?;
                self.store(source, &key, &body);
                Ok(answered(b, now()))
            }
            Err(e) if e.is::<NotFound>() => Ok(answered(no_bodies(source, name), now())),
            Err(e) => match cached {
                Some((fetched, body)) => {
                    let b = parse_map(source, &body)?;
                    let error = format!("{e:#}; showing the copy from {}", iso_from_unix(fetched));
                    let status = RemoteStatus {
                        source,
                        ok: false,
                        missing: false,
                        error: Some(error),
                        fetched_at: Some(iso_from_unix(fetched)),
                    };
                    Ok((b, status))
                }
                None => Err(e),
            },
        }
    }

    /// The answer as it's cached: Spansh's dump slimmed, EDSM's two answers together.
    async fn fetch_map(&self, source: Source, id64: Option<u64>, name: &str) -> Result<String> {
        match source {
            Source::Spansh => {
                let id64 = id64.ok_or_else(|| anyhow!("Spansh needs the system's id64"))?;
                let raw = self.get("Spansh", &orrery::spansh::url(id64)).await?;
                orrery::spansh::slim(&raw)
            }
            Source::Edsm => {
                let [bodies, stations] = orrery::edsm::urls(id64, name);
                let body = EdsmMapBody { bodies: self.get("EDSM", &bodies).await?, stations: self.get("EDSM", &stations).await? };
                Ok(serde_json::to_string(&body)?)
            }
            Source::Journal => bail!("not an online source"),
        }
    }

    /// Notes EDSM's body for each station, and its coordinates where Spansh
    /// has none for a surface station. Only a help, so a failure is logged
    /// and otherwise ignored.
    async fn link_stations(&self, bodies: &mut SystemBodies, id64: Option<u64>, name: &str, refresh: bool) {
        let key = stations_key(id64, name);
        let cached = self.cached(Source::Edsm, &key);
        let fresh = cached.as_ref().filter(|(fetched, _)| !refresh && now() - fetched < FRESH.as_secs() as i64);
        let body = match fresh {
            Some((_, body)) => body.clone(),
            None => match self.get("EDSM", &orrery::edsm::urls(id64, name)[1]).await {
                Ok(body) => {
                    self.store(Source::Edsm, &key, &body);
                    body
                }
                Err(e) => {
                    eprintln!("EDSM station list for the system map: {e:#}");
                    match cached {
                        Some((_, body)) => body,
                        None => return,
                    }
                }
            },
        };
        match orrery::edsm::station_bodies(&body) {
            Ok(links) => orrery::apply_edsm_links(bodies, &links),
            Err(e) => eprintln!("EDSM station list for the system map: {e:#}"),
        }
        match orrery::edsm::station_coords(&body) {
            Ok(coords) => orrery::apply_edsm_coords(bodies, &coords),
            Err(e) => eprintln!("EDSM station coordinates for the system map: {e:#}"),
        }
    }
}

/// What the system map's lookup found: the first good answer (or a stale
/// copy), and how each site went.
pub struct MapLookup {
    pub bodies: Option<SystemBodies>,
    pub remote: Vec<RemoteStatus>,
}

/// EDSM's bodies and stations answers, cached together.
#[derive(Serialize, Deserialize)]
struct EdsmMapBody {
    bodies: String,
    stations: String,
}

fn parse_map(source: Source, body: &str) -> Result<SystemBodies> {
    match source {
        Source::Spansh => orrery::spansh::parse(body),
        Source::Edsm => {
            let b: EdsmMapBody = serde_json::from_str(body).context("damaged EDSM cache entry")?;
            orrery::edsm::parse(&b.bodies, &b.stations)
        }
        Source::Journal => bail!("not an online source"),
    }
}

/// The cache key for a site's bodies answer (Spansh needs the id64).
/// Spansh's is `bodies2:`: its dump is cached slimmed, and copies slimmed
/// before surface stations kept their coordinates are under `bodies:`.
fn map_key(source: Source, id64: Option<u64>, name: &str) -> Option<String> {
    match id64 {
        Some(id) if source == Source::Spansh => Some(format!("bodies2:{id}")),
        Some(id) => Some(format!("bodies:{id}")),
        None if source == Source::Spansh => None,
        None => Some(format!("bodies:name:{}", name.to_lowercase())),
    }
}

/// The cache key for EDSM's station list, kept for the system map's links.
fn stations_key(id64: Option<u64>, name: &str) -> String {
    match id64 {
        Some(id) => format!("map-stations:{id}"),
        None => format!("map-stations:name:{}", name.to_lowercase()),
    }
}

/// A site's answer for a system it has no record of.
fn no_bodies(source: Source, name: &str) -> SystemBodies {
    SystemBodies {
        source,
        as_of: None,
        approximate: source == Source::Edsm,
        system_name: name.to_string(),
        bodies: vec![],
        stations: vec![],
    }
}

/// The site has no record of the system.
#[derive(Debug)]
struct NotFound;

impl std::fmt::Display for NotFound {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("no record of this system")
    }
}

impl std::error::Error for NotFound {}

/// The three EDSM answers, cached together as one JSON object.
#[derive(Serialize, Deserialize)]
struct EdsmBody {
    system: String,
    factions: String,
    stations: String,
}

fn parse(source: Source, body: &str) -> Result<SystemDetails> {
    match source {
        Source::Spansh => details::spansh::parse(body),
        Source::Edsm => {
            let b: EdsmBody = serde_json::from_str(body).context("damaged EDSM cache entry")?;
            details::edsm::parse(&b.system, &b.factions, &b.stations)
        }
        Source::Journal => bail!("not an online source"),
    }
}

fn source_key(source: Source) -> &'static str {
    match source {
        Source::Spansh => "spansh",
        Source::Edsm => "edsm",
        Source::Journal => "journal",
    }
}

fn open_cache(path: &Path) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let db = Connection::open(path)?;
    db.execute_batch(
        "PRAGMA journal_mode = WAL;
         CREATE TABLE IF NOT EXISTS remote (
             source TEXT NOT NULL,
             key TEXT NOT NULL,
             fetched_at INTEGER NOT NULL,
             body TEXT NOT NULL,
             PRIMARY KEY (source, key)
         );",
    )?;
    db.execute("DELETE FROM remote WHERE fetched_at < ?1", [now() - KEEP_DAYS * 86_400])?;
    Ok(db)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_round_trip_and_pruning() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("cache.sqlite");
        let online = Online::new(&path);
        assert!(online.cached(Source::Spansh, "1").is_none());
        online.store(Source::Spansh, "1", "{}");
        let (fetched, body) = online.cached(Source::Spansh, "1").unwrap();
        assert_eq!(body, "{}");
        assert!(now() - fetched < 5);
        assert!(online.cached(Source::Edsm, "1").is_none(), "sources don't share entries");

        // Entries past KEEP_DAYS go at the next start.
        online
            .cache
            .as_ref()
            .unwrap()
            .lock()
            .unwrap()
            .execute("UPDATE remote SET fetched_at = 0", [])
            .unwrap();
        drop(online);
        assert!(Online::new(&path).cached(Source::Spansh, "1").is_none());
    }

    #[test]
    fn edsm_cache_entries_parse() {
        let body = serde_json::to_string(&EdsmBody { system: "[]".into(), factions: "[]".into(), stations: "[]".into() }).unwrap();
        assert_eq!(parse(Source::Edsm, &body).unwrap(), SystemDetails::default());
        assert!(parse(Source::Edsm, "garbage").is_err());
    }

    const SINGLE: &str = include_str!("../../../crates/galaxy-core/src/orrery/fixtures/single.json");

    #[test]
    fn map_off_makes_no_requests() {
        let dir = tempfile::tempdir().unwrap();
        let online = Online::new(&dir.path().join("c.sqlite"));
        let m = tauri::async_runtime::block_on(online.system_map(OnlineSource::Off, Some(1), "x", false, false));
        assert!(m.bodies.is_none() && m.remote.is_empty());
    }

    #[test]
    fn map_served_from_fresh_cache() {
        let dir = tempfile::tempdir().unwrap();
        let online = Online::new(&dir.path().join("c.sqlite"));
        let body = galaxy_core::orrery::spansh::slim(SINGLE).unwrap();
        online.store(Source::Spansh, "bodies2:634010113794", &body);
        online.store(Source::Edsm, "map-stations:634010113794", "{}");
        let m = tauri::async_runtime::block_on(online.system_map(
            OnlineSource::Spansh,
            Some(634010113794),
            "Pyramio XY-A c2",
            false,
            false,
        ));
        assert_eq!(m.bodies.unwrap().bodies.len(), 1);
        assert!(m.remote[0].ok && !m.remote[0].missing);
    }

    #[test]
    fn map_offline_serves_any_cached_copy() {
        let dir = tempfile::tempdir().unwrap();
        let online = Online::new(&dir.path().join("c.sqlite"));
        let body = galaxy_core::orrery::spansh::slim(SINGLE).unwrap();
        online.store(Source::Spansh, "bodies2:999999999999", &body);
        // Older than FRESH: an online lookup would ask again.
        online.cache.as_ref().unwrap().lock().unwrap().execute("UPDATE remote SET fetched_at = 1", []).unwrap();
        let m = tauri::async_runtime::block_on(online.system_map(OnlineSource::Spansh, Some(999999999999), "x", false, true));
        assert_eq!(m.bodies.unwrap().bodies.len(), 1, "orbits don't go stale");
        let none = tauri::async_runtime::block_on(online.system_map(OnlineSource::Spansh, Some(1), "y", false, true));
        assert!(none.bodies.is_none());
    }

    /// A stand-in for the sites on localhost: each request is answered by
    /// the first route whose prefix matches its path (404 otherwise).
    fn serve(routes: Vec<(&'static str, u16, String)>) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut s) = stream else { continue };
                let mut buf = [0u8; 8192];
                let n = s.read(&mut buf).unwrap_or(0);
                let request = String::from_utf8_lossy(&buf[..n]).to_string();
                let path = request.split_whitespace().nth(1).unwrap_or("").to_string();
                let (status, body) = routes
                    .iter()
                    .find(|(prefix, ..)| path.starts_with(prefix))
                    .map(|(_, status, body)| (*status, body.clone()))
                    .unwrap_or((404, String::new()));
                let reply = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = s.write_all(reply.as_bytes());
            }
        });
        format!("http://{addr}")
    }

    const SOL: &str = include_str!("../../../crates/galaxy-core/src/orrery/fixtures/sol.json");
    const EDSM_BODIES: &str = r#"{"id":1,"id64":634010113794,"name":"Pyramio XY-A c2","bodies":[{"bodyId":0,"name":"Pyramio XY-A c2","type":"Star","subType":"M (Red dwarf) Star","isMainStar":true,"distanceToArrival":0,"updateTime":"2026-11-28 10:52:12"},{"bodyId":1,"name":"Pyramio XY-A c2 1","type":"Planet","subType":"Icy body","parents":[{"Star":0}],"distanceToArrival":120,"semiMajorAxis":0.24,"orbitalPeriod":40.0,"orbitalEccentricity":0.01,"updateTime":"2026-11-28 10:52:12"}]}"#;

    #[test]
    fn map_falls_back_to_edsm_when_spansh_has_no_record() {
        let base = serve(vec![
            ("/api/dump/", 404, r#"{"error":"Could not find record"}"#.into()),
            ("/api-system-v1/bodies", 200, EDSM_BODIES.into()),
            ("/api-system-v1/stations", 200, "{}".into()),
        ]);
        let dir = tempfile::tempdir().unwrap();
        let online = Online::with_base(&dir.path().join("c.sqlite"), &base);
        let m = tauri::async_runtime::block_on(online.system_map(OnlineSource::Spansh, Some(634010113794), "Pyramio XY-A c2", false, false));
        let b = m.bodies.unwrap();
        assert_eq!((b.source, b.approximate, b.bodies.len()), (Source::Edsm, true, 2));
        assert!(m.remote[0].source == Source::Spansh && m.remote[0].ok && m.remote[0].missing);
        assert!(m.remote[1].source == Source::Edsm && m.remote[1].ok && !m.remote[1].missing);
    }

    #[test]
    fn map_prefers_a_stale_exact_copy_to_a_fresh_approximate_answer() {
        let base = serve(vec![
            ("/api/dump/", 503, "<html>down</html>".into()),
            ("/api-system-v1/bodies", 200, EDSM_BODIES.into()),
            ("/api-system-v1/stations", 200, "{}".into()),
        ]);
        let dir = tempfile::tempdir().unwrap();
        let online = Online::with_base(&dir.path().join("c.sqlite"), &base);
        online.store(Source::Spansh, "bodies2:634010113794", &galaxy_core::orrery::spansh::slim(SINGLE).unwrap());
        online.cache.as_ref().unwrap().lock().unwrap().execute("UPDATE remote SET fetched_at = 1", []).unwrap();
        let m = tauri::async_runtime::block_on(online.system_map(OnlineSource::Spansh, Some(634010113794), "Pyramio XY-A c2", false, false));
        let b = m.bodies.unwrap();
        assert_eq!((b.source, b.approximate), (Source::Spansh, false), "orbits don't go stale; EDSM's are approximate");
        assert!(!m.remote[0].ok && m.remote[0].error.as_deref().unwrap_or("").contains("showing the copy"));
    }

    #[test]
    fn map_links_spansh_stations_with_edsm() {
        let stations = r#"{"name":"Sol","stations":[{"name":"Daedalus","type":"Orbis Starport","marketId":128016384,"body":{"id":7497,"name":"Earth"},"distanceToArrival":507}]}"#;
        let base = serve(vec![("/api/dump/", 200, SOL.into()), ("/api-system-v1/stations", 200, stations.into())]);
        let dir = tempfile::tempdir().unwrap();
        let online = Online::with_base(&dir.path().join("c.sqlite"), &base);
        let m = tauri::async_runtime::block_on(online.system_map(OnlineSource::Spansh, Some(10477373803), "Sol", false, false));
        let b = m.bodies.unwrap();
        let daedalus = b.stations.iter().find(|s| s.name == "Daedalus").unwrap();
        assert_eq!(daedalus.edsm_body.as_deref(), Some("Earth"));
        assert!(online.cached(Source::Edsm, "map-stations:10477373803").is_some(), "kept for the offline updates");
    }

    #[test]
    fn map_ignores_copies_cached_before_coordinates() {
        let dir = tempfile::tempdir().unwrap();
        let online = Online::new(&dir.path().join("c.sqlite"));
        // The old key: slimmed before stations kept their coordinates.
        online.store(Source::Spansh, "bodies:634010113794", &galaxy_core::orrery::spansh::slim(SINGLE).unwrap());
        let m = tauri::async_runtime::block_on(online.system_map(OnlineSource::Spansh, Some(634010113794), "Pyramio XY-A c2", false, true));
        assert!(m.bodies.is_none());
    }

    #[test]
    fn map_fills_spansh_gaps_with_edsm_coordinates() {
        let mut sol: serde_json::Value = serde_json::from_str(SOL).unwrap();
        for body in sol["system"]["bodies"].as_array_mut().unwrap() {
            for st in body.get_mut("stations").and_then(|s| s.as_array_mut()).into_iter().flatten() {
                if st["name"] == "Walz Depot" {
                    let o = st.as_object_mut().unwrap();
                    o.remove("latitude");
                    o.remove("longitude");
                }
            }
        }
        let stations = r#"{"name":"Sol","stations":[{"name":"Walz Depot","type":"Planetary Outpost","marketId":3534389760,"body":{"id":11236,"name":"Mercury","latitude":-50.5,"longitude":-41.7},"distanceToArrival":173}]}"#;
        let base = serve(vec![("/api/dump/", 200, sol.to_string()), ("/api-system-v1/stations", 200, stations.into())]);
        let dir = tempfile::tempdir().unwrap();
        let online = Online::with_base(&dir.path().join("c.sqlite"), &base);
        let m = tauri::async_runtime::block_on(online.system_map(OnlineSource::Spansh, Some(10477373803), "Sol", false, false));
        let b = m.bodies.unwrap();
        let coords = |name: &str| b.stations.iter().find(|s| s.name == name).unwrap().coords;
        assert_eq!(coords("Walz Depot"), Some((-50.5, -41.7)), "EDSM fills the gap");
        assert_eq!(coords("Ehrlich City"), Some((-53.810902, -123.199539)), "Spansh's stand");
        // The offline update fills the same gap from the cached station list.
        let offline = tauri::async_runtime::block_on(online.system_map(OnlineSource::Spansh, Some(10477373803), "Sol", false, true));
        let walz = offline.bodies.unwrap().stations.into_iter().find(|s| s.name == "Walz Depot").unwrap();
        assert_eq!(walz.coords, Some((-50.5, -41.7)));
    }

    #[test]
    fn map_cache_keys_dont_collide_with_details() {
        let dir = tempfile::tempdir().unwrap();
        let online = Online::new(&dir.path().join("c.sqlite"));
        online.store(Source::Spansh, "7", r#"{"record":{"id64":7,"name":"X"}}"#);
        assert!(online.cached(Source::Spansh, "bodies:7").is_none());
        assert!(online.cached(Source::Spansh, "bodies2:7").is_none());
    }

    #[test]
    fn off_makes_no_requests() {
        let dir = tempfile::tempdir().unwrap();
        let online = Online::new(&dir.path().join("c.sqlite"));
        let d = tauri::async_runtime::block_on(online.lookup(OnlineSource::Off, Some(1), "x", false));
        assert_eq!(d, SystemDetails::default());
    }

    #[test]
    fn fresh_cache_is_served_without_a_request() {
        let dir = tempfile::tempdir().unwrap();
        let online = Online::new(&dir.path().join("c.sqlite"));
        let body = r#"{"record":{"id64":7,"name":"Cached","population":5,"updated_at":"2026-11-08T00:00:00Z"}}"#;
        online.store(Source::Spansh, "7", body);
        let d = tauri::async_runtime::block_on(online.lookup(OnlineSource::Spansh, Some(7), "Cached", false));
        assert_eq!(d.overview.unwrap().population, Some(5));
        assert_eq!(d.remote.len(), 1);
        assert!(d.remote[0].ok && !d.remote[0].missing);
    }

    #[test]
    fn an_empty_cached_answer_is_missing_and_falls_through() {
        let dir = tempfile::tempdir().unwrap();
        let online = Online::new(&dir.path().join("c.sqlite"));
        let empty = serde_json::to_string(&EdsmBody { system: "[]".into(), factions: "[]".into(), stations: "[]".into() }).unwrap();
        online.store(Source::Edsm, "7", &empty);
        let body = r#"{"record":{"id64":7,"name":"Cached","population":5,"updated_at":"2026-11-08T00:00:00Z"}}"#;
        online.store(Source::Spansh, "7", body);
        let d = tauri::async_runtime::block_on(online.lookup(OnlineSource::Edsm, Some(7), "Cached", false));
        assert!(d.remote[0].missing, "EDSM has no record");
        assert_eq!(d.remote[1].source, Source::Spansh);
        assert_eq!(d.overview.unwrap().population, Some(5), "answered by the other site");
    }
}
