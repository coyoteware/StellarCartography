//! System maps: every body and station in a system, placed where it is now.
//!
//! * [`spansh`] and [`edsm`] parse the sites' answers into [`SystemBodies`];
//! * [`kepler`] turns orbital elements into positions, with the game's own
//!   conventions (see that module);
//! * [`build`] places everything for a moment in time, links stations to
//!   bodies and orders the list the pane shows.
//!
//! Distances are light-seconds and times Unix seconds throughout.

pub mod edsm;
pub mod kepler;
pub mod spansh;

use std::collections::HashMap;

use serde::Serialize;

use crate::details::{iso_from_unix, RemoteStatus, Source};
pub use kepler::{Ellipse, Tree, V3};
use kepler::{add, dist, sub};

/// Light-seconds in an astronomical unit.
pub const LS_PER_AU: f64 = 499.004784;
/// Kilometres in a light-second.
pub const KM_PER_LS: f64 = 299_792.458;
/// Kilometres in the Sun's radius, for `solarRadius`.
pub const KM_PER_SOLAR_RADIUS: f64 = 695_700.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BodyKind {
    Star,
    Planet,
    Barycentre,
}

/// Keplerian elements as the sources give them: angles in degrees, in the
/// game's own sign convention (see [`kepler`]).
#[derive(Debug, Clone, PartialEq)]
pub struct Orbit {
    pub a_ls: f64,
    pub e: f64,
    pub inclination: f64,
    pub node: f64,
    pub periapsis: f64,
    pub mean_anomaly: f64,
    /// When `mean_anomaly` held (Unix seconds).
    pub epoch: f64,
    /// Signed: negative runs the orbit backwards.
    pub period_s: f64,
    /// False when the source doesn't say where along the orbit the body is
    /// (EDSM, scans from before the game reported it): the body is placed at
    /// periapsis, whatever the time.
    pub phase_known: bool,
}

/// A planet's ring or a star's belt.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ring {
    pub name: String,
    pub kind: Option<String>,
    pub inner_ls: f64,
    pub outer_ls: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Body {
    /// The game's id within the system (`BodyID`).
    pub body_id: u32,
    pub name: String,
    pub kind: BodyKind,
    pub subtype: Option<String>,
    pub main_star: bool,
    /// Parent ids, nearest first; barycentres included.
    pub parents: Vec<u32>,
    pub radius_ls: Option<f64>,
    /// Radians, as the journal gives it.
    pub axial_tilt: f64,
    pub orbit: Option<Orbit>,
    pub rings: Vec<Ring>,
    pub landable: bool,
    /// Distance from the arrival star, and when it was measured.
    pub distance_ls: Option<f64>,
    pub distance_at: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StationRec {
    pub name: String,
    pub kind: Option<String>,
    pub max_pad: Option<String>,
    pub market_id: Option<u64>,
    pub distance_ls: Option<f64>,
    pub updated_at: Option<f64>,
    /// The body a surface port or settlement stands on.
    pub surface_body: Option<u32>,
    /// Where on that body: (latitude, longitude) in degrees. Surface
    /// stations only.
    pub coords: Option<(f64, f64)>,
    /// The body EDSM says the station belongs to, by name.
    pub edsm_body: Option<String>,
    pub carrier: bool,
}

/// One site's answer about a system's bodies and stations.
#[derive(Debug, Clone, PartialEq)]
pub struct SystemBodies {
    pub source: Source,
    pub as_of: Option<String>,
    /// The orbits lack where along them each body is (EDSM).
    pub approximate: bool,
    pub system_name: String,
    pub bodies: Vec<Body>,
    pub stations: Vec<StationRec>,
}

/// How a station was tied to its body.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StationLink {
    /// It stands on the body (the source nests it there).
    Surface,
    /// EDSM names the body, and the station's distance agrees.
    Edsm,
    /// The body whose distance from the arrival star matches best.
    Inferred,
    /// Nothing to go on: drawn at the main star.
    Unknown,
}

