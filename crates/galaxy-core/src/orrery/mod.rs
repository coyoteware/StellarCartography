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

use serde::Serialize;

use crate::details::Source;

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
