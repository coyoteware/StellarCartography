//! Orbit maths: positions and orbit ellipses for every body in a system,
//! for any moment, from the sources' Keplerian elements.
//!
//! Frontier doesn't publish the conventions behind the journal's orbital
//! elements. These come from the research in sdangit/orrery
//! (<https://github.com/sdangit/orrery>, MIT,
//! `docs/research/galactic-frame-followup.md`), re-derived here and checked
//! against Spansh's dated arrival distances: on 11 systems (261 bodies) the
//! worst body is 0.028 ls out, where the textbook formula is out by up to 3%
//! on moons and 20% in binary systems.
//!
//! * A body's orbital basis is `B = Rz(−Ω)·Rx(−i)·Rz(−ω)`: the game's angles,
//!   in degrees, all negated.
//! * Its offset from its parent is `F·B·[a(cos E − e), a√(1−e²)·sin E, 0]`,
//!   where `F` is the frame it inherits and `E` solves Kepler's equation for
//!   the mean anomaly at the time asked (the period is signed: negative runs
//!   the orbit backwards).
//! * Children don't share one system plane: a body passes on
//!   `F·B·Rx(−axial tilt)`. The orbit-less root passes on the identity.
//! * Bodies orbiting a barycentre around which exactly one binary pair turns
//!   (same period, eccentricity, inclination and node; periapses 180° apart)
//!   take the plane of that pair: their frame is multiplied by the basis of
//!   the pair's lower-numbered member.
//!
//! Distances can't fix a global rotation or mirror image; the root's frame
//! is the map's.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use super::{Body, BodyKind, Orbit};

pub type V3 = [f64; 3];
type M3 = [[f64; 3]; 3];

const IDENTITY: M3 = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

/// An orbit to draw: the point at θ is `centre + u·cos θ + v·sin θ`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ellipse {
    pub centre: V3,
    pub u: V3,
    pub v: V3,
}

pub fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

pub fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub fn scale(a: V3, k: f64) -> V3 {
    [a[0] * k, a[1] * k, a[2] * k]
}

pub fn dist(a: V3, b: V3) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn mat_mul(a: &M3, b: &M3) -> M3 {
    let mut m = [[0.0; 3]; 3];
    for (i, row) in m.iter_mut().enumerate() {
        for (j, cell) in row.iter_mut().enumerate() {
            *cell = (0..3).map(|k| a[i][k] * b[k][j]).sum();
        }
    }
    m
}

fn mat_vec(m: &M3, v: V3) -> V3 {
    [0, 1, 2].map(|i| m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2])
}

fn rx(a: f64) -> M3 {
    let (s, c) = a.sin_cos();
    [[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]]
}

fn rz(a: f64) -> M3 {
    let (s, c) = a.sin_cos();
    [[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]]
}

/// The orbit's basis, from the game's angles.
fn basis(o: &Orbit) -> M3 {
    let d = std::f64::consts::PI / 180.0;
    mat_mul(&mat_mul(&rz(-o.node * d), &rx(-o.inclination * d)), &rz(-o.periapsis * d))
}

/// Eccentricity used in the maths: the sources only describe ellipses.
fn ecc(o: &Orbit) -> f64 {
    if o.e.is_finite() {
        o.e.clamp(0.0, 0.999_999)
    } else {
        0.0
    }
}

/// The eccentric anomaly at time `t` (fixed when the phase isn't known).
fn eccentric_anomaly(o: &Orbit, t: f64) -> f64 {
    let tau = std::f64::consts::TAU;
    let advance = if o.phase_known { tau * (t - o.epoch) / o.period_s } else { 0.0 };
    let m = (o.mean_anomaly.to_radians() + advance).rem_euclid(tau);
    let e = ecc(o);
    let mut ea = m + e * m.sin();
    for _ in 0..30 {
        let step = (ea - e * ea.sin() - m) / (1.0 - e * ea.cos());
        ea -= step;
        if step.abs() < 1e-12 {
            break;
        }
    }
    ea
}

/// The offset from the parent in the orbit's own plane (periapsis along x).
fn perifocal(o: &Orbit, t: f64) -> V3 {
    let e = ecc(o);
    let ea = eccentric_anomaly(o, t);
    [o.a_ls * (ea.cos() - e), o.a_ls * (1.0 - e * e).sqrt() * ea.sin(), 0.0]
}

/// Angles equal, or `target` degrees apart, within 0.001°.
fn near(a: f64, b: f64, target: f64) -> bool {
    let apart = ((a - b + 180.0).rem_euclid(360.0) - 180.0).abs();
    (apart - target).abs() < 0.001
}

struct Node {
    parent: Option<u32>,
    kind: BodyKind,
    orbit: Option<Orbit>,
    /// The frame the orbit's offset is in: inherited frame (after the
    /// binary rule) times the orbit's basis.
    orbit_frame: M3,
    /// The frame passed on to children.
    child_frame: M3,
}

