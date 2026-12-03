//! Bodies and stations from EDSM: `api-system-v1/bodies` and
//! `api-system-v1/stations`. EDSM has the orbital elements except where
//! along its orbit each body is (no mean anomaly, no ascending node), so its
//! answers are approximate: bodies sit at periapsis, whatever the time, with
//! the node at 0°.
//! It lists no barycentres, though `parents` still names them. Its station
//! list does say which body a station belongs to, by name, which the map
//! uses to settle close calls (see `orrery::build`).
//!
//! EDSM answers `[]` or `{}` for systems it doesn't know.

use std::collections::BTreeMap;

use anyhow::Result;
use serde::Deserialize;

use super::{Body, BodyKind, Orbit, Ring, StationRec, SystemBodies, KM_PER_LS, KM_PER_SOLAR_RADIUS, LS_PER_AU};
use crate::details::edsm::{lenient, object};
use crate::details::{clean, iso_from_unix, pad_for_kind, station_kind, unix_from_iso, url_encode, Source};

const BASE: &str = "https://www.edsm.net";

/// The bodies and stations request URLs, by id64 when known, else by name.
pub fn urls(id64: Option<u64>, name: &str) -> [String; 2] {
    let q = match id64 {
        Some(id) => format!("systemId64={id}"),
        None => format!("systemName={}", url_encode(name)),
    };
    [format!("{BASE}/api-system-v1/bodies?{q}"), format!("{BASE}/api-system-v1/stations?{q}")]
}