/// A star, planet or moon placed on the map (barycentres aren't listed).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapBody {
    pub body_id: u32,
    pub name: String,
    /// The name without the system's ("A 1 a" in Sol for "Sol A 1 a").
    pub short_name: String,
    pub kind: BodyKind,
    pub subtype: Option<String>,
    pub main_star: bool,
    /// The nearest listed (non-barycentre) body it orbits.
    pub list_parent: Option<u32>,
    /// How many listed bodies it orbits, directly or not.
    pub depth: u32,
    pub position: V3,
    pub orbit: Option<Ellipse>,
    pub radius_ls: Option<f64>,
    pub rings: Vec<Ring>,
    /// The plane its rings lie in: its equator.
    pub ring_axes: [V3; 2],
    pub landable: bool,
    /// False when the source gave no orbit: placed by its arrival distance.
    pub position_known: bool,
    /// Where along its orbit it is isn't known: it's drawn at periapsis.
    pub approximate: bool,
    /// It orbits a planet.
    pub moon: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapStation {
    pub name: String,
    pub kind: Option<String>,
    pub max_pad: Option<String>,
    pub market_id: Option<u64>,
    pub body: Option<u32>,
    pub link: StationLink,
    pub carrier: bool,
    /// Its body's position: no source gives station orbits.
    pub position: V3,
    /// Where on its body a surface station stands, in degrees (north and
    /// east positive); null for everything else.
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

/// Everything the system map draws, for one moment.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemMap {
    pub source: Option<Source>,
    pub as_of: Option<String>,
    /// The moment the positions are for.
    pub at: String,
    pub approximate: bool,
    /// In list order: depth first, siblings by body id.
    pub bodies: Vec<MapBody>,
    pub stations: Vec<MapStation>,
    pub remote: Vec<RemoteStatus>,
}

/// How far (ls) a station's arrival distance may be from a body's for the
/// station to count as that body's.
const STATION_MATCH_LS: f64 = 5.0;

/// The body's name without the system's, as the game shortens it.
pub fn short_name(system: &str, body: &str) -> String {
    let (s, b) = (system.trim(), body.trim());
    let n = s.len();
    let prefixed = !s.is_empty()
        && b.len() > n
        && b.is_char_boundary(n)
        && b[..n].eq_ignore_ascii_case(s)
        && b[n..].starts_with(' ');
    if prefixed {
        b[n..].trim_start().to_string()
    } else {
        b.to_string()
    }
}

/// Notes the body EDSM gives for each station, matched by station name.
pub fn apply_edsm_links(input: &mut SystemBodies, links: &[(String, String)]) {
    for st in &mut input.stations {
        if let Some((_, body)) = links.iter().find(|(name, _)| name.eq_ignore_ascii_case(&st.name)) {
            st.edsm_body = Some(body.clone());
        }
    }
}

/// Fills in where surface stations stand from EDSM's station list, for
/// those the main answer has no coordinates for. Matched by MarketID when
/// both have one, else by name; coordinates already there are kept.
pub fn apply_edsm_coords(input: &mut SystemBodies, coords: &[edsm::StationCoords]) {
    for st in input.stations.iter_mut().filter(|s| s.surface_body.is_some() && s.coords.is_none()) {
        let found = coords.iter().find(|c| match (c.market_id, st.market_id) {
            (Some(a), Some(b)) => a == b,
            _ => c.name.eq_ignore_ascii_case(&st.name),
        });
        if let Some(c) = found {
            st.coords = Some((c.latitude, c.longitude));
        }
    }
}