/// A system's bodies as a tree, with each body's frames worked out.
pub struct Tree {
    nodes: HashMap<u32, Node>,
    main: Option<u32>,
}

impl Tree {
    pub fn new(bodies: &[Body]) -> Tree {
        // Parents: a body's first `parents` entry. Spansh lists barycentres
        // with no parents of their own: theirs is the entry after them in
        // any child's list. Ids only ever named as parents are barycentres
        // the source doesn't list (EDSM lists none).
        let mut implied: HashMap<u32, u32> = HashMap::new();
        for b in bodies {
            for w in b.parents.windows(2) {
                implied.entry(w[0]).or_insert(w[1]);
            }
        }
        let mut raw: HashMap<u32, (Option<u32>, BodyKind, Option<Orbit>, f64)> = HashMap::new();
        for b in bodies {
            let parent = b.parents.first().copied().or_else(|| implied.get(&b.body_id).copied());
            raw.insert(b.body_id, (parent, b.kind, b.orbit.clone(), b.axial_tilt));
        }
        let named: Vec<u32> = bodies.iter().flat_map(|b| b.parents.iter().copied()).collect();
        for id in named {
            raw.entry(id).or_insert_with(|| (implied.get(&id).copied(), BodyKind::Barycentre, None, 0.0));
        }
        // A parent that loops back on itself makes the body a root.
        let ids: Vec<u32> = raw.keys().copied().collect();
        for &id in &ids {
            let mut seen = HashSet::from([id]);
            let mut at = raw[&id].0;
            while let Some(p) = at {
                if !seen.insert(p) {
                    raw.get_mut(&id).unwrap().0 = None;
                    break;
                }
                at = raw.get(&p).and_then(|n| n.0);
            }
        }

        let mut tree = Tree { nodes: HashMap::new(), main: None };
        // Parents before children: sort by depth.
        let depth = |id: u32| {
            let (mut d, mut at) = (0, raw[&id].0);
            while let Some(p) = at {
                d += 1;
                at = raw[&p].0;
            }
            d
        };
        let mut order = ids.clone();
        order.sort_by_key(|&id| (depth(id), id));
        for id in order {
            let (parent, kind, orbit, tilt) = raw[&id].clone();
            let mut frame = parent.and_then(|p| tree.nodes.get(&p)).map_or(IDENTITY, |n| n.child_frame);
            if let Some(reference) = parent.and_then(|p| binary_reference(&raw, p, id)) {
                frame = mat_mul(&frame, &basis(raw[&reference].2.as_ref().unwrap()));
            }
            let orbit_frame = orbit.as_ref().map_or(frame, |o| mat_mul(&frame, &basis(o)));
            let child_frame =
                if parent.is_none() && orbit.is_none() { IDENTITY } else { mat_mul(&orbit_frame, &rx(-tilt)) };
            tree.nodes.insert(id, Node { parent, kind, orbit, orbit_frame, child_frame });
        }
        tree.main = bodies
            .iter()
            .find(|b| b.main_star)
            .or_else(|| bodies.iter().filter(|b| b.kind == BodyKind::Star).min_by_key(|b| b.body_id))
            .map(|b| b.body_id);
        tree
    }

    pub fn main_star(&self) -> Option<u32> {
        self.main
    }

    pub fn parent(&self, body_id: u32) -> Option<u32> {
        self.nodes.get(&body_id).and_then(|n| n.parent)
    }

    /// Where the body is at time `t`, in the root's frame (light-seconds).
    pub fn position(&self, body_id: u32, t: f64) -> V3 {
        let mut p = [0.0; 3];
        let mut at = Some(body_id);
        while let Some(id) = at {
            let Some(n) = self.nodes.get(&id) else { break };
            if let Some(o) = &n.orbit {
                p = add(p, mat_vec(&n.orbit_frame, perifocal(o, t)));
            }
            at = n.parent;
        }
        p
    }

    /// The body's orbit at time `t` (it moves with its parent).
    pub fn ellipse(&self, body_id: u32, t: f64) -> Option<Ellipse> {
        let n = self.nodes.get(&body_id)?;
        let o = n.orbit.as_ref()?;
        let e = ecc(o);
        let parent = n.parent.map_or([0.0; 3], |p| self.position(p, t));
        Some(Ellipse {
            centre: add(parent, mat_vec(&n.orbit_frame, [-o.a_ls * e, 0.0, 0.0])),
            u: mat_vec(&n.orbit_frame, [o.a_ls, 0.0, 0.0]),
            v: mat_vec(&n.orbit_frame, [0.0, o.a_ls * (1.0 - e * e).sqrt(), 0.0]),
        })
    }

