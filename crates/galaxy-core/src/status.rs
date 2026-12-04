//! The commander's position on a body, from the game's `Status.json`.
//!
//! The game rewrites `Status.json`, in the journal folder, whenever the
//! ship's status changes. Near a body (orbital cruise, glide, flight,
//! landed, in the SRV or on foot) it carries `Latitude`, `Longitude`,
//! `Altitude` (m), `Heading` (degrees), `BodyName` and `PlanetRadius` (m).
//! It doesn't say which system: [`place`] takes that from the journal's
//! current commander, whose file it is.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use crate::journal::CommanderTrack;

/// The file's name in the journal folder.
pub const STATUS_FILE: &str = "Status.json";

/// `Flags` bit: landed on a body, in the ship.
const FLAG_LANDED: u64 = 1 << 1;
/// `Flags` bit: driving the SRV.
const FLAG_IN_SRV: u64 = 1 << 26;
/// `Flags2` bit: on foot.
const FLAG2_ON_FOOT: u64 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SurfaceState {
    Landed,
    Srv,
    Foot,
    Flying,
}

/// Where the commander is on or over a body.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusPosition {
    pub timestamp: String,
    /// The body's full name, as the game gives it ("Mercury", "Colonia 2 a").
    pub body: String,
    pub latitude: f64,
    pub longitude: f64,
    pub altitude_m: f64,
    pub heading: Option<f64>,
    pub planet_radius_m: Option<f64>,
    pub state: SurfaceState,
}

/// A position with whose it is and the system it's in.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommanderSurface {
    pub fid: String,
    pub name: String,
    #[serde(serialize_with = "crate::serialize_id64")]
    pub id64: Option<u64>,
    pub system: String,
    /// False once the game has shut down since the position was written:
    /// it's where they were last seen.
    pub live: bool,
    pub position: StatusPosition,
}

#[derive(Deserialize)]
struct Raw {
    timestamp: Option<String>,
    #[serde(rename = "Flags")]
    flags: Option<u64>,
    #[serde(rename = "Flags2")]
    flags2: Option<u64>,
    #[serde(rename = "Latitude")]
    latitude: Option<f64>,
    #[serde(rename = "Longitude")]
    longitude: Option<f64>,
    #[serde(rename = "Altitude")]
    altitude: Option<f64>,
    #[serde(rename = "Heading")]
    heading: Option<f64>,
    #[serde(rename = "BodyName")]
    body_name: Option<String>,
    #[serde(rename = "PlanetRadius")]
    planet_radius: Option<f64>,
}

/// Parses `Status.json`. An error means the file isn't a whole JSON
/// object (the game was writing it): keep what was read before. `None`
/// means the commander isn't near a body. The `HasLatLong` flag isn't
/// required: on foot the game may leave the ship's flags clear while still
/// giving coordinates.
pub fn parse(json: &str) -> Result<Option<StatusPosition>> {
    let raw: Raw = serde_json::from_str(json).context("Status.json isn't whole")?;
    let (Some(latitude), Some(longitude), Some(body)) = (raw.latitude, raw.longitude, raw.body_name) else {
        return Ok(None);
    };
    let (flags, flags2) = (raw.flags.unwrap_or(0), raw.flags2.unwrap_or(0));
    let state = if flags2 & FLAG2_ON_FOOT != 0 {
        SurfaceState::Foot
    } else if flags & FLAG_IN_SRV != 0 {
        SurfaceState::Srv
    } else if flags & FLAG_LANDED != 0 {
        SurfaceState::Landed
    } else {
        SurfaceState::Flying
    };
    Ok(Some(StatusPosition {
        timestamp: raw.timestamp.unwrap_or_default(),
        body,
        latitude,
        longitude,
        altitude_m: raw.altitude.unwrap_or(0.0),
        heading: raw.heading,
        planet_radius_m: raw.planet_radius,
        state,
    }))
}

/// Gives a position to `track` (the commander playing) and their latest
/// arrival's system. `None` when they have no arrival, or have arrived
/// somewhere since the position was written. `shutdown` is the journal's
/// latest `Shutdown`; one after the position makes it "last seen".
pub fn place(position: StatusPosition, track: &CommanderTrack, shutdown: Option<&str>) -> Option<CommanderSurface> {
    let arrival = track.jumps.last()?;
    if arrival.timestamp.as_str() > position.timestamp.as_str() {
        return None;
    }
    Some(CommanderSurface {
        fid: track.fid.clone(),
        name: track.name.clone(),
        id64: arrival.id64,
        system: arrival.system.clone(),
        live: shutdown.is_none_or(|s| s <= position.timestamp.as_str()),
        position,
    })
}

