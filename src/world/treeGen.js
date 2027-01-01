// Procedural trees for the Mediterranean species found in Gavà, grown branch by branch.
// Each species yields, per LOD, a trunk geometry (bark: trunk, limbs, branches and, near, the twigs) and a crown
// geometry (leaf cards hung on the twigs; trees.js turns them to the camera), plus the proportions trees.js needs to
// fit the model to each measured tree: model height, crown radius and the crown base (where the trunk forks).
//
// Until 2026-12-20 a species was one trunk with a few limbs and ellipsoids filled with large leaf cards: a uniform
// green ball on a stick ("broccoli"), with no branch to see inside nor sky through it, and a bark so dark it read
// black in the shade. Now the skeleton is grown (Weber-Penn style: each level of branches sprouts from its parent at
// an angle, wanders, droops or rises, tapers), the leaves are clusters at the twigs, so the crown has the shape of
// its branches, gaps between them, and its own shade: every leaf card is darkened by the foliage between it and the
// sky (ray marching through a density grid of the crown).
import * as THREE from 'three';

export const SPECIES = ['stone_pine', 'aleppo_pine', 'plane', 'palm', 'broadleaf', 'cypress', 'olive', 'shrub', 'washingtonia'];
// (each model's size, for fitting it to a measured tree, comes from the grown model: buildTree().dims)
// leaf texture per species: 0 plane (big palmate leaves), 1 pine needles, 2 palm frond, 3 cypress sprays, 4 olive,
// 5 small broad leaves (lledoner, melia, tipuana, privet...), 6 shrub (small leathery leaves)
const LEAF_TEX = [1, 1, 0, 2, 5, 3, 4, 6, 2];
// bark texture per species: 0 stone pine plates, 1 grey furrowed (aleppo, olive, cypress), 2 plane camouflage,
// 3 phoenix leaf bases, 4 smooth grey, 5 washingtonia fibre
const BARK_TEX = [0, 1, 2, 3, 4, 1, 1, 4, 5];
const srgb = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
// summer Mediterranean foliage is olive / grey-green in photos (sun-bleached, dusty, sky sheen on waxy needles), not
// lawn green: calibrated on the Street View tour (median foliage pixel about sRGB 79 82 57, blue is never far below)
const CROWN_COL = [
  srgb(0.34, 0.40, 0.29), srgb(0.49, 0.52, 0.41), srgb(0.44, 0.53, 0.33), srgb(0.48, 0.52, 0.38),
  srgb(0.37, 0.45, 0.32), srgb(0.24, 0.30, 0.25), srgb(0.56, 0.58, 0.53), srgb(0.41, 0.48, 0.35), srgb(0.52, 0.55, 0.42),
];
// the bark textures carry the colour; this only nudges each species (palms' trunks are a little warmer, cypress darker)
const BARK_TINT = [1, 0.95, 1, 1, 1, 0.8, 1.0, 0.9, 1];

function rng(seed) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

class Builder {
  constructor() { this.p = []; this.n = []; this.uv = []; this.c = []; this.i = []; this.cen = []; this.crd = []; this.rnd = []; this.cardCur = null; this.rndCur = 0; }
  v(x, y, z, nx, ny, nz, u, w, c) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.uv.push(u, w); this.c.push(c.r, c.g, c.b);
    // leaf cards carry their centre and (half width, half height, in-plane angle): the shader turns them to face the
    // camera; and a random number per card (aRnd) with which each tree leaves out a different few
    const k = this.cardCur;
    if (k) { this.cen.push(k[0], k[1], k[2]); this.crd.push(k[3], k[4], k[5]); } else { this.cen.push(x, y, z); this.crd.push(0, 0, 0); }
    this.rnd.push(this.rndCur);
    return this.p.length / 3 - 1;
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    if (this.crd.some((v) => v !== 0)) {
      g.setAttribute('aCen', new THREE.Float32BufferAttribute(this.cen, 3));
      g.setAttribute('aCard', new THREE.Float32BufferAttribute(this.crd, 3));
      g.setAttribute('aRnd', new THREE.Float32BufferAttribute(this.rnd, 1));
    }
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}

const _t = new THREE.Vector3(), _b = new THREE.Vector3(), _n = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);

