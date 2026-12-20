//! modelgen — parametric anatomy models, generated in Rust straight to GLB.
//!
//! Lightest-by-construction choices:
//! - zero dependencies (hand-rolled vec3 math + GLB writer), builds offline;
//! - one mesh / one node per layer, parts merged into 1–2 primitives
//!   (material groups) → 1–2 draw calls per layer;
//! - no textures, no UVs, no tangents (POSITION + NORMAL f32 only);
//! - u16 indices when the vertex count allows;
//! - LOD by generation parameters (segment counts), not decimation passes.
//!
//! Usage: cargo run --release [-- <out-dir>]   (default: public/models)

use std::f32::consts::{PI, TAU};
use std::ops::{Add, Mul, Sub};
use std::{env, fs, path::PathBuf, process::exit};

// ---------------------------------------------------------------- vec3
#[derive(Clone, Copy, Debug)]
struct V3 { x: f32, y: f32, z: f32 }

impl V3 {
    fn new(x: f32, y: f32, z: f32) -> Self { Self { x, y, z } }
    fn splat(v: f32) -> Self { Self::new(v, v, v) }
    fn dot(self, o: V3) -> f32 { self.x * o.x + self.y * o.y + self.z * o.z }
    fn cross(self, o: V3) -> V3 {
        V3::new(self.y * o.z - self.z * o.y, self.z * o.x - self.x * o.z, self.x * o.y - self.y * o.x)
    }
    fn len(self) -> f32 { self.dot(self).sqrt() }
    fn normalized(self) -> V3 {
        let l = self.len();
        if l < 1e-9 { V3::new(0.0, 1.0, 0.0) } else { self * (1.0 / l) }
    }
    fn hadamard(self, o: V3) -> V3 { V3::new(self.x * o.x, self.y * o.y, self.z * o.z) }
    fn rot_y(self, c: f32, s: f32) -> V3 { V3::new(self.x * c + self.z * s, self.y, -self.x * s + self.z * c) }
}
impl Add for V3 { type Output = V3; fn add(self, o: V3) -> V3 { V3::new(self.x + o.x, self.y + o.y, self.z + o.z) } }
impl Sub for V3 { type Output = V3; fn sub(self, o: V3) -> V3 { V3::new(self.x - o.x, self.y - o.y, self.z - o.z) } }
impl Mul<f32> for V3 { type Output = V3; fn mul(self, s: f32) -> V3 { V3::new(self.x * s, self.y * s, self.z * s) } }

// ---------------------------------------------------------------- mesh
#[derive(Default)]
struct Mesh { pos: Vec<V3>, idx: Vec<u32> }

impl Mesh {
    fn push(&mut self, mut pos: Vec<V3>, idx: Vec<u32>, f: impl Fn(V3) -> V3) {
        let base = self.pos.len() as u32;
        for p in &mut pos { self.pos.push(f(*p)); }
        self.idx.extend(idx.iter().map(|i| i + base));
    }
    fn tris(&self) -> usize { self.idx.len() / 3 }
    fn normals(&self) -> Vec<V3> {
        let mut n = vec![V3::new(0.0, 0.0, 0.0); self.pos.len()];
        for t in self.idx.chunks_exact(3) {
            let (a, b, c) = (self.pos[t[0] as usize], self.pos[t[1] as usize], self.pos[t[2] as usize]);
            let f = (b - a).cross(c - a);
            n[t[0] as usize] = n[t[0] as usize] + f;
            n[t[1] as usize] = n[t[1] as usize] + f;
            n[t[2] as usize] = n[t[2] as usize] + f;
        }
        n.iter().map(|v| v.normalized()).collect()
    }
}