/// Whether two answers look the same on the map: everything but the
/// timestamp, which moves each time the game rewrites the file (fuel, pips,
/// focus) although nothing shown has.
pub fn same_shown(a: Option<&CommanderSurface>, b: Option<&CommanderSurface>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => {
            let (p, q) = (&a.position, &b.position);
            (&a.fid, &a.name, a.id64, &a.system, a.live) == (&b.fid, &b.name, b.id64, &b.system, b.live)
                && (&p.body, p.latitude, p.longitude, p.altitude_m, p.heading, p.planet_radius_m, p.state)
                    == (&q.body, q.latitude, q.longitude, q.altitude_m, q.heading, q.planet_radius_m, q.state)
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::journal::{CommanderTrack, Jump};

    const LANDED: &str = r#"{ "timestamp":"2026-12-03T18:42:10Z", "event":"Status", "Flags":18874382, "Flags2":0, "Latitude":-50.540871, "Longitude":-41.765411, "Heading":213, "Altitude":0, "BodyName":"Mercury", "PlanetRadius":2439700.0 }"#;
    const SRV: &str = r#"{ "timestamp":"2026-12-03T18:43:00Z", "event":"Status", "Flags":69206016, "Flags2":0, "Latitude":-50.5, "Longitude":-41.7, "Heading":90, "Altitude":0, "BodyName":"Mercury", "PlanetRadius":2439700.0 }"#;
    const FOOT: &str = r#"{ "timestamp":"2026-12-03T18:44:00Z", "event":"Status", "Flags":0, "Flags2":17, "Latitude":-50.5, "Longitude":-41.7, "Heading":10, "BodyName":"Mercury", "PlanetRadius":2439700.0 }"#;
    const FLYING: &str = r#"{ "timestamp":"2026-12-03T18:45:00Z", "event":"Status", "Flags":18874368, "Flags2":0, "Latitude":-49.0, "Longitude":-40.0, "Heading":180, "Altitude":12000, "BodyName":"Mercury", "PlanetRadius":2439700.0 }"#;
    const IN_SPACE: &str = r#"{ "timestamp":"2026-12-03T18:46:00Z", "event":"Status", "Flags":16777216, "Flags2":0 }"#;

    #[test]
    fn states_from_flags() {
        let p = parse(LANDED).unwrap().unwrap();
        assert_eq!(
            (p.state, p.body.as_str(), p.latitude, p.heading, p.planet_radius_m),
            (SurfaceState::Landed, "Mercury", -50.540871, Some(213.0), Some(2439700.0))
        );
        assert_eq!(parse(SRV).unwrap().unwrap().state, SurfaceState::Srv);
        let foot = parse(FOOT).unwrap().unwrap();
        assert_eq!((foot.state, foot.altitude_m), (SurfaceState::Foot, 0.0));
        let flying = parse(FLYING).unwrap().unwrap();
        assert_eq!((flying.state, flying.altitude_m), (SurfaceState::Flying, 12000.0));
    }

    #[test]
    fn no_position_away_from_a_body() {
        assert_eq!(parse(IN_SPACE).unwrap(), None);
    }

    #[test]
    fn read_errors_on_partial_files() {
        assert!(parse("").is_err());
        assert!(parse(r#"{ "timestamp":"2026-12-03T18:4"#).is_err());
    }

    fn track(jumps: &[(&str, &str, u64)]) -> CommanderTrack {
        let jumps = jumps
            .iter()
            .map(|(t, system, id64)| Jump {
                timestamp: (*t).into(),
                kind: "FSDJump".into(),
                system: (*system).into(),
                id64: Some(*id64),
                pos: [0.0; 3],
            })
            .collect();
        let mut t = CommanderTrack::default();
        (t.fid, t.name, t.jumps) = ("F1".into(), "Test".into(), jumps);
        t
    }

    #[test]
    fn placed_with_the_current_commanders_system() {
        let sol = track(&[("2026-12-03T18:00:00Z", "Sol", 10477373803)]);
        let p = || parse(LANDED).unwrap().unwrap();
        let s = place(p(), &sol, None).unwrap();
        assert_eq!((s.id64, s.system.as_str(), s.live, s.fid.as_str()), (Some(10477373803), "Sol", true, "F1"));
        assert!(!place(p(), &sol, Some("2026-12-03T19:00:00Z")).unwrap().live, "the game closed since");
        assert!(place(p(), &sol, Some("2026-12-03T17:00:00Z")).unwrap().live);
    }

    #[test]
    fn dropped_after_a_newer_arrival() {
        let p = || parse(LANDED).unwrap().unwrap();
        let jumped = track(&[("2026-12-03T18:00:00Z", "Sol", 10477373803), ("2026-12-03T18:50:00Z", "Colonia", 3238296097059)]);
        assert_eq!(place(p(), &jumped, None), None);
        assert_eq!(place(p(), &track(&[]), None), None);
    }

    #[test]
    fn only_what_the_map_shows_counts_as_a_change() {
        let sol = track(&[("2026-12-03T18:00:00Z", "Sol", 10477373803)]);
        let at = |json: &str| place(parse(json).unwrap().unwrap(), &sol, None).unwrap();
        let landed = at(LANDED);
        // The game rewrites the file for fuel, pips or focus: only the timestamp moves.
        let rewritten = at(&LANDED.replace("18:42:10", "18:42:11"));
        assert!(same_shown(Some(&landed), Some(&rewritten)));
        let moved = at(&LANDED.replace("-50.540871", "-50.540900"));
        assert!(!same_shown(Some(&landed), Some(&moved)));
        assert!(!same_shown(Some(&landed), Some(&at(SRV))));
        assert!(!same_shown(Some(&landed), None));
        assert!(same_shown(None, None));
        let mut closed = landed.clone();
        closed.live = false;
        assert!(!same_shown(Some(&landed), Some(&closed)), "last seen is shown");
    }

    #[test]
    fn serialises_for_the_web_view() {
        let sol = track(&[("2026-12-03T18:00:00Z", "Sol", 10477373803)]);
        let s = place(parse(FLYING).unwrap().unwrap(), &sol, None).unwrap();
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["id64"], "10477373803");
        assert_eq!(json["position"]["state"], "flying");
        assert_eq!(json["position"]["altitudeM"], 12000.0);
        assert_eq!(json["position"]["planetRadiusM"], 2439700.0);
    }
}