// tube along a list of {p: Vector3, r} nodes. ao(y) darkens it near the ground (and limbs inside a crown are darker)
function tube(B, nodes, seg, col, vScale = 0.6, uFix = 0) {
  const base = B.p.length / 3;
  let len = 0;
  const rings = nodes.length;
  for (let k = 0; k < rings; k++) {
    const a = nodes[Math.max(0, k - 1)].p, b = nodes[Math.min(rings - 1, k + 1)].p;
    _t.subVectors(b, a).normalize();
    _n.copy(Math.abs(_t.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : _up).cross(_t).normalize();
    _b.crossVectors(_t, _n);
    if (k > 0) len += nodes[k].p.distanceTo(nodes[k - 1].p);
    const r = nodes[k].r;
    // the bark texture wraps a whole number of times, about one tile per 45 cm of girth (palms: fixed, the leaf
    // bases are as wide as the trunk is round)
    const uRep = uFix || Math.max(1, Math.round(2 * Math.PI * r / 0.45));
    const p = nodes[k].p;
    const ao = nodes[k].ao ?? (0.72 + 0.28 * Math.min(1, (p.y + 0.3) / 1.2));
    for (let j = 0; j <= seg; j++) {
      const ang = j / seg * Math.PI * 2;
      const cx = Math.cos(ang), sx = Math.sin(ang);
      const nx = _n.x * cx + _b.x * sx, ny = _n.y * cx + _b.y * sx, nz = _n.z * cx + _b.z * sx;
      B.v(p.x + nx * r, p.y + ny * r, p.z + nz * r, nx, ny, nz, j / seg * uRep, len / vScale,
        { r: col.r * ao, g: col.g * ao, b: col.b * ao });
    }
  }
  // (counter-clockwise seen from outside. Until 2027-01-01 it was the other way round: what was drawn of a trunk was the
  // inside of its far wall, lit as if the sun were behind it)
  for (let k = 0; k < rings - 1; k++) for (let j = 0; j < seg; j++) {
    const a = base + k * (seg + 1) + j, b = a + seg + 1;
    B.i.push(a, a + 1, b, a + 1, b + 1, b);
  }
}

// a direction `ang` radians away from `axis`, turned `rot` radians around it
function tilt(axis, ang, rot) {
  const u = (Math.abs(axis.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : _up.clone()).cross(axis).normalize();
  const v = new THREE.Vector3().crossVectors(axis, u);
  return axis.clone().multiplyScalar(Math.cos(ang))
    .addScaledVector(u, Math.sin(ang) * Math.cos(rot)).addScaledVector(v, Math.sin(ang) * Math.sin(rot)).normalize();
}

// point, tangent and radius at fraction t of a branch's nodes
function along(nodes, t) {
  const f = THREE.MathUtils.clamp(t, 0, 1) * (nodes.length - 1), k = Math.min(nodes.length - 2, Math.floor(f)), u = f - k;
  const a = nodes[k], b = nodes[k + 1];
  return { p: a.p.clone().lerp(b.p, u), tan: b.p.clone().sub(a.p).normalize(), r: a.r + (b.r - a.r) * u };
}

// ---------------------------------------------------------------- skeleton
// P.levels[l]: { segs, wander (rad per segment), rise (direction change per metre: + up, - droop), taper (radius at
// the tip / at the base), n (children of the level above, per branch), from/to (where along the parent), angle /
// angleVar (rad from the parent's axis), rot (turn between siblings), len (of the parent's length; shape(t) scales it
// by where it sprouts), ratio (radius over the parent's radius there) }
function grow(ctx, p0, dir, len, r0, lvl) {
  const { P, R } = ctx, L = P.levels[lvl];
  const n = L.segs, step = len / n;
  const nodes = [{ p: p0.clone(), r: r0 }];
  const d = dir.clone(), p = p0.clone();
  for (let k = 1; k <= n; k++) {
    d.x += (R() - 0.5) * L.wander; d.z += (R() - 0.5) * L.wander; d.y += (R() - 0.5) * L.wander * 0.5;
    d.y += L.rise * step;
    if (L.minY !== undefined && d.y < L.minY) d.y = L.minY;
    d.normalize();
    p.addScaledVector(d, step);
    nodes.push({ p: p.clone(), r: r0 * (1 - (k / n) * (1 - L.taper)) });
  }
  if (lvl > 0) for (const nd of nodes) nd.ao = 0.62 + 0.2 * Math.min(1, lvl / 3);   // limbs inside the crown are in its shade
  ctx.branches.push({ nodes, lvl });
  const last = lvl + 1 >= P.levels.length;
  if (last) { ctx.twigs.push({ nodes, len }); return; }
  const C = P.levels[lvl + 1];
  const nc = Math.max(C.min ?? 1, Math.round(C.n * (0.75 + R() * 0.5)));
  let rot = R() * Math.PI * 2;
  for (let c = 0; c < nc; c++) {
    const t = C.from + (C.to - C.from) * (nc === 1 ? 0.5 + R() * 0.5 : (c + 0.25 + R() * 0.5) / nc);
    const a = along(nodes, t);
    rot += (C.rot ?? 2.4) + (R() - 0.5) * 0.6;
    const cd = tilt(a.tan, C.angle + (R() - 0.5) * C.angleVar, rot);
    if (C.flat) { cd.y *= C.flat; cd.normalize(); }
    const cl = len * C.len * (C.shape ? C.shape(t) : 1) * (0.8 + R() * 0.4);
    grow(ctx, a.p, cd, Math.max(0.2, cl), Math.max(C.rMin ?? 0.012, a.r * C.ratio), lvl + 1);
  }
  if (L.leaves) ctx.twigs.push({ nodes, len, own: true });     // this level carries leaves along it too
}

// ---------------------------------------------------------------- species
// base: where the trunk starts; trunk: length, radius, lean (deg); y0: crown base used to stretch the trunk only
const DEG = Math.PI / 180;
const BRANCHED = {
  // stone pine (Pinus pinea): tall bare trunk, forks high into a few big limbs that fork again and spread almost
  // flat; needle tufts on the upper ends make the umbrella. Seen from below: limbs and the dark underside of the tufts
  0: {
    trunk: { len: 6.6, r: 0.34, lean: 10, segs: 6, wander: 0.08, rise: 0.0, taper: 0.62 },
    levels: [
      null,
      { n: 4, min: 3, from: 0.88, to: 1.0, angle: 33 * DEG, angleVar: 10 * DEG, len: 0.75, ratio: 0.62, segs: 5, wander: 0.08, rise: 0.0, taper: 0.55 },
      { n: 4, min: 3, from: 0.6, to: 1.0, angle: 55 * DEG, angleVar: 14 * DEG, len: 0.6, ratio: 0.6, segs: 4, wander: 0.12, rise: 0.08, taper: 0.5, flat: 0.35 },
      { n: 9, min: 6, from: 0.25, to: 1.0, angle: 60 * DEG, angleVar: 20 * DEG, len: 0.38, ratio: 0.55, segs: 2, wander: 0.2, rise: 0.5, taper: 0.4, rMin: 0.02 },
    ],
    leaf: { tex: 1, perTwig: 7, size: 1.35, spread: 0.6, tip: 0.6, up: 0.5, stretch: 0.75, upBias: 0.9 },
  },
  // aleppo pine (Pinus halepensis): sinuous trunk that keeps going up, scattered branches all along the upper half,
  // open and irregular crown of tufts with sky through it
  1: {
    trunk: { len: 10.5, r: 0.3, lean: 14, segs: 7, wander: 0.22, rise: 0.02, taper: 0.18 },
    levels: [
      null,
      { n: 9, min: 6, from: 0.38, to: 0.97, angle: 62 * DEG, angleVar: 20 * DEG, len: 0.34, ratio: 0.45, segs: 4, wander: 0.22, rise: 0.06, taper: 0.4, shape: (t) => 1.15 - 0.7 * t },
      { n: 4, min: 2, from: 0.3, to: 1.0, angle: 45 * DEG, angleVar: 20 * DEG, len: 0.5, ratio: 0.5, segs: 2, wander: 0.25, rise: 0.2, taper: 0.4, rMin: 0.02 },
    ],
    leaf: { tex: 1, perTwig: 5, size: 0.9, spread: 0.4, tip: 0.55, up: 0.25, stretch: 0.95, upBias: 0.45 },
  },
  // plane tree (Platanus x acerifolia): straight trunk to 4 m, a crown of a few ascending limbs that branch and
  // spread into a broad dome of big leaves
  2: {
    trunk: { len: 4.4, r: 0.3, lean: 4, segs: 4, wander: 0.05, rise: 0, taper: 0.7 },
    levels: [
      null,
      { n: 4, min: 3, from: 0.82, to: 1.0, angle: 34 * DEG, angleVar: 14 * DEG, len: 1.25, ratio: 0.62, segs: 5, wander: 0.12, rise: 0.0, taper: 0.4 },
      { n: 6, min: 4, from: 0.25, to: 1.0, angle: 46 * DEG, angleVar: 18 * DEG, len: 0.5, ratio: 0.55, segs: 3, wander: 0.18, rise: -0.02, taper: 0.4, shape: (t) => 1.1 - 0.5 * t },
      { n: 5, min: 3, from: 0.2, to: 1.0, angle: 50 * DEG, angleVar: 25 * DEG, len: 0.45, ratio: 0.5, segs: 2, wander: 0.25, rise: 0.0, taper: 0.4, rMin: 0.015 },
    ],
    leaf: { tex: 0, perTwig: 5, size: 1.0, spread: 0.4, tip: 0.2, up: 0.05, stretch: 1, upBias: 0.35 },
  },
  // street broadleaf (lledoner, melia, tipuana, acacia...): short trunk, spreading limbs, a looser rounded crown of
  // small leaves
  4: {
    trunk: { len: 2.3, r: 0.22, lean: 6, segs: 3, wander: 0.06, rise: 0, taper: 0.72 },
    levels: [
      null,
      { n: 3, min: 3, from: 0.75, to: 1.0, angle: 38 * DEG, angleVar: 14 * DEG, len: 1.45, ratio: 0.62, segs: 4, wander: 0.16, rise: 0.0, taper: 0.4 },
      { n: 6, min: 4, from: 0.2, to: 1.0, angle: 50 * DEG, angleVar: 20 * DEG, len: 0.55, ratio: 0.55, segs: 3, wander: 0.2, rise: -0.03, taper: 0.4, shape: (t) => 1.1 - 0.5 * t },
      { n: 4, min: 2, from: 0.25, to: 1.0, angle: 52 * DEG, angleVar: 25 * DEG, len: 0.5, ratio: 0.5, segs: 2, wander: 0.3, rise: 0.0, taper: 0.4, rMin: 0.012 },
    ],
    leaf: { tex: 5, perTwig: 6, size: 0.95, spread: 0.38, tip: 0.2, up: 0.05, stretch: 1, upBias: 0.35 },
  },
  // olive (Olea europaea): short, thick, twisted trunk that splits low, a dense irregular crown of narrow silvery
  // leaves
  6: {
    trunk: { len: 1.2, r: 0.26, lean: 16, segs: 3, wander: 0.3, rise: 0, taper: 0.8 },
    levels: [
      null,
      { n: 3, min: 2, from: 0.6, to: 1.0, angle: 30 * DEG, angleVar: 16 * DEG, len: 1.7, ratio: 0.68, segs: 4, wander: 0.3, rise: 0.0, taper: 0.45 },
      { n: 6, min: 4, from: 0.3, to: 1.0, angle: 48 * DEG, angleVar: 20 * DEG, len: 0.55, ratio: 0.5, segs: 3, wander: 0.3, rise: -0.04, taper: 0.4 },
      { n: 3, min: 2, from: 0.3, to: 1.0, angle: 50 * DEG, angleVar: 25 * DEG, len: 0.5, ratio: 0.5, segs: 2, wander: 0.3, rise: -0.05, taper: 0.4, rMin: 0.012 },
    ],
    leaf: { tex: 4, perTwig: 6, size: 0.85, spread: 0.36, tip: 0.2, up: 0.0, stretch: 1, upBias: 0.3 },
  },
};

// leaf card: quad of size s centred at c with normal n (out of the crown) and colour cc. The quad's own orientation
// is only used for the shadow map: the shader draws it facing the camera
function card(B, c, s, n, cc, R, stretch = 1) {
  const th = R() * Math.PI * 2, ph = (R() - 0.5) * 1.6;
  _t.set(Math.cos(th), 0, Math.sin(th));
  _b.set(-Math.sin(th) * Math.sin(ph), Math.cos(ph), Math.cos(th) * Math.sin(ph));
  const hs = s * 0.5, hb = s * 0.5 * stretch;
  const flip = R() < 0.5;
  const base = B.p.length / 3;
  B.cardCur = [c.x, c.y, c.z, hs, hb, R() * Math.PI * 2];
  B.rndCur = R();
  for (let k = 0; k < 4; k++) {
    const su = (k === 1 || k === 2) ? 1 : -1, sv = k >= 2 ? 1 : -1;
    const x = c.x + _t.x * hs * su + _b.x * hb * sv, y = c.y + _t.y * hs * su + _b.y * hb * sv, z = c.z + _t.z * hs * su + _b.z * hb * sv;
    // bend the vertex normal toward the corner for a rounder look
    const nx = n.x + (x - c.x) * 0.15 / s, ny = n.y + (y - c.y) * 0.15 / s, nz = n.z + (z - c.z) * 0.15 / s;
    const L = Math.hypot(nx, ny, nz);
    B.v(x, y, z, nx / L, ny / L, nz / L, flip ? 1 - (su * 0.5 + 0.5) : su * 0.5 + 0.5, sv * 0.5 + 0.5, cc);
  }
  B.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
  B.cardCur = null; B.rndCur = 0;
}

// light reaching each card from the sky through the rest of the crown: a density grid of the leaves and, from every
// card, a few rays up and sideways. 0 = buried in the middle of the foliage, 1 = on the outside facing the sky
function skyLight(cards) {
  if (!cards.length) return [];
  const lo = new THREE.Vector3(1e9, 1e9, 1e9), hi = new THREE.Vector3(-1e9, -1e9, -1e9);
  for (const k of cards) { lo.min(k.c); hi.max(k.c); }
  lo.subScalar(1); hi.addScalar(1);
  const N = 14, sz = hi.clone().sub(lo).divideScalar(N), grid = new Float32Array(N * N * N);
  const cell = (x, y, z) => {
    const i = Math.floor((x - lo.x) / sz.x), j = Math.floor((y - lo.y) / sz.y), k = Math.floor((z - lo.z) / sz.z);
    return i < 0 || j < 0 || k < 0 || i >= N || j >= N || k >= N ? -1 : (j * N + k) * N + i;
  };
  // leaf area per cell volume, as an optical depth per metre
  const vol = sz.x * sz.y * sz.z;
  for (const k of cards) { const i = cell(k.c.x, k.c.y, k.c.z); if (i >= 0) grid[i] += k.s * k.s * 0.55 / vol; }
  const dirs = [[0, 1, 0], [0.7, 0.7, 0], [-0.7, 0.7, 0], [0, 0.7, 0.7], [0, 0.7, -0.7], [0.94, 0.33, 0], [-0.94, 0.33, 0], [0, 0.33, 0.94], [0, 0.33, -0.94]];
  const wts = [2, 1.2, 1.2, 1.2, 1.2, 0.7, 0.7, 0.7, 0.7];
  const step = Math.min(sz.x, sz.y, sz.z) * 0.8;
  return cards.map((k) => {
    let acc = 0, wsum = 0;
    for (let d = 0; d < dirs.length; d++) {
      let tau = 0;
      // start a little out of the card's own clump
      for (let s = step * 1.2; s < 12; s += step) {
        const i = cell(k.c.x + dirs[d][0] * s, k.c.y + dirs[d][1] * s, k.c.z + dirs[d][2] * s);
        if (i < 0) break;
        tau += grid[i] * step;
      }
      acc += Math.exp(-tau * 0.55) * wts[d]; wsum += wts[d];
    }
    return acc / wsum;
  });
}

// colour of a card: the species' foliage, darker and a little blue where the crown shades it, a little yellow where
// the sky reaches it (sunlit outer leaves)
function leafColour(col, sky, R) {
  // (floor 0.4: leaves deep in a crown still get light scattered through the others; at 0.3 street trees read
  // nearly black-green against the sunlit Street View ones)
  const ao = 0.4 + 0.68 * Math.pow(sky, 0.85);
  const tint = 0.9 + R() * 0.2;
  const warm = THREE.MathUtils.clamp((ao - 0.6) * 1.4, -0.4, 0.4);
  return { r: col.r * ao * tint * (1 + 0.12 * warm), g: col.g * ao * tint, b: col.b * ao * (0.95 + R() * 0.1) * (1 - 0.25 * warm) };
}

function lean(R, maxDeg) {
  const a = R() * Math.PI * 2, d = THREE.MathUtils.degToRad(maxDeg) * (0.3 + 0.7 * R());
  return new THREE.Vector3(Math.cos(a) * Math.sin(d), Math.cos(d), Math.sin(a) * Math.sin(d));
}

// a branched species: grow the skeleton, hang the leaves, shade them
function branched(sp, lod, R, T, C) {
  const P = BRANCHED[sp];
  const bark = new THREE.Color(BARK_TINT[sp], BARK_TINT[sp], BARK_TINT[sp]), leaf = CROWN_COL[sp];
  const tr = P.trunk;
  const ctx = { P: { levels: [tr, ...P.levels.slice(1)] }, R, branches: [], twigs: [] };
  const dir = lean(R, tr.lean);
  grow(ctx, new THREE.Vector3(0, -0.3, 0), dir, tr.len + 0.3, tr.r, 0);
  // trunk flare: the first ring wider, the ground grips it
  const trunkNodes = ctx.branches[0].nodes;
  trunkNodes[0].r *= 1.35;
  const y0 = trunkNodes[trunkNodes.length - 1].p.y;
  // bark: near, every level down to the twigs; mid, trunk and limbs; far, the trunk
  const maxLvl = [99, 1, 0][lod], seg = [[8, 5, 3, 3], [6, 4, 3, 3], [4, 3, 3, 3]][lod];
  for (const b of ctx.branches) {
    if (b.lvl > maxLvl) continue;
    if (lod === 0 && b.lvl >= 3 && R() < 0.8) continue;         // one twig in five: the rest hide in the leaves
    // mid and far: fewer rings along each branch too (the far trunk is three rings: a tree 400 m away is a few pixels)
    const nodes = lod === 0 ? b.nodes : b.nodes.filter((_, i, a) => i === 0 || i === a.length - 1 || i % (lod === 1 ? 2 : 3) === 0);
    tube(T, nodes, seg[Math.min(3, b.lvl)], bark, b.lvl === 0 ? 0.6 : 0.45);
  }
  // leaves: cards along the outer part of each twig, bunched toward its tip
  const L = P.leaf, cards = [];
  for (const tw of ctx.twigs) {
    const n = tw.own ? Math.ceil(L.perTwig / 2) : L.perTwig;
    for (let k = 0; k < n; k++) {
      const t = 1 - Math.pow(R(), 1 + L.tip * 2) * (tw.own ? 0.6 : 0.85);
      const a = along(tw.nodes, t);
      const c = a.p.clone().add(new THREE.Vector3((R() - 0.5) * 2 * L.spread, (R() - 0.3) * 2 * L.spread * 0.7 + L.up * L.spread, (R() - 0.5) * 2 * L.spread));
      cards.push({ c, s: L.size * (0.75 + R() * 0.5) });
    }
  }
  // the crown: centre and size (for the normals, the far cards and trees.js)
  const o = new THREE.Vector3();
  for (const k of cards) o.add(k.c);
  o.divideScalar(Math.max(1, cards.length));
  const rs = cards.map((k) => Math.hypot(k.c.x - o.x, k.c.z - o.z) + k.s * 0.4).sort((a, b) => a - b);
  const rc = rs[Math.floor(rs.length * 0.92)] || 1;
  let top = y0, bottom = 1e9;
  for (const k of cards) { top = Math.max(top, k.c.y + k.s * 0.4); bottom = Math.min(bottom, k.c.y - k.s * 0.4); }
  // crown base for trees.js: where the foliage starts (a few stray low cards aside). Everything under it (trunk and
  // the bare lower limbs) is what gets lengthened or shortened to reach the measured height: a stone pine measured
  // short and wide keeps its umbrella and spreads its limbs instead of losing half its crown
  const lows = cards.map((k) => k.c.y - k.s * 0.4).sort((a, b) => a - b);
  const base = lows.length ? lows[Math.floor(lows.length * 0.06)] : y0;
  const dims = { h: top, rc, y0: Math.max(0.6, base), cx: o.x, cz: o.z };
  if (lod === 2) {
    // far: a few big crossing cards through the crown volume
    const ry = (top - bottom) / 2, cc = new THREE.Vector3(o.x, (top + bottom) / 2, o.z);
    farCrown(C, cc, rc * 0.95, ry, rc * 0.95, leaf, R, 5);
    return dims;
  }
  // mid: one card in three, bigger
  let use = cards;
  if (lod === 1) use = cards.filter((_, i) => i % 3 === 0).map((k) => ({ c: k.c, s: k.s * 1.75 }));
  const sky = skyLight(use);
  const nrm = new THREE.Vector3();
  use.forEach((k, i) => {
    nrm.subVectors(k.c, o); nrm.y *= 0.7; nrm.normalize(); nrm.y += L.upBias; nrm.normalize();
    card(C, k.c, k.s, nrm, leafColour(leaf, sky[i], R), R, L.stretch);
  });
  return dims;
}

// ---------------------------------------------------------------- the older archetypes (palms, cypress, shrubs)
// random point in ellipsoid, biased toward the surface
function inEllipsoid(R, c, rx, ry, rz, bias = 0.55) {
  let x, y, z;
  do { x = R() * 2 - 1; y = R() * 2 - 1; z = R() * 2 - 1; } while (x * x + y * y + z * z > 1);
  const l = Math.hypot(x, y, z) || 1;
  const t = bias + (1 - bias) * Math.cbrt(R());
  return new THREE.Vector3(c.x + x / l * rx * t, c.y + y / l * ry * t, c.z + z / l * rz * t);
}

// cards scattered in a volume, shaded by the sky light through the rest of them
function shadedCards(C, R, pts, col, centre, upBias, stretch = 1) {
  const sky = skyLight(pts), nrm = new THREE.Vector3();
  pts.forEach((k, i) => {
    nrm.subVectors(k.c, k.o || centre); nrm.y *= 0.7; nrm.normalize(); nrm.y += upBias; nrm.normalize();
    card(C, k.c, k.s, nrm, leafColour(col, sky[i], R), R, k.stretch ?? stretch);
  });
}

function farCrown(C, c, rx, ry, rz, col, R, n = 5) {
  const pts = [];
  for (let k = 0; k < n; k++) {
    const p = c.clone().add(new THREE.Vector3((R() - 0.5) * rx * 0.5, (R() - 0.5) * ry * 0.4, (R() - 0.5) * rz * 0.5));
    pts.push({ c: p, s: Math.max(rx, rz) * 1.5, stretch: ry / Math.max(rx, rz) });
  }
  // far cards: no self-shading pass (they are the whole crown), a fixed mid tone
  const nrm = new THREE.Vector3();
  for (const k of pts) {
    nrm.subVectors(k.c, c).normalize(); nrm.y += 0.3; nrm.normalize();
    card(C, k.c, k.s, nrm, leafColour(col, 0.62, R), R, k.stretch);
  }
}

// palm frond: ribbon arching out of the crown top
function frond(B, top, az, el, L, w, segs, col, R, droop = 0.45) {
  const dh = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
  const side = new THREE.Vector3(-dh.z, 0, dh.x);
  const base = B.p.length / 3;
  for (let k = 0; k <= segs; k++) {
    const t = k / segs;
    const ce = Math.cos(el), se = Math.sin(el);
    const p = top.clone().addScaledVector(dh, ce * L * t).add(new THREE.Vector3(0, se * L * t - droop * L * t * t, 0));
    // width tapers to the tip, small at the base (petiole)
    const ww = w * Math.min(1, t * 4) * (1 - t * 0.65);
    // leaflets fold up in a V: lift the edges
    const lift = ww * 0.25;
    const tangent = new THREE.Vector3().copy(dh).multiplyScalar(ce).add(new THREE.Vector3(0, se - 2 * droop * t, 0)).normalize();
    const nrm = new THREE.Vector3().crossVectors(side, tangent).normalize();
    if (nrm.y < 0) nrm.negate();
    // the fronds low in the crown are in the shade of those above
    const ao = (0.5 + 0.5 * Math.min(1, t * 1.4)) * (0.65 + 0.35 * THREE.MathUtils.clamp(el + 0.4, 0, 1));
    const cc = { r: col.r * ao, g: col.g * ao, b: col.b * ao };
    B.v(p.x - side.x * ww, p.y + lift, p.z - side.z * ww, nrm.x, nrm.y + 0.4, nrm.z, 0, t, cc);
    B.v(p.x + side.x * ww, p.y + lift, p.z + side.z * ww, nrm.x, nrm.y + 0.4, nrm.z, 1, t, cc);
  }
  for (let k = 0; k < segs; k++) {
    const a = base + k * 2;
    B.i.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
}

// lod: 0 near, 1 mid, 2 far. Returns { trunk, crown, leafTex, barkTex, dims: { h, rc, y0 } }
export function buildTree(species, lod, seed = 1) {
  const R = rng(seed * 977 + species * 131 + 7);
  const T = new Builder(), C = new Builder();
  const bark = new THREE.Color(BARK_TINT[species], BARK_TINT[species], BARK_TINT[species]), leaf = CROWN_COL[species];
  const seg = [8, 5, 3][lod];
  const cardMul = [1, 0.22, 0][lod];
  const sizeMul = [1, 2.1, 1][lod];
  const far = lod === 2;
  let dims;

  if (BRANCHED[species]) {
    dims = branched(species, lod, R, T, C);
  } else switch (species) {
    case 5: { // cypress: dense narrow spindle
      tube(T, [{ p: new THREE.Vector3(0, -0.3, 0), r: 0.2 }, { p: new THREE.Vector3(0, 2.0, 0), r: 0.14 }], Math.min(seg, 6), bark);
      const cc = new THREE.Vector3(0, 6.3, 0);
      dims = { h: 12, rc: 1.55, y0: 0 };
      if (far) { farCrown(C, cc, 1.5, 6, 1.5, leaf, R, 3); break; }
      const n = Math.round(320 * (lod === 0 ? 1 : 0.22)), pts = [];
      for (let k = 0; k < n; k++) {
        const y = 0.6 + R() * 11.2;
        const prof = 1.55 * Math.pow(Math.sin(Math.PI * Math.min(1, (y - 0.4) / 11.6)), 0.75) * (y < 3 ? 0.85 + y * 0.05 : 1);
        const a = R() * Math.PI * 2, rr = prof * (0.55 + 0.45 * R());
        pts.push({ c: new THREE.Vector3(Math.cos(a) * rr, y, Math.sin(a) * rr), s: 0.72 * (lod === 0 ? 1 : 1.9), o: new THREE.Vector3(0, y, 0) });
      }
      shadedCards(C, R, pts, leaf, cc, 0.15, 1.3);
      break;
    }
    case 7: { // shrub
      const cc = new THREE.Vector3(0, 0.7, 0);
      dims = { h: 1.6, rc: 1.5, y0: 0 };
      if (far) { farCrown(C, cc, 1.5, 0.8, 1.5, leaf, R, 3); break; }
      const pts = [];
      for (let k = 0; k < 3; k++) {
        const c = new THREE.Vector3((R() - .5) * 1.2, 0.6 + R() * 0.3, (R() - .5) * 1.2);
        const n = Math.max(3, Math.round(18 * (lod === 0 ? 1 : 0.22)));
        for (let j = 0; j < n; j++) pts.push({ c: inEllipsoid(R, c, 0.9, 0.6, 0.9), s: 0.9 * sizeMul * (0.8 + R() * 0.4), o: cc.clone().setY(0.2) });
      }
      shadedCards(C, R, pts, leaf, cc, 0.35);
      break;
    }
    case 3: case 8: { // palms: Phoenix (thick, big crown) / Washingtonia (slender, tall, skirt)
      const phoenix = species === 3;
      const H = phoenix ? 7.6 : 14.6;
      const dir = lean(R, phoenix ? 6 : 4);
      const top = dir.clone().multiplyScalar(H);
      const nodes = [];
      for (let k = 0; k <= 8; k++) {
        const t = k / 8;
        nodes.push({ p: dir.clone().multiplyScalar(H * t).add(new THREE.Vector3(Math.sin(t * 3) * 0.15, 0, 0)), r: phoenix ? 0.46 - 0.04 * t + (t > 0.9 ? 0.14 : 0) : 0.34 - 0.1 * t });
      }
      nodes[0].p.y = -0.3; nodes[0].r *= 1.2;
      tube(T, nodes, seg, bark, phoenix ? 0.32 : 0.5, phoenix ? 6 : 3);
      dims = { h: H + (phoenix ? 2.2 : 1.6), rc: phoenix ? 4.2 : 2.6, y0: H - 0.8 };
      const n = phoenix ? [46, 18, 9][lod] : [26, 12, 7][lod];
      const L = phoenix ? 4.4 : 2.6, w = phoenix ? 0.55 : 0.75;
      for (let k = 0; k < n; k++) {
        const az = k * 2.39996 + R() * 0.3;
        const el = THREE.MathUtils.lerp(1.25, -0.35, Math.pow(k / n, 0.8)) + (R() - .5) * 0.2;
        frond(C, top.clone().add(new THREE.Vector3(0, 0.2, 0)), az, el, L * (0.85 + R() * 0.3), w, [7, 4, 2][lod], leaf, R, phoenix ? 0.42 : 0.3);
      }
      if (!phoenix && lod < 2) {
        // skirt of dry hanging leaves
        const dry = srgb(0.43, 0.38, 0.31), pts = [];
        for (let k = 0; k < [34, 12][lod]; k++) {
          const a = R() * Math.PI * 2;
          const p = top.clone().add(new THREE.Vector3(Math.cos(a) * 0.5, -1.1 - R() * 1.6, Math.sin(a) * 0.5));
          pts.push({ c: p, s: 0.8 * sizeMul, o: top.clone().setY(p.y) });
        }
        shadedCards(C, R, pts, dry, top, 0.0, 2.3);
      }
      break;
    }
  }
  void cardMul;
  return { trunk: T.build(), crown: C.build(), leafTex: LEAF_TEX[species], barkTex: BARK_TEX[species], dims };
}

// ---------------------------------------------------------------- textures
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

// leaves are drawn near-white and take their colour from the vertex colours (CROWN_COL, calibrated): the texture
// gives the shapes, the light and dark of each leaf, and the holes
export function makeLeafTextures(renderer) {
  const S = 512;
  const out = [];
  const mk = (draw) => {
    const cv = canvas(S, S); const g = cv.getContext('2d');
    g.clearRect(0, 0, S, S);
    draw(g, rng(out.length + 3));
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
    out.push(t);
  };
  const tone = (l, R, warm = 0) => { const h = R(); return `rgb(${Math.round(255 * Math.min(1, l * (0.96 + h * 0.08 + warm)))},${Math.round(255 * l)},${Math.round(255 * l * (0.84 + h * 0.1))})`; };
  // one leaf blade with its midrib: a gradient from the stalk (darker) to the tip (lighter), the half away from the
  // light a shade darker, like a leaf curved under the sun
  const blade = (g, R, x, y, ang, L, W, shape, l0) => {
    g.save(); g.translate(x, y); g.rotate(ang);
    const gr = g.createLinearGradient(0, 0, L, 0);
    gr.addColorStop(0, tone(l0 * 0.78, R)); gr.addColorStop(1, tone(Math.min(1, l0 * 1.08), R, 0.02));
    g.fillStyle = gr; g.beginPath(); shape(g, L, W); g.fill();
    g.globalAlpha = 0.22; g.fillStyle = 'rgb(0,0,0)'; g.beginPath(); g.rect(0, 0, L, W); g.clip(); g.beginPath(); shape(g, L, W); g.fill();
    g.globalAlpha = 1; g.restore();
    g.save(); g.translate(x, y); g.rotate(ang);
    g.strokeStyle = `rgba(255,255,230,${0.25 + R() * 0.15})`; g.lineWidth = Math.max(1, W * 0.06); g.beginPath(); g.moveTo(L * 0.05, 0); g.lineTo(L * 0.9, 0); g.stroke();
    g.restore();
  };
  const ovate = (serr) => (g, L, W) => {
    g.moveTo(0, 0);
    const n = serr ? 9 : 8;      // (one segment would be a line: the width is 0 at both ends)
    for (let k = 1; k <= n; k++) { const t = k / n, w = W * Math.sin(Math.PI * Math.pow(t, 0.8)) * (serr && k % 2 ? 1.08 : 1); g.lineTo(L * t, -w); }
    for (let k = n; k >= 0; k--) { const t = k / n, w = W * Math.sin(Math.PI * Math.pow(t, 0.8)) * (serr && k % 2 ? 1.08 : 1); g.lineTo(L * t, w); }
    g.closePath();
  };
  const twig = (g, pts, w) => {
    g.strokeStyle = 'rgb(92,78,62)'; g.lineWidth = w; g.lineCap = 'round';
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (const p of pts.slice(1)) g.lineTo(p[0], p[1]); g.stroke();
  };
  // sprigs seen from the front: twigs radiating from the card centre, leaves all along them, filling a ragged disc
  const sprigs = (g, R, n, reach, leavesPer, leafFn, twigW = 2.5) => {
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + (R() - 0.5) * 0.8, L = S * reach * (0.75 + R() * 0.3);
      const mx = S / 2 + Math.cos(a + 0.25) * L * 0.5, my = S / 2 + Math.sin(a + 0.25) * L * 0.5;
      const ex = S / 2 + Math.cos(a) * L, ey = S / 2 + Math.sin(a) * L;
      twig(g, [[S / 2, S / 2], [mx, my], [ex, ey]], twigW);
      for (let j = 0; j < leavesPer; j++) {
        const t = 0.15 + 0.85 * (j + R() * 0.5) / leavesPer;
        const x = t < 0.5 ? S / 2 + (mx - S / 2) * t * 2 : mx + (ex - mx) * (t - 0.5) * 2;
        const y = t < 0.5 ? S / 2 + (my - S / 2) * t * 2 : my + (ey - my) * (t - 0.5) * 2;
        leafFn(x, y, a + (j % 2 ? 1 : -1) * (0.55 + R() * 0.6), t);
      }
    }
  };
  // 0 plane tree: big palmate leaves (five pointed lobes) on long stalks, overlapping
  mk((g, R) => {
    const lobes = (g2, L, W) => {
      const n = 5;
      g2.moveTo(0, 0);
      for (let k = 0; k <= n * 2; k++) {
        const a = -Math.PI * 0.62 + (k / (n * 2)) * Math.PI * 1.24;
        const r = k % 2 === 0 ? L * (0.95 - 0.25 * Math.abs(k / n - 1)) : L * 0.5;
        g2.lineTo(Math.cos(a) * r, Math.sin(a) * r * (W / L) * 1.6);
      }
      g2.closePath();
    };
    sprigs(g, R, 6, 0.36, 3, (x, y, ang) => {
      const L = S * (0.14 + R() * 0.06), sx = x + Math.cos(ang) * L * 0.3, sy = y + Math.sin(ang) * L * 0.3;
      g.strokeStyle = 'rgb(120,110,80)'; g.lineWidth = 2; g.beginPath(); g.moveTo(x, y); g.lineTo(sx, sy); g.stroke();
      blade(g, R, sx, sy, ang, L, L * 0.62, lobes, 0.6 + 0.4 * R());
    }, 4);
  });
  // 1 pine needles: pompoms of long needles at the twig ends, all over the card and overlapping, darker inside and
  // lighter at the tips (no bare centre: a card must read as a clump of needles, not as a ring)
  mk((g, R) => {
    g.lineCap = 'round';
    const tufts = [];
    for (let k = 0; k < 26; k++) { const a = R() * Math.PI * 2, d = Math.sqrt(R()) * S * 0.33; tufts.push([S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d]); }
    g.strokeStyle = 'rgb(80,64,50)'; g.lineWidth = 2;
    for (const [x, y] of tufts) { g.beginPath(); g.moveTo(x + (S / 2 - x) * 0.35, y + (S / 2 - y) * 0.35 + 6); g.lineTo(x, y); g.stroke(); }
    for (let pass = 0; pass < 2; pass++) {
      for (const [x, y] of tufts) {
        for (let j = 0; j < 34; j++) {
          const b = R() * Math.PI * 2, L = S * (0.055 + R() * 0.075) * (pass ? 0.8 : 1);
          const ex = x + Math.cos(b) * L, ey = y + Math.sin(b) * L * 0.85;
          const gr = g.createLinearGradient(x, y, ex, ey);
          const l = (0.5 + R() * 0.35) * (pass ? 1.08 : 0.85);
          gr.addColorStop(0, tone(l * 0.62, R)); gr.addColorStop(1, tone(Math.min(1, l * 1.1), R, 0.03));
          g.strokeStyle = gr; g.lineWidth = 1.5 + R() * 1.2;
          g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo((x + ex) / 2 + (R() - 0.5) * 6, (y + ey) / 2 + 3, ex, ey); g.stroke();
        }
      }
    }
  });
  // 2 palm frond: spine along v (vertical), leaflets angled toward the tip
  mk((g, R) => {
    g.lineCap = 'round';
    for (let y = 4; y < S - 4; y += 5) {
      const t = y / S;
      const L = S * 0.48 * Math.sin(Math.PI * Math.min(1, 0.15 + t * 0.95)) * (0.85 + R() * 0.25);
      for (const sd of [-1, 1]) {
        const l = 0.6 + R() * 0.4;
        const gr = g.createLinearGradient(S / 2, y, S / 2 + sd * L, y);
        gr.addColorStop(0, tone(l * 0.8, R)); gr.addColorStop(1, tone(Math.min(1, l * 1.05), R, 0.02));
        g.strokeStyle = gr; g.lineWidth = 3 + R() * 1.5;
        const droop = 0.25 + R() * 0.25;
        g.beginPath(); g.moveTo(S / 2, y); g.quadraticCurveTo(S / 2 + sd * L * 0.5, y + L * 0.2, S / 2 + sd * L, y + L * droop); g.stroke();
      }
    }
    g.strokeStyle = 'rgb(200,190,140)'; g.lineWidth = 7; g.beginPath(); g.moveTo(S / 2, 0); g.lineTo(S / 2, S); g.stroke();
  });
  // 3 cypress: flattened sprays of tiny scale leaves fanning upwards, a flame-shaped clump with a ragged edge
  mk((g, R) => {
    for (let k = 0; k < 16; k++) {
      const x0 = S * (0.3 + R() * 0.4), y0 = S * (0.78 + R() * 0.12);
      const a0 = -Math.PI / 2 + (R() - 0.5) * 1.2, L = S * (0.32 + R() * 0.3);
      let x = x0, y = y0, a = a0;
      for (let j = 0; j < 30; j++) {
        a += (R() - 0.5) * 0.25 + (-Math.PI / 2 - a) * 0.08;
        x += Math.cos(a) * L / 30; y += Math.sin(a) * L / 30;
        const t = j / 30, w = S * 0.05 * (1 - t * 0.6);
        for (let m = 0; m < 5; m++) {
          const sx = x + (R() - 0.5) * w * 2, sy = y + (R() - 0.5) * w;
          const l = 0.45 + R() * 0.45 + t * 0.12;
          g.fillStyle = tone(Math.min(1, l), R, 0.02);
          g.beginPath(); g.ellipse(sx, sy, S * (0.008 + R() * 0.008), S * (0.014 + R() * 0.01), a + Math.PI / 2 + (R() - 0.5) * 0.6, 0, Math.PI * 2); g.fill();
        }
      }
    }
  });
  // 4 olive: thin twigs with narrow leaves, dark green above and silver below
  mk((g, R) => {
    sprigs(g, R, 9, 0.4, 16, (x, y, ang) => {
      const silver = R() < 0.4;
      blade(g, R, x, y, ang, S * (0.075 + R() * 0.035), S * 0.021, ovate(false), silver ? 0.95 : 0.55 + R() * 0.25);
    }, 2);
  });
  // 5 small broad leaves (lledoner, melia...): ovate, toothed leaves set alternately along twigs
  mk((g, R) => {
    sprigs(g, R, 8, 0.38, 11, (x, y, ang) => {
      blade(g, R, x, y, ang, S * (0.085 + R() * 0.03), S * 0.034, ovate(true), 0.55 + 0.45 * R());
    }, 2.5);
  });
  // 6 shrub (pittosporum, lentisc, oleander, box...): many small leathery leaves on short twigs, dense
  mk((g, R) => {
    sprigs(g, R, 13, 0.42, 20, (x, y, ang) => {
      blade(g, R, x, y, ang, S * (0.042 + R() * 0.02), S * 0.015, ovate(false), 0.5 + 0.5 * R());
    }, 1.8);
  });
  return out;
}

// bark: a colour map and a normal map per kind, painted on a canvas with the same strokes in colour and in height.
// Mean colours of real bark, sRGB ~95-140 (albedo 0.12-0.25): below that trunks go black in the shade (before
// 2026-12-20, ~0.08), above it they glare white or salmon wherever the exposure opens up (a pinewood in shade)
export function makeBarkTextures(renderer) {
  const W = 256, H = 512;
  const out = [];
  const mk = (seed, base, draw) => {
    const cv = canvas(W, H), g = cv.getContext('2d'), hv = canvas(W, H), h = hv.getContext('2d', { willReadFrequently: true });   // (read back once for the normals: keep it on the CPU)
    const R = rng(seed);
    g.fillStyle = base; g.fillRect(0, 0, W, H); h.fillStyle = 'rgb(128,128,128)'; h.fillRect(0, 0, W, H);
    // every shape is drawn three times so that the texture tiles around the trunk and along it
    const both = (fn) => { for (const [dx, dy] of [[0, 0], [-W, 0], [W, 0], [0, -H], [0, H]]) { g.save(); h.save(); g.translate(dx, dy); h.translate(dx, dy); fn(g, h); g.restore(); h.restore(); } };
    draw(R, both, g, h);
    const map = new THREE.CanvasTexture(cv);
    map.wrapS = map.wrapT = THREE.RepeatWrapping; map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = renderer.capabilities.getMaxAnisotropy();
    // normal map from the height (Sobel)
    const hd = h.getImageData(0, 0, W, H).data, nv = canvas(W, H), nctx = nv.getContext('2d'), img = nctx.createImageData(W, H);
    const hf = new Float32Array(W * H), od = img.data;
    for (let i = 0; i < W * H; i++) hf[i] = hd[i * 4] / 255;
    for (let y = 0; y < H; y++) {
      const ym = ((y + H - 1) % H) * W, y0 = y * W, yp = ((y + 1) % H) * W;
      for (let x = 0; x < W; x++) {
        const xm = (x + W - 1) % W, xp = (x + 1) % W;
        const dx = (hf[ym + xp] + 2 * hf[y0 + xp] + hf[yp + xp]) - (hf[ym + xm] + 2 * hf[y0 + xm] + hf[yp + xm]);
        const dy = (hf[yp + xm] + 2 * hf[yp + x] + hf[yp + xp]) - (hf[ym + xm] + 2 * hf[ym + x] + hf[ym + xp]);
        const nx = -dx * 2.2, ny = dy * 2.2, l = Math.sqrt(nx * nx + ny * ny + 1);
        const o = (y0 + x) * 4;
        od[o] = (nx / l * 0.5 + 0.5) * 255; od[o + 1] = (ny / l * 0.5 + 0.5) * 255; od[o + 2] = (1 / l * 0.5 + 0.5) * 255; od[o + 3] = 255;
      }
    }
    nctx.putImageData(img, 0, 0);
    const nrm = new THREE.CanvasTexture(nv);
    nrm.wrapS = nrm.wrapT = THREE.RepeatWrapping; nrm.colorSpace = THREE.NoColorSpace;
    out.push({ map, normalMap: nrm });
  };
  const rgb = (r, g, b, k = 1) => `rgb(${Math.round(r * k)},${Math.round(g * k)},${Math.round(b * k)})`;
  const grey = (v) => `rgb(${v},${v},${v})`;
  // 0 stone pine: thick reddish-brown plates split by deep grey-black fissures running up the trunk
  mk(11, rgb(52, 42, 36), (R, both) => {
    for (let k = 0; k < 150; k++) {
      const x = R() * W, y = R() * H, w = 22 + R() * 30, hh = 40 + R() * 80, k2 = 0.85 + R() * 0.35, hv = 150 + Math.round(R() * 70);
      const pts = []; for (let j = 0; j < 7; j++) { const a = j / 7 * Math.PI * 2; pts.push([Math.cos(a) * w * (0.4 + R() * 0.15), Math.sin(a) * hh * (0.4 + R() * 0.15)]); }
      both((g, h) => {
        g.fillStyle = rgb(116, 80, 62, k2); h.fillStyle = grey(hv);
        for (const c of [g, h]) { c.beginPath(); c.moveTo(x + pts[0][0], y + pts[0][1]); for (const p of pts) c.lineTo(x + p[0], y + p[1]); c.closePath(); c.fill(); }
        g.fillStyle = rgb(140, 100, 78, k2); g.fillRect(x - w * 0.25, y - hh * 0.3, w * 0.3, hh * 0.25);   // flakes lighter where the outer scale fell
      });
    }
  });
  // 1 grey furrowed (aleppo pine, olive, cypress): long grey ridges and dark furrows
  mk(12, rgb(50, 47, 43), (R, both) => {
    for (let k = 0; k < 420; k++) {
      const x = R() * W, y = R() * H, w = 2.5 + R() * 6, hh = 40 + R() * 130, v = 95 + Math.round(R() * 42), hv = 150 + Math.round(R() * 80), rot = (R() - 0.5) * 0.08;
      both((g, h) => { g.fillStyle = rgb(v, v * 0.96, v * 0.9); h.fillStyle = grey(hv); for (const c of [g, h]) { c.beginPath(); c.ellipse(x, y, w, hh / 2, rot, 0, Math.PI * 2); c.fill(); } });
    }
  });
  // 2 plane tree: smooth bark shedding in patches, cream, olive-grey and brown
  mk(13, rgb(136, 132, 108), (R, both) => {
    const cols = [[160, 155, 126], [118, 120, 95], [98, 90, 74], [142, 140, 114]];
    for (let k = 0; k < 120; k++) {
      const x = R() * W, y = R() * H, w = 14 + R() * 34, hh = 14 + R() * 40, c = cols[Math.floor(R() * cols.length)], hv = 120 + Math.round(R() * 30);
      const pts = []; for (let j = 0; j < 9; j++) { const a = j / 9 * Math.PI * 2; pts.push([Math.cos(a) * w * (0.6 + R() * 0.5), Math.sin(a) * hh * (0.6 + R() * 0.5)]); }
      both((g, h) => {
        g.fillStyle = rgb(...c); h.fillStyle = grey(hv);
        for (const cc of [g, h]) { cc.beginPath(); cc.moveTo(x + pts[0][0], y + pts[0][1]); for (const p of pts) cc.lineTo(x + p[0], y + p[1]); cc.closePath(); cc.fill(); }
      });
    }
  });
  // 3 phoenix palm: diamond leaf bases in a spiral, dark gaps between them
  mk(14, rgb(62, 50, 38), (R, both) => {
    const rows = 10, cols = 4;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const x = (i + (j % 2) * 0.5) * W / cols, y = j * H / rows, w = W / cols * 0.48, hh = H / rows * 0.9, k2 = 0.85 + R() * 0.3;   // (all drawn before both())
      both((g, h) => {
        g.fillStyle = rgb(150, 124, 92, k2); h.fillStyle = grey(200);
        for (const c of [g, h]) { c.beginPath(); c.moveTo(x, y - hh * 0.55); c.lineTo(x + w, y); c.lineTo(x, y + hh * 0.55); c.lineTo(x - w, y); c.closePath(); c.fill(); }
        g.fillStyle = rgb(120, 98, 72, k2); g.beginPath(); g.moveTo(x - w * 0.8, y); g.lineTo(x + w * 0.8, y); g.lineTo(x, y + hh * 0.5); g.closePath(); g.fill();
      });
    }
  });
  // 4 smooth grey (lledoner and most street broadleaves): smooth light grey with darker blotches and lenticels
  mk(15, rgb(122, 120, 114), (R, both) => {
    for (let k = 0; k < 90; k++) {
      const x = R() * W, y = R() * H, w = 10 + R() * 30, hh = 8 + R() * 30, v = 95 + Math.round(R() * 46), hv = 124 + Math.round(R() * 12);
      both((g, h) => { g.fillStyle = rgb(v, v, v * 0.95); h.fillStyle = grey(hv); for (const c of [g, h]) { c.beginPath(); c.ellipse(x, y, w, hh, 0, 0, Math.PI * 2); c.fill(); } });
    }
    for (let k = 0; k < 160; k++) {
      const x = R() * W, y = R() * H, w = 4 + R() * 10;
      both((g, h) => { g.fillStyle = rgb(74, 72, 68); h.fillStyle = grey(96); g.fillRect(x, y, w, 1.5); h.fillRect(x, y, w, 1.5); });
    }
  });
  // 5 washingtonia: grey-brown fibre with the rings of old leaf bases
  mk(16, rgb(120, 106, 88), (R, both) => {
    for (let j = 0; j < 22; j++) {
      const y = j * H / 22 + R() * 4;   // (drawn identically in every copy)
      both((g, h) => { g.fillStyle = rgb(86, 76, 62); h.fillStyle = grey(80); g.fillRect(0, y, W, 4); h.fillRect(0, y, W, 4); });
    }
    for (let k = 0; k < 500; k++) {
      const x = R() * W, y = R() * H, v = 100 + Math.round(R() * 60), hv = 140 + Math.round(R() * 60), ex = x + (R() - 0.5) * 6, ey = y + 12 + R() * 14;
      both((g, h) => { g.strokeStyle = rgb(v, v * 0.9, v * 0.75); h.strokeStyle = grey(hv); for (const c of [g, h]) { c.lineWidth = 1.5; c.beginPath(); c.moveTo(x, y); c.lineTo(ex, ey); c.stroke(); } });
    }
  });
  return out;
}
