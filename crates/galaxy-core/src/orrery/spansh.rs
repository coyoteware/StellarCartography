//! Bodies and stations from Spansh's per-system dump,
//! `https://spansh.co.uk/api/dump/{id64}`, which answers `{"system": {...}}`
//! in camelCase. The dump carries every body's orbital elements, with the
//! time its mean anomaly and its arrival distance were measured, and every
//! station; surface ports and settlements are nested under their body.
//! Market, outfitting and shipyard listings make busy systems 1-3 MB, so
//! [`slim`] keeps only what [`parse`] reads before anything is cached.

use std::collections::BTreeMap;

use anyhow::{Context, Result};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};

use super::{Body, BodyKind, Orbit, Ring, StationRec, SystemBodies, KM_PER_LS, KM_PER_SOLAR_RADIUS, LS_PER_AU};
use crate::details::{clean, max_pad, normalize_time, pad_for_kind, station_kind, unix_from_iso, Source};

pub fn url(id64: u64) -> String {
    format!("https://spansh.co.uk/api/dump/{id64}")
}

#[derive(Deserialize, Serialize)]
struct Dump {
    system: System,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct System {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id64: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    date: Option<String>,
    #[serde(default, deserialize_with = "lenient_vec")]
    bodies: Vec<RawBody>,
    #[serde(default, deserialize_with = "lenient_vec")]
    stations: Vec<RawStation>,
}

/// A list whose records that don't parse are left out: one odd record
/// shouldn't cost the whole system (a missing list, or `null`, is empty).
fn lenient_vec<'de, D: Deserializer<'de>, T: DeserializeOwned>(d: D) -> Result<Vec<T>, D::Error> {
    let items = Option::<Vec<serde_json::Value>>::deserialize(d)?.unwrap_or_default();
    Ok(items.into_iter().filter_map(|v| serde_json::from_value(v).ok()).collect())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RawBody {
    body_id: u32,
    #[serde(default)]
    name: String,
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sub_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    main_star: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parents: Option<Vec<BTreeMap<String, u32>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    semi_major_axis: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    orbital_eccentricity: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    orbital_inclination: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    arg_of_periapsis: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ascending_node: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mean_anomaly: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    orbital_period: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    axial_tilt: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    radius: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    solar_radius: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    is_landable: Option<bool>,
    #[serde(default, deserialize_with = "lenient_vec", skip_serializing_if = "Vec::is_empty")]
    rings: Vec<RawRing>,
    #[serde(default, deserialize_with = "lenient_vec", skip_serializing_if = "Vec::is_empty")]
    belts: Vec<RawRing>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    distance_to_arrival: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    timestamps: Option<Timestamps>,
    #[serde(default, deserialize_with = "lenient_vec", skip_serializing_if = "Vec::is_empty")]
    stations: Vec<RawStation>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Timestamps {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mean_anomaly: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    distance_to_arrival: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RawRing {
    #[serde(default)]
    name: String,
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    /// Metres.
    #[serde(default)]
    inner_radius: f64,
    #[serde(default)]
    outer_radius: f64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RawStation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    /// The MarketID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    distance_to_arrival: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    landing_pads: Option<Pads>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    update_time: Option<String>,
    /// Surface ports and settlements only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    latitude: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    longitude: Option<f64>,
}

#[derive(Deserialize, Serialize)]
struct Pads {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    large: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    medium: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    small: Option<u32>,
}

fn read(json: &str) -> Result<Dump> {
    serde_json::from_str(json).context("unexpected Spansh dump")
}

/// The dump with only the fields [`parse`] reads.
pub fn slim(json: &str) -> Result<String> {
    Ok(serde_json::to_string(&read(json)?)?)
}

fn unix(s: Option<&str>) -> Option<f64> {
    s.and_then(unix_from_iso).map(|t| t as f64)
}

fn ring(r: RawRing) -> Ring {
    Ring {
        name: r.name,
        kind: clean(r.kind.as_deref()),
        inner_ls: r.inner_radius / 1000.0 / KM_PER_LS,
        outer_ls: r.outer_radius / 1000.0 / KM_PER_LS,
    }
}

fn station(s: RawStation, surface_body: Option<u32>) -> Option<StationRec> {
    let kind = s.kind.as_deref().and_then(station_kind);
    let pads = s.landing_pads.as_ref();
    let max_pad = pads.and_then(|p| max_pad(p.large, p.medium, p.small)).or_else(|| pad_for_kind(kind.as_deref()));
    Some(StationRec {
        name: clean(s.name.as_deref())?,
        carrier: kind.as_deref() == Some("Fleet carrier"),
        kind,
        max_pad,
        market_id: s.id,
        distance_ls: s.distance_to_arrival,
        updated_at: unix(s.update_time.as_deref()),
        coords: surface_body.and(s.latitude.zip(s.longitude)),
        surface_body,
        edsm_body: None,
    })
}

fn body(b: RawBody, stations: &mut Vec<StationRec>) -> Body {
    let kind = match b.kind.as_deref() {
        Some("Star") => BodyKind::Star,
        Some("Barycentre") => BodyKind::Barycentre,
        _ => BodyKind::Planet,
    };
    let ts = b.timestamps.as_ref();
    let epoch = unix(ts.and_then(|t| t.mean_anomaly.as_deref()));
    // Scans from before the game reported the mean anomaly have the rest of
    // the orbit: drawn at periapsis, and marked approximate.
    let phase_known = epoch.is_some() && b.mean_anomaly.is_some();
    let orbit = match (b.semi_major_axis, b.orbital_period) {
        (Some(a), Some(p)) if p != 0.0 && a.is_finite() && p.is_finite() => Some(Orbit {
            a_ls: a * LS_PER_AU,
            e: b.orbital_eccentricity.unwrap_or(0.0),
            inclination: b.orbital_inclination.unwrap_or(0.0),
            node: b.ascending_node.unwrap_or(0.0),
            periapsis: b.arg_of_periapsis.unwrap_or(0.0),
            mean_anomaly: if phase_known { b.mean_anomaly.unwrap_or(0.0) } else { 0.0 },
            epoch: epoch.unwrap_or(0.0),
            period_s: p * 86_400.0,
            phase_known,
        }),
        _ => None,
    };
    let radius_km = b.solar_radius.map(|r| r * KM_PER_SOLAR_RADIUS).or(b.radius);
    stations.extend(b.stations.into_iter().filter_map(|s| station(s, Some(b.body_id))));
    Body {
        body_id: b.body_id,
        kind,
        subtype: clean(b.sub_type.as_deref()),
        main_star: b.main_star.unwrap_or(false),
        parents: b.parents.unwrap_or_default().iter().filter_map(|p| p.values().next().copied()).collect(),
        radius_ls: radius_km.map(|km| km / KM_PER_LS),
        axial_tilt: b.axial_tilt.filter(|t| t.is_finite()).unwrap_or(0.0),
        orbit,
        rings: b.rings.into_iter().chain(b.belts).map(ring).collect(),
        landable: b.is_landable.unwrap_or(false),
        distance_ls: b.distance_to_arrival,
        distance_at: unix(ts.and_then(|t| t.distance_to_arrival.as_deref())),
        name: b.name,
    }
}

/// Parses a dump (or a [`slim`] copy of one).
pub fn parse(json: &str) -> Result<SystemBodies> {
    let sys = read(json)?.system;
    let mut stations: Vec<StationRec> = Vec::new();
    let bodies = sys.bodies.into_iter().map(|b| body(b, &mut stations)).collect();
    stations.extend(sys.stations.into_iter().filter_map(|s| station(s, None)));
    Ok(SystemBodies {
        source: Source::Spansh,
        as_of: sys.date.as_deref().and_then(normalize_time),
        approximate: false,
        system_name: sys.name.unwrap_or_default(),
        bodies,
        stations,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orrery::BodyKind;

    #[test]
    fn parses_sol() {
        let s = parse(include_str!("fixtures/sol.json")).unwrap();
        assert_eq!(s.system_name, "Sol");
        let sol = s.bodies.iter().find(|b| b.name == "Sol").unwrap();
        assert!(sol.main_star && sol.orbit.is_none() && sol.kind == BodyKind::Star);
        assert!(!sol.rings.is_empty(), "the asteroid belt");
        let earth = s.bodies.iter().find(|b| b.name == "Earth").unwrap();
        let o = earth.orbit.as_ref().unwrap();
        assert!((o.a_ls - 499.0).abs() < 1.0);
        assert!((o.period_s / 86_400.0 - 365.256).abs() < 0.01);
        assert_eq!(earth.parents, [0]);
        let moon = s.bodies.iter().find(|b| b.name == "Moon").unwrap();
        assert_eq!(moon.parents, [3, 0]);
        let triton = s.bodies.iter().find(|b| b.name == "Triton").unwrap();
        assert!(triton.orbit.as_ref().unwrap().period_s < 0.0, "retrograde kept");
        assert!(s.stations.iter().any(|st| st.surface_body.is_some()));
        assert!(s.stations.iter().any(|st| st.surface_body.is_none() && st.distance_ls.is_some()));
    }

    #[test]
    fn parses_barycentres_and_single_star() {
        let s = parse(include_str!("fixtures/hip49987.json")).unwrap();
        assert!(s.bodies.iter().any(|b| b.kind == BodyKind::Barycentre && b.orbit.is_some()));
        let one = parse(include_str!("fixtures/single.json")).unwrap();
        assert_eq!(one.bodies.len(), 1);
        assert!(one.bodies[0].main_star);
    }

    #[test]
    fn slim_round_trips_and_shrinks() {
        let raw = include_str!("fixtures/sol.json");
        let slim = slim(raw).unwrap();
        assert_eq!(parse(&slim).unwrap(), parse(raw).unwrap());
        assert!(!slim.contains("\"market\""));
    }

    #[test]
    fn surface_stations_keep_coordinates_through_slim() {
        let raw = include_str!("fixtures/sol.json");
        assert!(slim(raw).unwrap().contains("\"latitude\""));
        let s = parse(raw).unwrap();
        assert!(s.stations.iter().filter(|st| st.surface_body.is_some()).all(|st| st.coords.is_some()));
        assert!(s.stations.iter().filter(|st| st.surface_body.is_none()).all(|st| st.coords.is_none()));
        let walz = s.stations.iter().find(|st| st.name == "Walz Depot").unwrap();
        assert_eq!(walz.coords, Some((-50.540871, -41.765411)));
    }

    #[test]
    fn bodies_without_mean_anomaly_keep_an_approximate_orbit() {
        let mut v: serde_json::Value = serde_json::from_str(include_str!("fixtures/sol.json")).unwrap();
        let bodies = v["system"]["bodies"].as_array_mut().unwrap();
        let mars = bodies.iter_mut().find(|b| b["name"] == "Mars").unwrap();
        mars["timestamps"].as_object_mut().unwrap().remove("meanAnomaly");
        mars.as_object_mut().unwrap().remove("meanAnomaly");
        let s = parse(&v.to_string()).unwrap();
        let mars = s.bodies.iter().find(|b| b.name == "Mars").unwrap();
        let o = mars.orbit.as_ref().expect("an older scan keeps its orbit");
        assert!(!o.phase_known);
        let earth = s.bodies.iter().find(|b| b.name == "Earth").unwrap();
        assert!(earth.orbit.as_ref().unwrap().phase_known);
    }

    #[test]
    fn skips_malformed_records() {
        let clean = parse(include_str!("fixtures/sol.json")).unwrap();
        let mut v: serde_json::Value = serde_json::from_str(include_str!("fixtures/sol.json")).unwrap();
        let bodies = v["system"]["bodies"].as_array_mut().unwrap();
        bodies.push(serde_json::json!({ "name": "No id" }));
        bodies.push(serde_json::json!({ "bodyId": 99, "name": null }));
        let mercury = bodies.iter_mut().find(|b| b["name"] == "Mercury").unwrap();
        mercury["rings"] = serde_json::json!([{ "name": "Bad", "innerRadius": "wide" }]);
        mercury["stations"].as_array_mut().unwrap().push(serde_json::json!({ "name": 5 }));
        v["system"]["stations"].as_array_mut().unwrap().push(serde_json::json!({ "name": ["x"] }));
        let s = parse(&v.to_string()).expect("one bad record doesn't sink the system");
        assert_eq!(s.bodies.len(), clean.bodies.len());
        assert_eq!(s.stations.len(), clean.stations.len());
        assert!(s.bodies.iter().all(|b| b.body_id != 99));
    }

    #[test]
    fn rejects_unexpected_shapes() {
        assert!(parse(r#"{"error":"Not found"}"#).is_err());
        assert!(parse("<html>").is_err());
    }
}