    /// The x and y axes of the frame the body gives its children: its
    /// equatorial plane, where its rings lie.
    pub fn child_axes(&self, body_id: u32) -> [V3; 2] {
        let f = self.nodes.get(&body_id).map_or(IDENTITY, |n| n.child_frame);
        [[f[0][0], f[1][0], f[2][0]], [f[0][1], f[1][1], f[2][1]]]
    }

    pub fn is_barycentre(&self, body_id: u32) -> bool {
        self.nodes.get(&body_id).is_some_and(|n| n.kind == BodyKind::Barycentre)
    }
}

type Raw = HashMap<u32, (Option<u32>, BodyKind, Option<Orbit>, f64)>;

/// The binary pair whose plane `child` takes, as the pair's lower id: when
/// `parent` is a barycentre around which exactly one pair turns and `child`
/// isn't in it.
fn binary_reference(raw: &Raw, parent: u32, child: u32) -> Option<u32> {
    if raw.get(&parent)?.1 != BodyKind::Barycentre {
        return None;
    }
    let mut members: Vec<(u32, BodyKind, &Orbit)> = raw
        .iter()
        .filter(|(_, n)| n.0 == Some(parent) && matches!(n.1, BodyKind::Star | BodyKind::Barycentre))
        .filter_map(|(&id, n)| Some((id, n.1, n.2.as_ref()?)))
        .collect();
    members.sort_by_key(|m| m.0);
    let mut pairs = Vec::new();
    for (i, a) in members.iter().enumerate() {
        for b in &members[i + 1..] {
            let (x, y) = (a.2, b.2);
            let paired = (a.1 == BodyKind::Star || b.1 == BodyKind::Star)
                && (x.period_s - y.period_s).abs() <= x.period_s.abs() * 1e-6
                && (x.e - y.e).abs() <= 1e-5
                && near(x.inclination, y.inclination, 0.0)
                && near(x.node, y.node, 0.0)
                && near(x.periapsis, y.periapsis, 180.0);
            if paired {
                pairs.push((a.0, b.0));
            }
        }
    }
    match pairs.as_slice() {
        [(a, b)] if *a != child && *b != child => Some(*a),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orrery::BodyKind;

    /// Every body's computed distance from the main star at its distance
    /// timestamp, against Spansh's own figure.
    fn audit(json: &str) -> (f64, String) {
        let s = super::super::spansh::parse(json).unwrap();
        let tree = Tree::new(&s.bodies);
        let main = tree.main_star().unwrap();
        let mut worst = (0.0, String::new());
        for b in &s.bodies {
            let (Some(d), Some(t)) = (b.distance_ls, b.distance_at) else { continue };
            if b.kind == BodyKind::Barycentre || d == 0.0 {
                continue;
            }
            let err = (dist(tree.position(b.body_id, t), tree.position(main, t)) - d).abs();
            if err > worst.0 {
                worst = (err, b.name.clone());
            }
        }
        worst
    }

    #[test]
    fn reproduces_spansh_distances() {
        for (name, json) in [
            ("Sol", include_str!("fixtures/sol.json")),
            ("HIP 49987", include_str!("fixtures/hip49987.json")),
            ("Shinrarta Dezhra", include_str!("fixtures/shinrarta.json")),
            ("Colonia", include_str!("fixtures/colonia.json")),
            ("Maia", include_str!("fixtures/maia.json")),
        ] {
            let (err, body) = audit(json);
            println!("{name}: worst {body} at {err} ls");
            assert!(err <= 0.05, "{name}: {body} off by {err} ls");
        }
    }

    #[test]
    fn ellipse_passes_through_the_body() {
        let s = super::super::spansh::parse(include_str!("fixtures/sol.json")).unwrap();
        let tree = Tree::new(&s.bodies);
        let t = 1_796_000_000.0;
        for b in s.bodies.iter().filter(|b| b.orbit.is_some()) {
            let el = tree.ellipse(b.body_id, t).unwrap();
            let p = tree.position(b.body_id, t);
            // Some θ puts the ellipse on the body: sample finely.
            let min = (0..3600)
                .map(|k| {
                    let th = k as f64 * std::f64::consts::TAU / 3600.0;
                    dist(add(el.centre, add(scale(el.u, th.cos()), scale(el.v, th.sin()))), p)
                })
                .fold(f64::INFINITY, f64::min);
            let a = b.orbit.as_ref().unwrap().a_ls;
            assert!(min <= a * 0.002 + 1e-6, "{} is {min} ls off its orbit", b.name);
        }
    }

    #[test]
    fn survives_broken_trees() {
        let mut s = super::super::spansh::parse(include_str!("fixtures/sol.json")).unwrap();
        s.bodies[5].parents = vec![999]; // unknown parent
        s.bodies[6].parents = vec![s.bodies[6].body_id]; // itself
        let tree = Tree::new(&s.bodies);
        for b in &s.bodies {
            assert!(tree.position(b.body_id, 0.0).iter().all(|v| v.is_finite()));
        }
    }
}