#[derive(Deserialize, Default)]
struct BodiesResponse {
    name: Option<String>,
    #[serde(default)]
    bodies: Vec<EdsmBody>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EdsmBody {
    body_id: Option<u32>,
    #[serde(default)]
    name: String,
    #[serde(rename = "type")]
    kind: Option<String>,
    sub_type: Option<String>,
    parents: Option<Vec<BTreeMap<String, u32>>>,
    distance_to_arrival: Option<f64>,
    is_main_star: Option<bool>,
    solar_radius: Option<f64>,
    radius: Option<f64>,
    axial_tilt: Option<f64>,
    orbital_period: Option<f64>,
    semi_major_axis: Option<f64>,
    orbital_eccentricity: Option<f64>,
    orbital_inclination: Option<f64>,
    arg_of_periapsis: Option<f64>,
    #[serde(default)]
    rings: Option<Vec<EdsmRing>>,
    #[serde(default)]
    belts: Option<Vec<EdsmRing>>,
    is_landable: Option<bool>,
    update_time: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EdsmRing {
    #[serde(default)]
    name: String,
    #[serde(rename = "type")]
    kind: Option<String>,
    /// Kilometres.
    #[serde(default)]
    inner_radius: f64,
    #[serde(default)]
    outer_radius: f64,
}

#[derive(Deserialize, Default)]
struct StationsResponse {
    name: Option<String>,
    #[serde(default)]
    stations: Vec<EdsmStation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EdsmStation {
    name: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    market_id: Option<u64>,
    distance_to_arrival: Option<f64>,
    #[serde(default, deserialize_with = "lenient")]
    body: Option<StationBody>,
    #[serde(default, deserialize_with = "lenient")]
    update_time: Option<UpdateTime>,
}

#[derive(Deserialize)]
struct StationBody {
    name: Option<String>,
    /// Given for orbital stations too, where they mean nothing usable.
    latitude: Option<f64>,
    longitude: Option<f64>,
}

/// Where EDSM says a surface station stands.
#[derive(Debug, Clone, PartialEq)]
pub struct StationCoords {
    pub name: String,
    pub market_id: Option<u64>,
    pub latitude: f64,
    pub longitude: f64,
}

#[derive(Deserialize)]
struct UpdateTime {
    information: Option<String>,
}

/// Unix seconds for EDSM's `2026-11-28 10:52:12` (UTC).
fn unix(s: Option<&str>) -> Option<f64> {
    s.and_then(unix_from_iso).map(|t| t as f64)
}

/// Whether a station stands on a body rather than orbits it, from EDSM's
/// type ("Planetary Construction Depot" and "Space Construction Depot" both
/// read "Construction site") and the readable kind.
fn on_surface(raw: Option<&str>, kind: Option<&str>) -> bool {
    raw.is_some_and(|r| r.to_ascii_lowercase().contains("planetary"))
        || matches!(kind, Some("Planetary port" | "Planetary outpost" | "Settlement"))
}

fn body(b: EdsmBody) -> Option<Body> {
    let body_id = b.body_id?;
    let updated = unix(b.update_time.as_deref());
    let orbit = match (b.semi_major_axis, b.orbital_period) {
        (Some(a), Some(p)) if p != 0.0 && a.is_finite() && p.is_finite() => Some(Orbit {
            a_ls: a * LS_PER_AU,
            e: b.orbital_eccentricity.unwrap_or(0.0),
            inclination: b.orbital_inclination.unwrap_or(0.0),
            node: 0.0,
            periapsis: b.arg_of_periapsis.unwrap_or(0.0),
            mean_anomaly: 0.0,
            epoch: updated.unwrap_or(0.0),
            period_s: p * 86_400.0,
            phase_known: false,
        }),
        _ => None,
    };
    let ring = |r: EdsmRing| Ring {
        name: r.name,
        kind: clean(r.kind.as_deref()),
        inner_ls: r.inner_radius / KM_PER_LS,
        outer_ls: r.outer_radius / KM_PER_LS,
    };
    Some(Body {
        body_id,
        kind: match b.kind.as_deref() {
            Some("Star") => BodyKind::Star,
            _ => BodyKind::Planet,
        },
        subtype: clean(b.sub_type.as_deref()),
        main_star: b.is_main_star.unwrap_or(false),
        parents: b.parents.unwrap_or_default().iter().filter_map(|p| p.values().next().copied()).collect(),
        radius_ls: b.solar_radius.map(|r| r * KM_PER_SOLAR_RADIUS).or(b.radius).map(|km| km / KM_PER_LS),
        axial_tilt: b.axial_tilt.filter(|t| t.is_finite()).unwrap_or(0.0),
        orbit,
        rings: b.rings.unwrap_or_default().into_iter().chain(b.belts.unwrap_or_default()).map(ring).collect(),
        landable: b.is_landable.unwrap_or(false),
        distance_ls: b.distance_to_arrival,
        distance_at: updated,
        name: b.name,
    })
}

/// Parses the two answers.
pub fn parse(bodies: &str, stations: &str) -> Result<SystemBodies> {
    let bod: BodiesResponse = object(bodies, "bodies")?;
    let sta: StationsResponse = object(stations, "stations")?;
    let bodies: Vec<Body> = bod.bodies.into_iter().filter_map(body).collect();
    let as_of = bodies.iter().filter_map(|b| b.distance_at).fold(None, |m: Option<f64>, t| Some(m.map_or(t, |m| m.max(t))));
    let by_name = |name: &str| bodies.iter().find(|b| b.name.eq_ignore_ascii_case(name)).map(|b| b.body_id);
    let stations = sta
        .stations
        .into_iter()
        .filter_map(|s| {
            let kind = s.kind.as_deref().and_then(station_kind);
            let at = s.body.as_ref().and_then(|b| b.latitude.zip(b.longitude));
            let edsm_body = s.body.and_then(|b| clean(b.name.as_deref()));
            let surface_body = if on_surface(s.kind.as_deref(), kind.as_deref()) {
                edsm_body.as_deref().and_then(by_name)
            } else {
                None
            };
            Some(StationRec {
                name: clean(s.name.as_deref())?,
                max_pad: pad_for_kind(kind.as_deref()),
                carrier: kind.as_deref() == Some("Fleet carrier"),
                coords: surface_body.and(at),
                surface_body,
                kind,
                market_id: s.market_id,
                distance_ls: s.distance_to_arrival,
                updated_at: unix(s.update_time.and_then(|u| u.information).as_deref()),
                edsm_body,
            })
        })
        .collect();
    Ok(SystemBodies {
        source: Source::Edsm,
        as_of: as_of.map(|t| iso_from_unix(t as i64)),
        approximate: true,
        system_name: bod.name.or(sta.name).unwrap_or_default(),
        bodies,
        stations,
    })
}

/// (station, body) names for the stations EDSM ties to a body.
pub fn station_bodies(stations: &str) -> Result<Vec<(String, String)>> {
    let sta: StationsResponse = object(stations, "stations")?;
    Ok(sta
        .stations
        .into_iter()
        .filter_map(|s| Some((clean(s.name.as_deref())?, clean(s.body?.name.as_deref())?)))
        .collect())
}

/// Where EDSM puts each surface station it lists coordinates for.
pub fn station_coords(stations: &str) -> Result<Vec<StationCoords>> {
    let sta: StationsResponse = object(stations, "stations")?;
    Ok(sta
        .stations
        .into_iter()
        .filter(|s| on_surface(s.kind.as_deref(), s.kind.as_deref().and_then(station_kind).as_deref()))
        .filter_map(|s| {
            let b = s.body?;
            Some(StationCoords { name: clean(s.name.as_deref())?, market_id: s.market_id, latitude: b.latitude?, longitude: b.longitude? })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::details::Source;

    // Trimmed from live answers (2026-12-01): api-system-v1/bodies for
    // HIP 49987 and api-system-v1/stations for Sol.
    const BODIES: &str = r#"{"id":374135,"id64":869521148275,"name":"HIP 49987","bodies":[{"id":3156993,"id64":72058463559076211,"bodyId":2,"name":"HIP 49987 A","type":"Star","subType":"F (White) Star","parents":[{"Null":1},{"Null":0}],"distanceToArrival":0,"isMainStar":true,"solarRadius":1.249175925233645,"axialTilt":null,"orbitalPeriod":836.761889082419,"semiMajorAxis":0.6736865442838151,"orbitalEccentricity":0.630257,"orbitalInclination":-31.400572,"argOfPeriapsis":143.794426,"updateTime":"2026-11-28 10:52:12"},{"id":137681,"id64":972778389033175411,"bodyId":27,"name":"HIP 49987 AB 1","type":"Planet","subType":"Class IV gas giant","parents":[{"Null":1},{"Null":0}],"distanceToArrival":2524,"radius":64487.108,"axialTilt":-1.620793,"orbitalPeriod":2372.314670571528,"semiMajorAxis":4.274766239005099,"orbitalEccentricity":5.8e-05,"orbitalInclination":-0.389287,"argOfPeriapsis":358.670398,"rings":[{"name":"HIP 49987 AB 1 A Ring","type":"Metal Rich","mass":349010000000,"innerRadius":100810,"outerRadius":146110}],"isLandable":false,"updateTime":"2026-11-26 03:18:14"},{"id":137755,"id64":1080864780090067315,"bodyId":30,"name":"HIP 49987 AB 1 a","type":"Planet","subType":"Rocky body","parents":[{"Planet":27},{"Null":1},{"Null":0}],"distanceToArrival":2519,"radius":1196.3175,"axialTilt":-0.252745,"orbitalPeriod":1.3384876289814815,"semiMajorAxis":0.005322051487946413,"orbitalEccentricity":3.3e-05,"orbitalInclination":0.039333,"argOfPeriapsis":0.254206,"isLandable":true,"updateTime":"2026-11-26 03:18:14"},{"id":3157017,"id64":108087260578040179,"bodyId":3,"name":"HIP 49987 B","type":"Star","subType":"K (Yellow-Orange) Star","parents":[{"Null":1},{"Null":0}],"distanceToArrival":1507,"isMainStar":false,"solarRadius":0.728301964054637,"axialTilt":null,"orbitalPeriod":836.761889082419,"semiMajorAxis":1.4558892716178213,"orbitalEccentricity":0.630257,"orbitalInclination":-31.400572,"argOfPeriapsis":323.79442,"belts":[{"name":"HIP 49987 B A Belt","type":"Metal Rich","mass":75050000000000,"innerRadius":925010,"outerRadius":2014700}],"updateTime":"2026-11-25 03:17:03"}]}"#;
    const STATIONS: &str = r#"{"id":27,"id64":10477373803,"name":"Sol","stations":[{"id":375,"marketId":128016384,"type":"Orbis Starport","name":"Daedalus","body":{"id":7497,"name":"Earth","latitude":-82.8004,"longitude":-22.5624},"distanceToArrival":507,"updateTime":{"information":"2026-12-01 00:21:27","market":"2026-12-01 00:21:33"}},{"id":81728,"marketId":128977009,"type":"Mega ship","name":"Rescue Ship - Li Qing Jao","distanceToArrival":495.853502,"updateTime":{"information":"2021-03-25 06:24:50"}}]}"#;

    #[test]
    fn parses_bodies_as_approximate() {
        let s = parse(BODIES, STATIONS).unwrap();
        assert!(s.approximate && s.source == Source::Edsm);
        let a = s.bodies.iter().find(|b| b.name == "HIP 49987 A").unwrap();
        assert_eq!(a.parents, [1, 0], "Null parents kept as barycentre ids");
        let o = a.orbit.as_ref().unwrap();
        assert_eq!((o.node, o.mean_anomaly), (0.0, 0.0));
        assert!(s.bodies.iter().any(|b| !b.rings.is_empty()));
        let tree = super::super::kepler::Tree::new(&s.bodies);
        for b in &s.bodies {
            assert!(tree.position(b.body_id, 0.0).iter().all(|v| v.is_finite()));
        }
    }

    #[test]
    fn links_stations_by_body_name() {
        let links = station_bodies(STATIONS).unwrap();
        assert!(links.contains(&("Daedalus".into(), "Earth".into())));
        assert!(!links.iter().any(|(s, _)| s.starts_with("Rescue Ship")));
    }

    #[test]
    fn construction_sites_on_a_body_are_surface_stations() {
        let stations = r#"{"name":"HIP 49987","stations":[
            {"name":"Planetary Construction Site: X","type":"Planetary Construction Depot","marketId":1,"body":{"id":137755,"name":"HIP 49987 AB 1 a"},"distanceToArrival":2519},
            {"name":"Orbital Construction Site: Y","type":"Space Construction Depot","marketId":2,"body":{"id":137681,"name":"HIP 49987 AB 1"},"distanceToArrival":2524}]}"#;
        let s = parse(BODIES, stations).unwrap();
        assert_eq!(s.stations[0].surface_body, Some(30));
        assert_eq!(s.stations[1].surface_body, None);
    }

    #[test]
    fn surface_stations_get_edsm_coordinates_orbital_ones_dont() {
        let stations = r#"{"name":"HIP 49987","stations":[
            {"name":"Planetary Construction Site: X","type":"Planetary Construction Depot","marketId":1,"body":{"id":137755,"name":"HIP 49987 AB 1 a","latitude":12.5,"longitude":-170.25},"distanceToArrival":2519},
            {"name":"Orbital Construction Site: Y","type":"Space Construction Depot","marketId":2,"body":{"id":137681,"name":"HIP 49987 AB 1","latitude":-82.8,"longitude":-22.56},"distanceToArrival":2524}]}"#;
        let s = parse(BODIES, stations).unwrap();
        assert_eq!(s.stations[0].coords, Some((12.5, -170.25)));
        assert_eq!(s.stations[1].coords, None);
        let c = station_coords(stations).unwrap();
        assert_eq!(c.len(), 1);
        assert_eq!((c[0].market_id, c[0].latitude, c[0].longitude), (Some(1), 12.5, -170.25));
        assert!(station_coords(STATIONS).unwrap().is_empty(), "Daedalus is orbital");
    }

    #[test]
    fn unknown_systems_are_empty_not_errors() {
        let s = parse("[]", "{}").unwrap();
        assert!(s.bodies.is_empty() && s.stations.is_empty());
        assert!(parse("<html>", "[]").is_err());
    }
}