/// Places every body and station for time `at` (Unix seconds).
pub fn build(input: &SystemBodies, at: f64) -> SystemMap {
    let tree = Tree::new(&input.bodies);
    let listed: HashMap<u32, &Body> =
        input.bodies.iter().filter(|b| b.kind != BodyKind::Barycentre).map(|b| (b.body_id, b)).collect();
    let main_pos = |t: f64| tree.main_star().map_or([0.0; 3], |m| tree.position(m, t));
    // Only the main star sits at the root with no orbit: any other body
    // without parents or an orbit (old EDSM records) is placed by distance.
    let known = |b: &Body| {
        b.orbit.is_some() || (tree.parent(b.body_id).is_none() && tree.main_star().is_none_or(|m| m == b.body_id))
    };
    let phase_known = |b: &Body| b.orbit.as_ref().is_none_or(|o| o.phase_known);
    // A body without an orbit is drawn by its arrival distance; whatever
    // orbits it (its moons) moves with it, by this much.
    let shift = |id: u32, t: f64| -> V3 {
        let mut at = Some(id);
        for _ in 0..64 {
            let Some(i) = at else { break };
            if let Some(b) = listed.get(&i).filter(|b| !known(b)) {
                let drawn = add(main_pos(t), [b.distance_ls.unwrap_or(0.0), 0.0, 0.0]);
                return sub(drawn, tree.position(i, t));
            }
            at = tree.parent(i);
        }
        [0.0; 3]
    };
    let position = |b: &Body, t: f64| add(tree.position(b.body_id, t), shift(b.body_id, t));

    // The listed ancestors of each body: its list parent and depth.
    let ancestry = |id: u32| {
        let (mut first, mut depth) = (None, 0);
        let mut at_id = tree.parent(id);
        for _ in 0..64 {
            let Some(p) = at_id else { break };
            if listed.contains_key(&p) {
                first = first.or(Some(p));
                depth += 1;
            }
            at_id = tree.parent(p);
        }
        (first, depth)
    };
    let mut children: HashMap<Option<u32>, Vec<u32>> = HashMap::new();
    for &id in listed.keys() {
        children.entry(ancestry(id).0).or_default().push(id);
    }
    for ids in children.values_mut() {
        ids.sort_unstable();
    }
    let mut order = Vec::with_capacity(listed.len());
    let mut stack: Vec<u32> = children.get(&None).map_or(vec![], |r| r.iter().rev().copied().collect());
    while let Some(id) = stack.pop() {
        order.push(id);
        if let Some(kids) = children.get(&Some(id)) {
            stack.extend(kids.iter().rev());
        }
    }

    let bodies: Vec<MapBody> = order
        .iter()
        .map(|id| {
            let b = listed[id];
            let (list_parent, depth) = ancestry(*id);
            MapBody {
                body_id: b.body_id,
                name: b.name.clone(),
                short_name: short_name(&input.system_name, &b.name),
                kind: b.kind,
                subtype: b.subtype.clone(),
                main_star: b.main_star,
                list_parent,
                depth,
                position: position(b, at),
                orbit: if known(b) {
                    tree.ellipse(b.body_id, at).map(|e| Ellipse { centre: add(e.centre, shift(b.body_id, at)), ..e })
                } else {
                    None
                },
                radius_ls: b.radius_ls,
                rings: b.rings.clone(),
                ring_axes: tree.child_axes(b.body_id),
                landable: b.landable,
                position_known: known(b),
                approximate: input.approximate || !phase_known(b),
                moon: list_parent.and_then(|p| listed.get(&p)).is_some_and(|p| p.kind == BodyKind::Planet),
            }
        })
        .collect();

    let by_name = |name: &str| listed.values().find(|b| b.name.eq_ignore_ascii_case(name)).copied();
    let stations = input
        .stations
        .iter()
        .map(|st| {
            let named = st.edsm_body.as_deref().and_then(by_name);
            let (body, link) = if let Some(b) = st.surface_body.and_then(|id| listed.get(&id)) {
                (Some(*b), StationLink::Surface)
            } else if let Some(b) = named.filter(|_| input.approximate) {
                // Positions from EDSM are only approximate, so distances
                // can't overrule its own link.
                (Some(b), StationLink::Edsm)
            } else if let (Some(d), Some(t)) = (st.distance_ls, st.updated_at) {
                let from_star = main_pos(t);
                // Where a body's place along its orbit isn't known, its
                // recorded arrival distance is the better match.
                let off = |b: &Body| {
                    if phase_known(b) {
                        (dist(position(b, t), from_star) - d).abs()
                    } else {
                        b.distance_ls.map_or(f64::INFINITY, |r| (r - d).abs())
                    }
                };
                match named.filter(|b| off(b) <= STATION_MATCH_LS) {
                    Some(b) => (Some(b), StationLink::Edsm),
                    None => {
                        let nearest = listed.values().copied().min_by(|a, b| off(a).total_cmp(&off(b)));
                        (nearest, if nearest.is_some() { StationLink::Inferred } else { StationLink::Unknown })
                    }
                }
            } else if let Some(b) = named {
                (Some(b), StationLink::Edsm)
            } else {
                (None, StationLink::Unknown)
            };
            let coords = st.coords.filter(|_| link == StationLink::Surface);
            MapStation {
                latitude: coords.map(|c| c.0),
                longitude: coords.map(|c| c.1),
                name: st.name.clone(),
                kind: st.kind.clone(),
                max_pad: st.max_pad.clone(),
                market_id: st.market_id,
                body: body.map(|b| b.body_id),
                link,
                carrier: st.carrier,
                position: body.map_or_else(|| main_pos(at), |b| position(b, at)),
            }
        })
        .collect();

    SystemMap {
        source: Some(input.source),
        as_of: input.as_of.clone(),
        at: iso_from_unix(at as i64),
        approximate: input.approximate,
        bodies,
        stations,
        remote: vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_names() {
        assert_eq!(short_name("Sol", "Sol"), "Sol");
        assert_eq!(short_name("Maia", "Maia A 2 a"), "A 2 a");
        assert_eq!(short_name("Sol", "Earth"), "Earth");
        assert_eq!(short_name("Col 285 Sector AB-C d1", "Col 285 Sector AB-C d1 3"), "3");
        assert_eq!(short_name("Hip", "Hipparchus"), "Hipparchus");
    }

    #[test]
    fn list_order_and_depth() {
        let m = build(&spansh::parse(include_str!("fixtures/sol.json")).unwrap(), 1_796_000_000.0);
        let names: Vec<_> = m.bodies.iter().map(|b| b.name.as_str()).collect();
        let i = |n: &str| names.iter().position(|x| *x == n).unwrap();
        assert_eq!(names[0], "Sol");
        assert!(i("Earth") < i("Moon") && i("Moon") < i("Mars"));
        let moon = &m.bodies[i("Moon")];
        assert_eq!((moon.depth, moon.list_parent), (2, Some(3)));
        assert!(m.bodies.iter().all(|b| b.kind != BodyKind::Barycentre));
        let pluto = &m.bodies[i("Pluto")];
        assert_eq!((pluto.depth, pluto.list_parent), (1, Some(0)), "barycentre skipped");
    }

    #[test]
    fn stations_follow_fresh_distances_over_stale_links() {
        let mut s = spansh::parse(include_str!("fixtures/sol.json")).unwrap();
        // EDSM says Daedalus orbits Earth; Spansh's distance puts it at Mercury.
        apply_edsm_links(&mut s, &[("Daedalus".into(), "Earth".into())]);
        let m = build(&s, 1_796_000_000.0);
        let daedalus = m.stations.iter().find(|x| x.name == "Daedalus").unwrap();
        let mercury = m.bodies.iter().find(|b| b.name == "Mercury").unwrap();
        assert_eq!((daedalus.body, daedalus.link), (Some(mercury.body_id), StationLink::Inferred));
        assert!(m.stations.iter().any(|x| x.link == StationLink::Surface));
    }

    #[test]
    fn single_star_and_unknown_positions() {
        let m = build(&spansh::parse(include_str!("fixtures/single.json")).unwrap(), 0.0);
        assert_eq!(m.bodies.len(), 1);
        assert_eq!(m.bodies[0].position, [0.0; 3]);
        let mut s = spansh::parse(include_str!("fixtures/sol.json")).unwrap();
        let mars = s.bodies.iter_mut().find(|b| b.name == "Mars").unwrap();
        mars.orbit = None;
        let m = build(&s, 0.0);
        let mars = m.bodies.iter().find(|b| b.name == "Mars").unwrap();
        assert!(!mars.position_known && mars.position.iter().all(|v| v.is_finite()));
    }

    fn sol() -> SystemBodies {
        spansh::parse(include_str!("fixtures/sol.json")).unwrap()
    }

    fn named<'a>(m: &'a SystemMap, name: &str) -> &'a MapBody {
        m.bodies.iter().find(|b| b.name == name).unwrap()
    }

    #[test]
    fn bodies_of_unknown_phase_are_drawn_with_their_orbit_and_marked() {
        let mut s = sol();
        s.bodies.iter_mut().find(|b| b.name == "Mars").unwrap().orbit.as_mut().unwrap().phase_known = false;
        let m = build(&s, 1_796_000_000.0);
        let mars = named(&m, "Mars");
        assert!(mars.approximate && mars.position_known && mars.orbit.is_some());
        assert!(!named(&m, "Earth").approximate);
    }

    #[test]
    fn moons_follow_a_parent_placed_by_distance() {
        let mut s = sol();
        s.bodies.iter_mut().find(|b| b.name == "Earth").unwrap().orbit = None;
        let m = build(&s, 1_796_000_000.0);
        let (earth, moon) = (named(&m, "Earth"), named(&m, "Moon"));
        assert!(dist(earth.position, moon.position) < 2.0, "the Moon stays by Earth");
        assert!(dist(moon.orbit.unwrap().centre, earth.position) < 2.0, "its orbit too");
    }

    #[test]
    fn approximate_maps_trust_edsm_links_and_recorded_distances() {
        let mut s = sol();
        s.approximate = true;
        for b in &mut s.bodies {
            if let Some(o) = b.orbit.as_mut() {
                o.phase_known = false;
            }
        }
        apply_edsm_links(&mut s, &[("Abraham Lincoln".into(), "Earth".into())]);
        let m = build(&s, 1_796_000_000.0);
        let station = |name: &str| m.stations.iter().find(|x| x.name == name).unwrap();
        let lincoln = station("Abraham Lincoln");
        assert_eq!((lincoln.body, lincoln.link), (Some(named(&m, "Earth").body_id), StationLink::Edsm));
        let mars_high = station("Mars High");
        assert_eq!((mars_high.body, mars_high.link), (Some(named(&m, "Mars").body_id), StationLink::Inferred));
    }

    #[test]
    fn parentless_bodies_are_placed_by_distance() {
        let mut s = sol();
        let mercury = s.bodies.iter_mut().find(|b| b.name == "Mercury").unwrap();
        let recorded = mercury.distance_ls.unwrap();
        mercury.parents.clear();
        mercury.orbit = None;
        let m = build(&s, 1_796_000_000.0);
        let mercury = named(&m, "Mercury");
        assert!(!mercury.position_known, "not drawn at the star as if known");
        assert!((dist(mercury.position, named(&m, "Sol").position) - recorded).abs() < 1e-6);
        assert!(named(&m, "Sol").position_known);
    }

    #[test]
    fn moons_are_bodies_orbiting_planets() {
        let m = build(&spansh::parse(include_str!("fixtures/shinrarta.json")).unwrap(), 1_796_000_000.0);
        let c = named(&m, "Shinrarta Dezhra AB 1 c");
        assert!(c.moon, "a moon of a circumbinary planet");
        assert_eq!(c.depth, 1);
        assert!(!named(&m, "Shinrarta Dezhra AB 1").moon);
        let m = build(&sol(), 1_796_000_000.0);
        assert!(named(&m, "Moon").moon && !named(&m, "Earth").moon && !named(&m, "Sol").moon);
    }

    #[test]
    fn surface_stations_carry_coordinates() {
        let m = build(&sol(), 1_796_000_000.0);
        let walz = m.stations.iter().find(|s| s.name == "Walz Depot").unwrap();
        assert_eq!((walz.latitude, walz.longitude), (Some(-50.540871), Some(-41.765411)));
        let surface: Vec<_> = m.stations.iter().filter(|s| s.link == StationLink::Surface).collect();
        assert!(!surface.is_empty() && surface.iter().all(|s| s.latitude.is_some() && s.longitude.is_some()));
        assert!(m.stations.iter().filter(|s| s.link != StationLink::Surface).all(|s| s.latitude.is_none() && s.longitude.is_none()));
        let json = serde_json::to_value(&m).unwrap();
        let daedalus = json["stations"].as_array().unwrap().iter().find(|s| s["name"] == "Daedalus").unwrap();
        assert!(daedalus["latitude"].is_null(), "serialised as null, not left out");
        assert!(daedalus.as_object().unwrap().contains_key("latitude"));
    }

    #[test]
    fn edsm_fills_missing_surface_coordinates_only() {
        let mut s = sol();
        let station = |s: &SystemBodies, n: &str| s.stations.iter().find(|x| x.name == n).unwrap().clone();
        let (ehrlich, furukawa, daedalus) = (station(&s, "Ehrlich City"), station(&s, "Furukawa Enterprise"), station(&s, "Daedalus"));
        for st in s.stations.iter_mut().filter(|x| x.name == "Walz Depot" || x.name == "Furukawa Enterprise") {
            st.coords = None;
        }
        apply_edsm_coords(
            &mut s,
            &[
                edsm::StationCoords { name: "WALZ DEPOT".into(), market_id: None, latitude: 1.0, longitude: 2.0 },
                edsm::StationCoords { name: "renamed".into(), market_id: furukawa.market_id, latitude: 3.0, longitude: 4.0 },
                edsm::StationCoords { name: "Ehrlich City".into(), market_id: ehrlich.market_id, latitude: 9.0, longitude: 9.0 },
                edsm::StationCoords { name: "Daedalus".into(), market_id: daedalus.market_id, latitude: 5.0, longitude: 6.0 },
            ],
        );
        assert_eq!(station(&s, "Walz Depot").coords, Some((1.0, 2.0)), "by name");
        assert_eq!(station(&s, "Furukawa Enterprise").coords, Some((3.0, 4.0)), "by MarketID");
        assert_eq!(station(&s, "Ehrlich City").coords, ehrlich.coords, "never overwritten");
        assert_eq!(station(&s, "Daedalus").coords, None, "orbital stations get none");
    }

    #[test]
    fn serialises_for_the_web_view() {
        let m = build(&spansh::parse(include_str!("fixtures/colonia.json")).unwrap(), 0.0);
        let json = serde_json::to_value(&m).unwrap();
        assert!(json["bodies"][0]["shortName"].is_string());
        assert!(json["stations"].as_array().unwrap().iter().any(|s| s["carrier"] == true));
        assert_eq!(json["bodies"][0]["kind"], "star");
    }
}