// ---------------------------------------------------------------- tiers
#[derive(Clone, Copy)]
struct Tier { lon: usize, lat: usize, tube: usize, arc: usize, cyl: usize, name: &'static str }
const DESKTOP: Tier = Tier { lon: 14, lat: 10, tube: 8, arc: 22, cyl: 10, name: "" };
const MOBILE: Tier = Tier { lon: 9, lat: 7, tube: 6, arc: 12, cyl: 7, name: "-lite" };

// ---------------------------------------------------------------- parts
fn sphere(c: V3, r: V3, lon: usize, lat: usize) -> (Vec<V3>, Vec<u32>) {
    let mut pos = Vec::with_capacity((lon + 1) * (lat + 1));
    for i in 0..=lat {
        let phi = -PI / 2.0 + PI * i as f32 / lat as f32;
        for j in 0..=lon {
            let th = TAU * j as f32 / lon as f32;
            pos.push(c + V3::new(r.x * phi.cos() * th.cos(), r.y * phi.sin(), r.z * phi.cos() * th.sin()));
        }
    }
    let mut idx = Vec::new();
    for i in 0..lat {
        for j in 0..lon {
            let a = (i * (lon + 1) + j) as u32;
            let b = a + 1;
            let d = a + (lon + 1) as u32;
            let e = d + 1;
            idx.extend([a, d, b, b, d, e]);
        }
    }
    (pos, idx)
}

fn cyl_between(a: V3, b: V3, r: f32, seg: usize) -> (Vec<V3>, Vec<u32>) {
    let dir = (b - a).normalized();
    let helper = if dir.y.abs() > 0.9 { V3::new(1.0, 0.0, 0.0) } else { V3::new(0.0, 1.0, 0.0) };
    let u = dir.cross(helper).normalized();
    let v = dir.cross(u);
    let mut pos = Vec::with_capacity(2 * (seg + 1) + 2);
    for end in [a, b] {
        for j in 0..=seg {
            let t = TAU * j as f32 / seg as f32;
            pos.push(end + u * (t.cos() * r) + v * (t.sin() * r));
        }
    }
    let ca = pos.len() as u32; pos.push(a);
    let cb = pos.len() as u32; pos.push(b);
    let ring = (seg + 1) as u32;
    let mut idx = Vec::new();
    for j in 0..seg as u32 {
        let a0 = j; let a1 = j + 1; let b0 = j + ring; let b1 = j + ring + 1;
        idx.extend([a0, b0, a1, a1, b0, b1]);
        idx.extend([ca, a1, a0]);           // bottom cap
        idx.extend([cb, b0, b1]);           // top cap
    }
    (pos, idx)
}

/// Torus arc around `axis`, major circle in plane (u, v).
fn torus(c: V3, big_r: f32, tube_r: f32, axis: V3, u: V3, v: V3, a0: f32, a1: f32, arc: usize, tube: usize) -> (Vec<V3>, Vec<u32>) {
    let mut pos = Vec::with_capacity((arc + 1) * (tube + 1));
    for i in 0..=arc {
        let th = a0 + (a1 - a0) * i as f32 / arc as f32;
        let radial = u * th.cos() + v * th.sin();
        let major = c + radial * big_r;
        for j in 0..=tube {
            let ph = TAU * j as f32 / tube as f32;
            pos.push(major + radial * (ph.cos() * tube_r) + axis * (ph.sin() * tube_r));
        }
    }
    let mut idx = Vec::new();
    let row = (tube + 1) as u32;
    for i in 0..arc as u32 {
        for j in 0..tube as u32 {
            let a = i * row + j; let b = a + 1; let d = a + row; let e = d + 1;
            idx.extend([a, d, b, b, d, e]);
        }
    }
    (pos, idx)
}

fn box_part(c: V3, size: V3, rot_y: f32) -> (Vec<V3>, Vec<u32>) {
    let (s, co) = rot_y.sin_cos();
    let h = size * 0.5;
    let corners = [
        V3::new(-h.x, -h.y, -h.z), V3::new(h.x, -h.y, -h.z), V3::new(h.x, h.y, -h.z), V3::new(-h.x, h.y, -h.z),
        V3::new(-h.x, -h.y, h.z), V3::new(h.x, -h.y, h.z), V3::new(h.x, h.y, h.z), V3::new(-h.x, h.y, h.z),
    ];
    let faces: [[usize; 4]; 6] = [[4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6], [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4]];
    let mut pos = Vec::with_capacity(24);
    let mut idx = Vec::new();
    for f in faces {
        let base = pos.len() as u32;
        for &ci in &f { pos.push(c + corners[ci].rot_y(co, s)); }
        idx.extend([base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    (pos, idx)
}

/// Fusiform muscle belly along a→b: lathe profile sin(π·s^belly)^0.7 —
/// full near the origin end, tapering to a point (tendon) at both ends.
/// Cross-section is an ellipse (ru along u, rv along v) so flat muscles
/// (pecs, abs, lats) stay flat instead of ballooning.
fn spindle(a: V3, b: V3, r_max: f32, ru: f32, rv: f32, belly: f32, t: &Tier) -> (Vec<V3>, Vec<u32>) {
    let dir = (b - a).normalized();
    let refr = if dir.z.abs() > 0.85 { X } else { Z };
    let u = dir.cross(refr).normalized();
    let v = dir.cross(u);
    let (rings, seg) = ((t.lon * 2 / 3).max(6), t.cyl);
    let mut pos = Vec::with_capacity((rings + 1) * (seg + 1));
    for i in 0..=rings {
        let s = i as f32 / rings as f32;
        let c = a + (b - a) * s;
        let prof = (PI * s.powf(belly)).sin().max(0.0).powf(0.7);
        let r = r_max * prof;
        for j in 0..=seg {
            let th = TAU * j as f32 / seg as f32;
            pos.push(c + u * (th.cos() * r * ru) + v * (th.sin() * r * rv));
        }
    }
    let mut idx = Vec::new();
    let row = (seg + 1) as u32;
    for i in 0..rings as u32 {
        for j in 0..seg as u32 {
            let x = i * row + j; let y = x + 1; let d = x + row; let e = d + 1;
            idx.extend([x, d, y, y, d, e]);
        }
    }
    (pos, idx)
}

// ---------------------------------------------------------------- helpers
fn add_sphere(m: &mut Mesh, c: V3, r: V3, t: &Tier) {
    let (p, i) = sphere(c, r, t.lon, t.lat);
    m.push(p, i, |v| v);
}
/// Low-segment sphere for tube joints/caps (full spheres are wasted there).
fn add_joint(m: &mut Mesh, c: V3, r: f32, t: &Tier) {
    let (p, i) = sphere(c, V3::splat(r), t.cyl + 2, t.cyl / 2 + 3);
    m.push(p, i, |v| v);
}
fn add_limb(m: &mut Mesh, a: V3, b: V3, r: f32, t: &Tier) {
    let (p, i) = cyl_between(a, b, r, t.cyl);
    m.push(p, i, |v| v);
    add_joint(m, a, r, t);
    add_joint(m, b, r, t);
}
fn tube_chain(m: &mut Mesh, pts: &[V3], r: f32, t: &Tier) {
    for w in pts.windows(2) {
        let (p, i) = cyl_between(w[0], w[1], r, t.cyl.max(6));
        m.push(p, i, |v| v);
    }
    for &p in pts { add_joint(m, p, r, t); }
}
fn add_spindle(m: &mut Mesh, a: V3, b: V3, r: f32, ru: f32, rv: f32, belly: f32, t: &Tier) {
    let (p, i) = spindle(a, b, r, ru, rv, belly, t);
    m.push(p, i, |v| v);
}
fn add_box(m: &mut Mesh, c: V3, size: V3, rot_y: f32) {
    let (p, i) = box_part(c, size, rot_y);
    m.push(p, i, |v| v);
}
const X: V3 = V3 { x: 1.0, y: 0.0, z: 0.0 };
const Y: V3 = V3 { x: 0.0, y: 1.0, z: 0.0 };
const Z: V3 = V3 { x: 0.0, y: 0.0, z: 1.0 };

// ---------------------------------------------------------------- materials / layers
struct MatDef { name: &'static str, rgb: (u8, u8, u8), roughness: f32 }
const BONE: MatDef = MatDef { name: "bone", rgb: (232, 220, 195), roughness: 0.85 };
const MUSCLE_A: MatDef = MatDef { name: "muscle", rgb: (166, 54, 50), roughness: 0.62 };
const MUSCLE_B: MatDef = MatDef { name: "muscleDark", rgb: (124, 38, 40), roughness: 0.68 };
const NERVE: MatDef = MatDef { name: "nerve", rgb: (242, 201, 76), roughness: 0.4 };
const ARTERY: MatDef = MatDef { name: "artery", rgb: (216, 60, 60), roughness: 0.35 };
const VEIN: MatDef = MatDef { name: "vein", rgb: (60, 111, 214), roughness: 0.35 };

type Layer = (&'static str, Vec<(&'static MatDef, Mesh)>);

fn skeleton(t: &Tier) -> Layer {
    let mut m = Mesh::default();
    add_sphere(&mut m, V3::new(0.0, 2.62, 0.0), V3::new(0.34, 0.38, 0.36), t);          // skull
    add_sphere(&mut m, V3::new(0.0, 2.30, 0.10), V3::new(0.26, 0.22, 0.27), t);          // jaw/face
    for i in 0..12 {                                                                          // vertebrae
        let y = 2.02 - i as f32 * 0.135;
        let (p, ix) = cyl_between(V3::new(0.0, y - 0.05, 0.0), V3::new(0.0, y + 0.05, 0.0), 0.115, t.cyl);
        m.push(p, ix, |v| v);
    }
    add_box(&mut m, V3::new(0.0, 1.42, 0.29), V3::new(0.13, 0.56, 0.04), 0.0);            // sternum
    for i in 0..6 {                                                                           // ribs (arc, open at front)
        let y = 1.78 - i as f32 * 0.185;
        let big_r = 0.52 - i as f32 * 0.028;
        let c = V3::new(0.0, y, -0.02);
        let (p, ix) = torus(c, big_r, 0.042, Y, X, Z, PI / 2.0 + 0.55, PI / 2.0 - 0.55 + TAU, t.arc, t.tube);
        m.push(p, ix, |v| c + (v - c).hadamard(V3::new(1.12, 1.0, 0.82)));
    }
    {                                                                                         // pelvis
        let c = V3::new(0.0, 0.60, 0.0);
        let (p, ix) = torus(c, 0.40, 0.12, Y, X, Z, 0.0, TAU, t.arc, t.tube);
        m.push(p, ix, |v| c + (v - c).hadamard(V3::new(1.15, 1.0, 0.72)));
    }
    for s in [-1.0f32, 1.0] {
        add_limb(&mut m, V3::new(s * 0.10, 1.96, 0.16), V3::new(s * 0.55, 2.0, 0.14), 0.045, t); // clavicle
        add_limb(&mut m, V3::new(s * 0.58, 1.92, 0.0), V3::new(s * 0.88, 1.28, 0.02), 0.082, t);  // upper arm
        add_limb(&mut m, V3::new(s * 0.88, 1.28, 0.02), V3::new(s * 1.0, 0.68, 0.06), 0.066, t); // forearm
        add_box(&mut m, V3::new(s * 1.02, 0.44, 0.10), V3::new(0.13, 0.24, 0.04), s * 0.15);       // hand
        add_limb(&mut m, V3::new(s * 0.24, 0.52, 0.0), V3::new(s * 0.32, -0.10, 0.0), 0.11, t);   // thigh
        add_limb(&mut m, V3::new(s * 0.32, -0.10, 0.0), V3::new(s * 0.34, -1.20, 0.0), 0.09, t);  // shin
        add_box(&mut m, V3::new(s * 0.34, -1.38, 0.10), V3::new(0.20, 0.08, 0.42), 0.0);          // foot
    }
    ("skeleton", vec![(&BONE, m)])
}

fn muscles(t: &Tier) -> Layer {
    // Fusiform spindles seated ON the bones (belly proximal, tendon distal),
    // flat where the real muscle is flat. No free-floating spheres.
    let (mut a, mut b) = (Mesh::default(), Mesh::default());
    let v = V3::new;
    for s in [-1.0f32, 1.0] {
        // --- torso front
        add_spindle(&mut a, v(s * 0.04, 1.79, 0.30), v(s * 0.54, 1.89, 0.13), 0.168, 1.0, 0.48, 0.8, t); // pectoralis
        for i in 0..3 { // rectus abdominis segments (paired)
            let y = 1.56 - i as f32 * 0.28;
            add_spindle(&mut a, v(s * 0.13, y, 0.325), v(s * 0.13, y - 0.26, 0.295), 0.092, 1.0, 0.40, 1.0, t);
        }
        add_spindle(&mut b, v(s * 0.31, 1.56, 0.27), v(s * 0.37, 0.96, 0.16), 0.115, 1.0, 0.50, 0.8, t); // obliques
        // --- torso back
        add_spindle(&mut b, v(s * 0.07, 2.04, -0.24), v(s * 0.44, 1.76, -0.34), 0.120, 1.0, 0.42, 0.8, t); // trapezius
        add_spindle(&mut b, v(s * 0.16, 1.82, -0.41), v(s * 0.43, 1.04, -0.34), 0.150, 1.0, 0.38, 0.75, t); // latissimus (outside ribcage)
        add_spindle(&mut a, v(s * 0.12, 1.96, -0.34), v(s * 0.12, 0.76, -0.32), 0.082, 1.0, 0.55, 0.9, t); // erector spinae
        // --- arm
        add_spindle(&mut a, v(s * 0.50, 2.03, 0.0), v(s * 0.66, 1.63, 0.02), 0.140, 1.0, 0.85, 0.65, t);  // deltoid cap
        add_spindle(&mut a, v(s * 0.60, 1.89, 0.075), v(s * 0.86, 1.37, 0.085), 0.098, 1.0, 0.85, 0.65, t); // biceps
        add_spindle(&mut b, v(s * 0.60, 1.89, -0.075), v(s * 0.87, 1.39, -0.045), 0.108, 1.0, 0.85, 0.65, t); // triceps
        add_spindle(&mut a, v(s * 0.90, 1.27, 0.05), v(s * 0.99, 0.75, 0.07), 0.080, 1.0, 0.85, 0.7, t);   // forearm
        // --- leg
        add_spindle(&mut a, v(s * 0.20, 0.82, -0.20), v(s * 0.28, 0.32, -0.16), 0.150, 1.0, 0.55, 0.7, t); // gluteus
        add_spindle(&mut a, v(s * 0.26, 0.48, 0.11), v(s * 0.31, -0.27, 0.11), 0.130, 1.0, 0.80, 0.7, t);  // rectus femoris
        add_spindle(&mut b, v(s * 0.35, 0.44, 0.0), v(s * 0.40, -0.23, 0.0), 0.115, 1.0, 0.85, 0.7, t);    // vastus lateralis
        add_spindle(&mut b, v(s * 0.18, 0.40, 0.07), v(s * 0.23, -0.29, 0.03), 0.095, 1.0, 0.85, 0.7, t);  // vastus medialis
        add_spindle(&mut b, v(s * 0.26, 0.45, -0.12), v(s * 0.33, -0.34, -0.10), 0.120, 1.0, 0.85, 0.7, t); // hamstrings
        add_spindle(&mut a, v(s * 0.30, -0.18, -0.10), v(s * 0.33, -1.04, -0.03), 0.098, 1.0, 0.9, 0.6, t); // gastrocnemius (medial head)
        add_spindle(&mut b, v(s * 0.39, -0.20, -0.09), v(s * 0.345, -1.07, -0.02), 0.085, 1.0, 0.9, 0.6, t); // gastrocnemius (lateral head)
        add_spindle(&mut b, v(s * 0.33, -0.25, 0.10), v(s * 0.34, -1.04, 0.06), 0.064, 1.0, 0.8, 0.8, t);  // tibialis anterior
    }
    ("muscles", vec![(&MUSCLE_A, a), (&MUSCLE_B, b)])
}

fn nerves(t: &Tier) -> Layer {
    let mut m = Mesh::default();
    add_sphere(&mut m, V3::new(0.0, 2.58, 0.0), V3::splat(0.20), t);                        // brain
    tube_chain(&mut m, &[V3::new(0.0, 2.36, -0.06), V3::new(0.0, 1.2, -0.06), V3::new(0.0, 0.55, -0.06)], 0.038, t);
    for s in [-1.0f32, 1.0] {
        tube_chain(&mut m, &[V3::new(0.0, 2.0, -0.05), V3::new(s * 0.58, 1.92, 0.05), V3::new(s * 0.88, 1.28, 0.09), V3::new(s * 1.0, 0.70, 0.11)], 0.026, t); // arm nerve
        tube_chain(&mut m, &[V3::new(0.0, 0.62, -0.05), V3::new(s * 0.30, 0.0, 0.04), V3::new(s * 0.34, -1.15, 0.06)], 0.028, t);                              // leg nerve
        for i in 0..5 {                                                                                     // intercostal branches
            let y = 1.95 - i as f32 * 0.30;
            tube_chain(&mut m, &[V3::new(0.0, y, -0.05), V3::new(s * 0.48, y - 0.10, 0.22)], 0.018, t);
        }
    }
    ("nerves", vec![(&NERVE, m)])
}

fn vessels(t: &Tier) -> Layer {
    let (mut art, mut vein) = (Mesh::default(), Mesh::default());
    tube_chain(&mut art, &[V3::new(-0.06, 0.45, 0.10), V3::new(-0.06, 1.55, 0.16), V3::new(-0.06, 1.92, 0.16)], 0.055, t); // aorta
    {                                                                                                                       // aortic arch
        let c = V3::new(-0.06, 1.86, 0.02);
        let (p, ix) = torus(c, 0.16, 0.05, X, Z, Y, -0.4, 2.4, t.arc, t.tube);
        art.push(p, ix, |v| v);
    }
    tube_chain(&mut vein, &[V3::new(0.07, 0.45, 0.10), V3::new(0.07, 1.60, 0.17)], 0.058, t);                                // vena cava
    for s in [-1.0f32, 1.0] {
        tube_chain(&mut art, &[V3::new(-0.06, 1.45, 0.14), V3::new(s * 0.60, 1.80, 0.10), V3::new(s * 0.92, 1.0, 0.12)], 0.030, t);
        tube_chain(&mut vein, &[V3::new(0.07, 0.55, 0.10), V3::new(s * 0.55, 1.30, 0.08), V3::new(s * 0.94, 0.75, 0.10)], 0.033, t);
        tube_chain(&mut art, &[V3::new(-0.06, 0.55, 0.10), V3::new(s * 0.30, -0.35, 0.10), V3::new(s * 0.34, -1.12, 0.10)], 0.032, t);
        tube_chain(&mut vein, &[V3::new(0.07, 0.50, 0.08), V3::new(s * 0.26, -0.55, 0.06), V3::new(s * 0.30, -1.18, 0.08)], 0.035, t);
        tube_chain(&mut art, &[V3::new(-0.08, 1.95, 0.14), V3::new(s * 0.14, 2.25, 0.10), V3::new(s * 0.16, 2.48, 0.04)], 0.022, t); // carotid
    }
    ("vessels", vec![(&ARTERY, art), (&VEIN, vein)])
}

// ---------------------------------------------------------------- GLB writer
struct Stats { bytes: usize, tris: usize, prims: usize, verts: usize }

/// Shortest round-trip decimal (validator compares min/max exactly).
fn f1(f: f32) -> String { format!("{f}") }

/// Merge coincident vertices (sphere/cylinder seams, poles) and drop
/// degenerate triangles: fewer vertices to ship, smooth seams in shading.
fn weld(m: &Mesh) -> Mesh {
    use std::collections::HashMap;
    let mut map: HashMap<(i64, i64, i64), u32> = HashMap::new();
    let mut out = Mesh::default();
    let mut remap: Vec<u32> = Vec::with_capacity(m.pos.len());
    for p in &m.pos {
        let k = ((p.x * 10000.0).round() as i64, (p.y * 10000.0).round() as i64, (p.z * 10000.0).round() as i64);
        remap.push(match map.get(&k) {
            Some(&i) => i,
            None => {
                let i = out.pos.len() as u32;
                map.insert(k, i);
                out.pos.push(*p);
                i
            }
        });
    }
    for t in m.idx.chunks_exact(3) {
        let (a, b, c) = (remap[t[0] as usize], remap[t[1] as usize], remap[t[2] as usize]);
        if a != b && b != c && a != c { out.idx.extend([a, b, c]); }
    }
    out
}

fn write_glb(path: &PathBuf, name: &str, prims: &[(&MatDef, &Mesh)]) -> Stats {
    let mut bin: Vec<u8> = Vec::new();
    let mut views: Vec<String> = Vec::new();
    let mut accessors: Vec<String> = Vec::new();
    let mut materials: Vec<String> = Vec::new();
    let mut prim_json: Vec<String> = Vec::new();
    let (mut tris, mut verts) = (0usize, 0usize);

    let pad4 = |bin: &mut Vec<u8>| while bin.len() % 4 != 0 { bin.push(0); };

    for (mi, (mat, raw)) in prims.iter().enumerate() {
        let welded = weld(raw);
        let mesh = &welded;
        tris += mesh.tris(); verts += mesh.pos.len();
        let normals = mesh.normals();
        // POSITION (f32)
        pad4(&mut bin);
        let pos_view = views.len(); views.push(format!(r#"{{"buffer":0,"byteOffset":{},"byteLength":{},"target":34962}}"#, bin.len(), mesh.pos.len() * 12));
        let pos_acc = accessors.len();
        let (mut mnx, mut mny, mut mnz) = (f32::MAX, f32::MAX, f32::MAX);
        let (mut mxx, mut mxy, mut mxz) = (f32::MIN, f32::MIN, f32::MIN);
        for p in &mesh.pos {
            bin.extend(p.x.to_le_bytes()); bin.extend(p.y.to_le_bytes()); bin.extend(p.z.to_le_bytes());
            mnx = mnx.min(p.x); mxx = mxx.max(p.x); mny = mny.min(p.y); mxy = mxy.max(p.y); mnz = mnz.min(p.z); mxz = mxz.max(p.z);
        }
        accessors.push(format!(r#"{{"bufferView":{pos_view},"componentType":5126,"count":{},"type":"VEC3","min":[{},{},{}],"max":[{},{},{}]}}"#,
            mesh.pos.len(), f1(mnx), f1(mny), f1(mnz), f1(mxx), f1(mxy), f1(mxz)));
        // NORMAL (f32 — the glTF spec requires FLOAT for the NORMAL semantic)
        pad4(&mut bin);
        let n_view = views.len(); views.push(format!(r#"{{"buffer":0,"byteOffset":{},"byteLength":{},"target":34962}}"#, bin.len(), mesh.pos.len() * 12));
        let n_acc = accessors.len();
        for n in &normals {
            bin.extend(n.x.to_le_bytes()); bin.extend(n.y.to_le_bytes()); bin.extend(n.z.to_le_bytes());
        }
        accessors.push(format!(r#"{{"bufferView":{n_view},"componentType":5126,"count":{},"type":"VEC3"}}"#, mesh.pos.len()));
        // indices (u16 when possible)
        pad4(&mut bin);
        let idx_acc = accessors.len();
        let (i_view, ct) = if mesh.pos.len() <= 65535 {
            let v = views.len(); views.push(format!(r#"{{"buffer":0,"byteOffset":{},"byteLength":{},"target":34963}}"#, bin.len(), mesh.idx.len() * 2));
            for i in &mesh.idx { bin.extend((*i as u16).to_le_bytes()); }
            (v, 5123usize)
        } else {
            let v = views.len(); views.push(format!(r#"{{"buffer":0,"byteOffset":{},"byteLength":{},"target":34963}}"#, bin.len(), mesh.idx.len() * 4));
            for i in &mesh.idx { bin.extend(i.to_le_bytes()); }
            (v, 5125usize)
        };
        accessors.push(format!(r#"{{"bufferView":{i_view},"componentType":{ct},"count":{},"type":"SCALAR"}}"#, mesh.idx.len()));

        let (r, g, b) = mat.rgb;
        materials.push(format!(r#"{{"name":"{}","pbrMetallicRoughness":{{"baseColorFactor":[{}, {}, {}, 1.0],"metallicFactor":0.0,"roughnessFactor":{}}},"doubleSided":false}}"#,
            mat.name, f1(r as f32 / 255.0), f1(g as f32 / 255.0), f1(b as f32 / 255.0), f1(mat.roughness)));
        prim_json.push(format!(r#"{{"attributes":{{"POSITION":{pos_acc},"NORMAL":{n_acc}}},"indices":{idx_acc},"material":{mi}}}"#));
    }
    pad4(&mut bin);

    let json = format!(
        r#"{{"asset":{{"version":"2.0","generator":"modelgen (rust)"}},"scene":0,"scenes":[{{"nodes":[0],"name":"{name}"}}],"nodes":[{{"mesh":0,"name":"{name}"}}],"meshes":[{{"name":"{name}","primitives":[{}]}}],"materials":[{}],"accessors":[{}],"bufferViews":[{}],"buffers":[{{"byteLength":{}}}]}}"#,
        prim_json.join(","), materials.join(","), accessors.join(","), views.join(","), bin.len()
    );
    let mut json_bytes = json.into_bytes();
    while json_bytes.len() % 4 != 0 { json_bytes.push(b' '); }

    let total = 12 + 8 + json_bytes.len() + 8 + bin.len();
    let mut out: Vec<u8> = Vec::with_capacity(total);
    out.extend(0x46546C67u32.to_le_bytes());          // "glTF"
    out.extend(2u32.to_le_bytes());
    out.extend((total as u32).to_le_bytes());
    out.extend((json_bytes.len() as u32).to_le_bytes());
    out.extend(0x4E4F534Au32.to_le_bytes());          // JSON
    out.extend(&json_bytes);
    out.extend((bin.len() as u32).to_le_bytes());
    out.extend(0x004E4942u32.to_le_bytes());          // BIN\0
    out.extend(&bin);
    fs::write(path, &out).expect("write glb");
    Stats { bytes: total, tris, prims: prims.len(), verts }
}

fn main() {
    let out_dir: PathBuf = env::args().nth(1).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("public/models"));
    fs::create_dir_all(&out_dir).expect("create out dir");

    let builders: [fn(&Tier) -> Layer; 4] = [skeleton, muscles, nerves, vessels];
    let mut manifest = String::from("{\n");
    let mut failed = false;

    for tier in [DESKTOP, MOBILE] {
        for build in builders {
            let (name, prims) = build(&tier);
            let file = format!("{name}{}.glb", tier.name);
            let refs: Vec<(&MatDef, &Mesh)> = prims.iter().map(|(m, mesh)| (*m, mesh)).collect();
            let st = write_glb(&out_dir.join(&file), name, &refs);
            println!("{file:<22} {:>7} tris  {:>6} verts  {:>2} prims  {:>7.1} KB",
                st.tris, st.verts, st.prims, st.bytes as f64 / 1024.0);
            if st.bytes > 10 * 1024 * 1024 || st.tris > 300_000 || st.prims > 100 {
                eprintln!("  OVER BUDGET: {file}");
                failed = true;
            }
            manifest.push_str(&format!(
                "  \"{}\": {{\"file\":\"{}\",\"triangles\":{},\"vertices\":{},\"primitives\":{},\"bytes\":{}}},\n",
                file, file, st.tris, st.verts, st.prims, st.bytes));
        }
    }
    manifest.push_str("  \"_comment\": \"generated by tools/modelgen (rust) — do not edit by hand\"\n}\n");
    fs::write(out_dir.join("manifest.json"), &manifest).expect("write manifest");
    if failed { exit(1); }
}
