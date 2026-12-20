// Procedural tree archetypes for the Mediterranean species found in Gavà.
// Each species yields, per LOD, a trunk geometry (bark material) and a crown geometry (leaf cards).
import * as THREE from 'three';

export const SPECIES = ['stone_pine', 'aleppo_pine', 'plane', 'palm', 'broadleaf', 'cypress', 'olive', 'shrub', 'washingtonia'];
// reference size of each archetype (height, crown radius) in metres
export const REF = [
  [12, 5.5], [12, 4.2], [14, 5.0], [10, 4.5], [8, 4.0], [12, 1.5], [5, 3.0], [1.6, 1.5], [16, 2.6],
];
// leaf texture per species: 0 broad, 1 needle, 2 frond, 3 scale, 4 olive
const LEAF_TEX = [1, 1, 0, 2, 0, 3, 4, 0, 2];
const srgb = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
// summer Mediterranean foliage is olive / grey-green in photos (sun-bleached, dusty, sky sheen on waxy needles), not
// lawn green: calibrated on the Street View tour (median foliage pixel about sRGB 79 82 57, blue is never far below)
const CROWN_COL = [
  srgb(0.38, 0.43, 0.33), srgb(0.49, 0.52, 0.41), srgb(0.44, 0.53, 0.33), srgb(0.48, 0.52, 0.38),
  srgb(0.37, 0.45, 0.32), srgb(0.24, 0.30, 0.25), srgb(0.56, 0.58, 0.53), srgb(0.41, 0.48, 0.35), srgb(0.52, 0.55, 0.42),
];
const BARK_COL = [
  srgb(0.50, 0.36, 0.28), srgb(0.55, 0.50, 0.46), srgb(0.72, 0.68, 0.58), srgb(0.52, 0.42, 0.32),
  srgb(0.38, 0.33, 0.29), srgb(0.40, 0.32, 0.25), srgb(0.55, 0.52, 0.47), srgb(0.38, 0.33, 0.26), srgb(0.55, 0.47, 0.38),
];

function rng(seed) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

class Builder {
  constructor() { this.p = []; this.n = []; this.uv = []; this.c = []; this.i = []; this.cen = []; this.crd = []; this.cardCur = null; }
  v(x, y, z, nx, ny, nz, u, w, c) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.uv.push(u, w); this.c.push(c.r, c.g, c.b);
    // leaf cards carry their centre and (half width, half height, in-plane angle): the shader turns them to face the camera
    const k = this.cardCur;
    if (k) { this.cen.push(k[0], k[1], k[2]); this.crd.push(k[3], k[4], k[5]); } else { this.cen.push(x, y, z); this.crd.push(0, 0, 0); }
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
    }
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}

const _t = new THREE.Vector3(), _b = new THREE.Vector3(), _n = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);

// tube along a list of {p: Vector3, r} nodes
function tube(B, nodes, seg, col, vScale = 0.6) {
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
    const uRep = Math.max(1, Math.round(2 * Math.PI * r / 0.45));
    for (let j = 0; j <= seg; j++) {
      const ang = j / seg * Math.PI * 2;
      const cx = Math.cos(ang), sx = Math.sin(ang);
      const nx = _n.x * cx + _b.x * sx, ny = _n.y * cx + _b.y * sx, nz = _n.z * cx + _b.z * sx;
      const p = nodes[k].p;
      const ao = 0.55 + 0.45 * Math.min(1, (p.y + 0.3) / 1.5);
      B.v(p.x + nx * r, p.y + ny * r, p.z + nz * r, nx, ny, nz, j / seg * uRep, len / vScale,
        { r: col.r * ao, g: col.g * ao, b: col.b * ao });
    }
  }
  for (let k = 0; k < rings - 1; k++) for (let j = 0; j < seg; j++) {
    const a = base + k * (seg + 1) + j, b = a + seg + 1;
    B.i.push(a, b, a + 1, a + 1, b, b + 1);
  }
}

// curved branch from p0 heading to p1 with radius r0→r1
function branch(B, p0, p1, r0, r1, seg, col, R, bend = 0.25, steps = 4) {
  const mid = p0.clone().lerp(p1, 0.5);
  mid.y += p0.distanceTo(p1) * bend * 0.5;
  mid.x += (R() - 0.5) * bend; mid.z += (R() - 0.5) * bend;
  const nodes = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const p = new THREE.Vector3()
      .addScaledVector(p0, (1 - t) * (1 - t)).addScaledVector(mid, 2 * t * (1 - t)).addScaledVector(p1, t * t);
    nodes.push({ p, r: r0 + (r1 - r0) * t });
  }
  tube(B, nodes, seg, col);
}

// leaf card: quad of size s centred at c, random orientation, normals pointing out of the crown centre o
function card(B, c, s, o, col, R, aoLow, aoHigh, upBias = 0.35, stretch = 1, clumpLit = 1) {
  // random plane orientation
  const th = R() * Math.PI * 2, ph = (R() - 0.5) * 1.6;
  _t.set(Math.cos(th), 0, Math.sin(th));
  _b.set(-Math.sin(th) * Math.sin(ph), Math.cos(ph), Math.cos(th) * Math.sin(ph));
  _n.subVectors(c, o); _n.y *= 0.7; _n.normalize(); _n.y += upBias; _n.normalize();
  // ambient occlusion: darker toward the crown interior and underside
  const dIn = Math.min(1, c.distanceTo(o) / Math.max(s * 1.5, 0.01));
  const ao = aoLow + (aoHigh - aoLow) * Math.min(1, 0.45 * dIn + 0.55 * THREE.MathUtils.clamp(_n.y * 0.5 + 0.5, 0, 1));
  const tint = 0.9 + R() * 0.2;
  // deeper contrast than a plain multiply: shaded leaves go dark and a little blue, sunlit ones a little yellow
  const aoC = Math.pow(ao * clumpLit, 1.35);
  const warm = THREE.MathUtils.clamp((aoC - 0.55) * 1.5, -0.4, 0.4);
  const cc = { r: col.r * aoC * tint * (1 + 0.12 * warm), g: col.g * aoC * tint, b: col.b * aoC * (0.95 + R() * 0.1) * (1 - 0.25 * warm) };
  const hs = s * 0.5, hb = s * 0.5 * stretch;
  const flip = R() < 0.5;
  const base = B.p.length / 3;
  B.cardCur = [c.x, c.y, c.z, hs, hb, R() * Math.PI * 2];
  for (let k = 0; k < 4; k++) {
    const su = (k === 1 || k === 2) ? 1 : -1, sv = k >= 2 ? 1 : -1;
    const x = c.x + _t.x * hs * su + _b.x * hb * sv, y = c.y + _t.y * hs * su + _b.y * hb * sv, z = c.z + _t.z * hs * su + _b.z * hb * sv;
    // bend vertex normal slightly toward the corner for a rounder look
    const nx = _n.x + (x - c.x) * 0.15 / s, ny = _n.y + (y - c.y) * 0.15 / s, nz = _n.z + (z - c.z) * 0.15 / s;
    const L = Math.hypot(nx, ny, nz);
    B.v(x, y, z, nx / L, ny / L, nz / L, flip ? 1 - (su * 0.5 + 0.5) : su * 0.5 + 0.5, sv * 0.5 + 0.5, cc);
  }
  B.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
  B.cardCur = null;
}

// random point in ellipsoid, biased toward the surface
function inEllipsoid(R, c, rx, ry, rz, bias = 0.55) {
  let x, y, z;
  do { x = R() * 2 - 1; y = R() * 2 - 1; z = R() * 2 - 1; } while (x * x + y * y + z * z > 1);
  const l = Math.hypot(x, y, z) || 1;
  const t = bias + (1 - bias) * Math.cbrt(R());
  return new THREE.Vector3(c.x + x / l * rx * t, c.y + y / l * ry * t, c.z + z / l * rz * t);
}

function clumpCards(B, R, centre, rx, ry, rz, n, size, crownCentre, col, ao = [0.45, 1.05], upBias = 0.35) {
  for (let k = 0; k < n; k++) {
    const p = inEllipsoid(R, centre, rx, ry, rz);
    // a clump shades its own underside and far side: darker leaves low in the clump, sunlit ones on top
    const dy = THREE.MathUtils.clamp((p.y - centre.y) / Math.max(ry, 0.01), -1, 1);
    const lit = 0.62 + 0.43 * (0.5 + 0.5 * dy);
    card(B, p, size * (0.8 + R() * 0.4), crownCentre, col, R, ao[0], ao[1], upBias, 1, lit);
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
    const ao = 0.55 + 0.5 * Math.min(1, t * 1.4);
    const cc = { r: col.r * ao, g: col.g * ao, b: col.b * ao };
    B.v(p.x - side.x * ww, p.y + lift, p.z - side.z * ww, nrm.x, nrm.y + 0.4, nrm.z, 0, t, cc);
    B.v(p.x + side.x * ww, p.y + lift, p.z + side.z * ww, nrm.x, nrm.y + 0.4, nrm.z, 1, t, cc);
  }
  for (let k = 0; k < segs; k++) {
    const a = base + k * 2;
    B.i.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
}

function lean(R, maxDeg) {
  const a = R() * Math.PI * 2, d = THREE.MathUtils.degToRad(maxDeg) * R();
  return new THREE.Vector3(Math.cos(a) * Math.sin(d), Math.cos(d), Math.sin(a) * Math.sin(d));
}

// lod: 0 near, 1 mid, 2 far
export function buildTree(species, lod, seed = 1) {
  const R = rng(seed * 977 + species * 131 + 7);
  const T = new Builder(), C = new Builder();
  const bark = BARK_COL[species], leaf = CROWN_COL[species];
  const seg = [8, 5, 3][lod];
  const cardMul = [1, 0.22, 0][lod];
  // broad-leaf sprigs are lobed (smaller than their card): larger cards keep the crown as dense as the real ones
  const sizeMul = [1, 2.1, 1][lod] * (LEAF_TEX[species] === 0 ? 1.25 : 1);
  // limbs inside a crown are in its shade, never lit like the trunk
  const barkIn = { r: bark.r * 0.55, g: bark.g * 0.55, b: bark.b * 0.55 };
  const far = lod === 2;
  const O = new THREE.Vector3();

  const farCrown = (c, rx, ry, rz, n = 5) => {
    // a few big crossing cards through the crown volume
    for (let k = 0; k < n; k++) {
      const p = c.clone().add(new THREE.Vector3((R() - 0.5) * rx * 0.5, (R() - 0.5) * ry * 0.4, (R() - 0.5) * rz * 0.5));
      card(C, p, Math.max(rx, rz) * 1.5, c, leaf, R, 0.6, 1.0, 0.3, ry / Math.max(rx, rz));
    }
  };

  switch (species) {
    case 0: { // stone pine: tall bare leaning trunk, umbrella of flat clumps
      const dir = lean(R, 14);
      const top = dir.clone().multiplyScalar(7.2);
      const curve = top.clone().multiplyScalar(0.5).add(new THREE.Vector3((R() - .5) * .6, 0, (R() - .5) * .6));
      tube(T, [{ p: new THREE.Vector3(0, -0.3, 0), r: 0.32 }, { p: curve, r: 0.24 }, { p: top, r: 0.18 }], seg, bark);
      const cc = new THREE.Vector3(top.x, 9.9, top.z);
      if (far) { farCrown(cc, 5.2, 2.2, 5.2, 4); break; }
      const nClump = 8;
      for (let k = 0; k <= nClump; k++) {
        const a = k / nClump * Math.PI * 2 + R() * 0.5, rd = k === nClump ? 0 : 2.9 + R() * 1.2;
        const c = new THREE.Vector3(cc.x + Math.cos(a) * rd, k === nClump ? 10.6 : 9.3 + R() * 1.0, cc.z + Math.sin(a) * rd);
        if (lod === 0 || k < 4) branch(T, top, c.clone().setY(c.y - 0.6), 0.14, 0.05, Math.max(3, seg - 3), barkIn, R, 0.3, lod === 0 ? 4 : 2);
        clumpCards(C, R, c, 2.4 + R() * 0.4, 0.95 + R() * 0.25, 2.4 + R() * 0.4, Math.round(52 * cardMul), 1.7 * sizeMul, cc.clone().setY(8.6), leaf, [0.4, 1.05], 0.55);
      }
      break;
    }
    case 1: { // aleppo pine: sinuous trunk, open irregular crown
      const dir = lean(R, 18);
      const nodes = [];
      for (let k = 0; k <= 4; k++) {
        const t = k / 4;
        nodes.push({ p: dir.clone().multiplyScalar(9 * t).add(new THREE.Vector3(Math.sin(t * 5 + R()) * 0.4, 0, Math.cos(t * 4) * 0.3)), r: 0.28 - 0.18 * t });
      }
      nodes[0].p.y = -0.3;
      tube(T, nodes, seg, bark);
      const cc = nodes[3].p.clone().setY(8);
      if (far) { farCrown(cc, 4, 3, 4, 4); break; }
      for (let k = 0; k < 8; k++) {
        const from = nodes[2 + (k % 3)].p;
        const a = R() * Math.PI * 2, rd = 1.5 + R() * 2.2;
        const c = new THREE.Vector3(cc.x + Math.cos(a) * rd, 6.5 + R() * 4.5, cc.z + Math.sin(a) * rd);
        if (lod === 0 || k % 2 === 0) branch(T, from, c, 0.1, 0.04, Math.max(3, seg - 3), barkIn, R, 0.2, lod === 0 ? 4 : 2);
        clumpCards(C, R, c, 1.5 + R() * 0.4, 1.0, 1.5 + R() * 0.4, Math.round(26 * cardMul), 1.2 * sizeMul, cc, leaf, [0.45, 1.05], 0.4);
      }
      break;
    }
    case 2: case 4: case 6: { // plane tree / generic broadleaf / olive: trunk, limbs, rounded lumpy crown
      const P = species === 2 ? { tH: 4.2, r0: 0.3, cY: 9.0, rx: 4.8, ry: 4.4, n: 280, s: 1.6, limbs: 4 }
        : species === 4 ? { tH: 2.2, r0: 0.24, cY: 5.0, rx: 3.9, ry: 2.9, n: 230, s: 1.3, limbs: 3 }
          : { tH: 1.4, r0: 0.22, cY: 3.2, rx: 2.9, ry: 1.7, n: 150, s: 1.0, limbs: 3 };
      const dir = lean(R, species === 6 ? 20 : 6);
      const top = dir.clone().multiplyScalar(P.tH);
      const twist = species === 6 ? 0.35 : 0.1;
      tube(T, [{ p: new THREE.Vector3(0, -0.3, 0), r: P.r0 * 1.15 }, { p: top.clone().multiplyScalar(0.5).add(new THREE.Vector3(twist * (R() - .5), 0, twist * (R() - .5))), r: P.r0 }, { p: top, r: P.r0 * 0.8 }], seg, bark);
      const cc = new THREE.Vector3(top.x, P.cY, top.z);
      if (far) { farCrown(cc, P.rx, P.ry, P.rx, 5); break; }
      for (let k = 0; k < P.limbs; k++) {
        const a = k / P.limbs * Math.PI * 2 + R();
        const end = new THREE.Vector3(cc.x + Math.cos(a) * P.rx * 0.45, P.cY + P.ry * (0.1 + R() * 0.3), cc.z + Math.sin(a) * P.rx * 0.45);
        branch(T, top, end, P.r0 * 0.6, 0.05, Math.max(3, seg - 3), barkIn, R, 0.3, lod === 0 ? 4 : 2);
      }
      const nClump = lod === 0 ? 11 : 6;
      for (let k = 0; k < nClump; k++) {
        const c = inEllipsoid(R, cc, P.rx * 0.62, P.ry * 0.62, P.rx * 0.62, 0.3);
        clumpCards(C, R, c, P.rx * 0.45, P.ry * 0.45, P.rx * 0.45, Math.round(P.n / nClump * cardMul * (lod === 0 ? 1 : 11 / 6)), P.s * sizeMul, cc, leaf);
      }
      break;
    }
    case 5: { // cypress: dense narrow spindle
      tube(T, [{ p: new THREE.Vector3(0, -0.3, 0), r: 0.2 }, { p: new THREE.Vector3(0, 2.0, 0), r: 0.14 }], Math.min(seg, 6), bark);
      const cc = new THREE.Vector3(0, 6.3, 0);
      if (far) { farCrown(cc, 1.5, 6, 1.5, 3); break; }
      const n = Math.round(170 * cardMul);
      for (let k = 0; k < n; k++) {
        const y = 0.6 + R() * 11.2;
        const prof = 1.55 * Math.pow(Math.sin(Math.PI * Math.min(1, (y - 0.4) / 11.6)), 0.75) * (y < 3 ? 0.85 + y * 0.05 : 1);
        const a = R() * Math.PI * 2, rr = prof * (0.55 + 0.45 * R());
        const p = new THREE.Vector3(Math.cos(a) * rr, y, Math.sin(a) * rr);
        card(C, p, 1.0 * sizeMul, new THREE.Vector3(0, y, 0), leaf, R, 0.45, 1.0, 0.15, 1.3);
      }
      break;
    }
    case 7: { // shrub
      const cc = new THREE.Vector3(0, 0.7, 0);
      if (far) { farCrown(cc, 1.5, 0.8, 1.5, 3); break; }
      for (let k = 0; k < 3; k++) {
        const c = new THREE.Vector3((R() - .5) * 1.2, 0.6 + R() * 0.3, (R() - .5) * 1.2);
        clumpCards(C, R, c, 0.9, 0.6, 0.9, Math.max(3, Math.round(18 * cardMul)), 0.9 * sizeMul, cc.clone().setY(0.2), leaf);
      }
      break;
    }
    case 3: case 8: { // palms: Phoenix (thick, big crown) / Washingtonia (slender, tall, skirt)
      const phoenix = species === 3;
      const H = phoenix ? 7.6 : 14.6;
      const dir = lean(R, phoenix ? 6 : 4);
      const top = dir.clone().multiplyScalar(H);
      const nodes = [];
      for (let k = 0; k <= 6; k++) {
        const t = k / 6;
        nodes.push({ p: dir.clone().multiplyScalar(H * t).add(new THREE.Vector3(Math.sin(t * 3) * 0.15, 0, 0)), r: phoenix ? 0.48 - 0.05 * t + (t > 0.9 ? 0.12 : 0) : 0.34 - 0.1 * t });
      }
      nodes[0].p.y = -0.3; nodes[0].r *= 1.15;
      tube(T, nodes, seg, bark, 0.35);
      const n = phoenix ? [46, 18, 9][lod] : [26, 12, 7][lod];
      const L = phoenix ? 4.4 : 2.6, w = phoenix ? 0.55 : 0.75;
      for (let k = 0; k < n; k++) {
        const az = k * 2.39996 + R() * 0.3;
        const el = THREE.MathUtils.lerp(1.25, -0.35, Math.pow(k / n, 0.8)) + (R() - .5) * 0.2;
        frond(C, top.clone().add(new THREE.Vector3(0, 0.2, 0)), az, el, L * (0.85 + R() * 0.3), w, [7, 4, 2][lod], leaf, R, phoenix ? 0.42 : 0.3);
      }
      if (!phoenix && lod < 2) {
        // skirt of dry hanging leaves
        const dry = { r: 0.55, g: 0.45, b: 0.32 };
        for (let k = 0; k < [30, 10][lod]; k++) {
          const a = R() * Math.PI * 2;
          const p = top.clone().add(new THREE.Vector3(Math.cos(a) * 0.55, -1.0 - R() * 1.4, Math.sin(a) * 0.55));
          card(C, p, 1.1 * sizeMul, top.clone().setY(p.y), dry, R, 0.5, 0.9, 0.0, 1.6);
        }
      }
      break;
    }
  }
  return { trunk: T.build(), crown: C.build(), leafTex: LEAF_TEX[species] };
}

// ---------------------------------------------------------------- textures
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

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
  const shade = (R, lo = 0.62, hi = 1.0) => { const l = lo + (hi - lo) * R(); const h = R(); return `rgb(${Math.round(255 * l * (0.95 + h * 0.08))},${Math.round(255 * l)},${Math.round(255 * l * (0.85 + h * 0.1))})`; };
  // 0 broad leaves
  mk((g, R) => {
    // a sprig with a lobed, ragged outline: cards facing the camera must never read as discs on the crown edge
    const ph = [R(), R(), R()].map((v) => v * Math.PI * 2);
    const rad = (a) => S * (0.27 + 0.09 * Math.sin(3 * a + ph[0]) + 0.06 * Math.sin(5 * a + ph[1]) + 0.04 * Math.sin(8 * a + ph[2]));
    g.strokeStyle = 'rgba(70,55,40,1)'; g.lineWidth = 2.5;
    for (let k = 0; k < 7; k++) { const a = R() * Math.PI * 2, r = rad(a) * 0.85; g.beginPath(); g.moveTo(S / 2, S / 2); g.quadraticCurveTo(S / 2 + Math.cos(a + 0.3) * r * 0.5, S / 2 + Math.sin(a + 0.3) * r * 0.5, S / 2 + Math.cos(a) * r, S / 2 + Math.sin(a) * r); g.stroke(); }
    for (let k = 0; k < 250; k++) {
      const a = R() * Math.PI * 2, d = Math.sqrt(R()) * rad(a);
      const x = S / 2 + Math.cos(a) * d, y = S / 2 + Math.sin(a) * d;
      const L = 26 + R() * 22, W = L * (0.45 + R() * 0.2);
      g.save(); g.translate(x, y); g.rotate(R() * Math.PI * 2);
      // leaves deeper in the sprig sit in its own shade
      g.fillStyle = shade(R, 0.5 + 0.25 * (1 - d / rad(a)), 1.0); g.beginPath(); g.ellipse(0, 0, L / 2, W / 2, 0, 0, Math.PI * 2); g.fill();
      g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(-L / 2, 0); g.lineTo(L / 2, 0); g.stroke();
      g.restore();
    }
  });
  // 1 pine needles: fascicles radiating from twig points
  mk((g, R) => {
    g.lineCap = 'round';
    for (let k = 0; k < 120; k++) {
      const a = R() * Math.PI * 2, d = Math.sqrt(R()) * S * 0.38;
      const x = S / 2 + Math.cos(a) * d, y = S / 2 + Math.sin(a) * d;
      g.strokeStyle = 'rgb(110,85,60)'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(S / 2 + Math.cos(a) * d * 0.5, S / 2 + Math.sin(a) * d * 0.5); g.lineTo(x, y); g.stroke();
      for (let j = 0; j < 26; j++) {
        const b = R() * Math.PI * 2, L = 20 + R() * 30;
        g.strokeStyle = shade(R, 0.55, 0.95); g.lineWidth = 1.6 + R();
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(b) * L, y + Math.sin(b) * L); g.stroke();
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
        g.strokeStyle = shade(R, 0.6, 1.0); g.lineWidth = 3 + R() * 1.5;
        const droop = 0.25 + R() * 0.25;
        g.beginPath(); g.moveTo(S / 2, y); g.quadraticCurveTo(S / 2 + sd * L * 0.5, y + L * 0.2, S / 2 + sd * L, y + L * droop); g.stroke();
      }
    }
    g.strokeStyle = 'rgb(200,190,140)'; g.lineWidth = 7; g.beginPath(); g.moveTo(S / 2, 0); g.lineTo(S / 2, S); g.stroke();
  });
  // 3 cypress scales: dense small blobs
  mk((g, R) => {
    for (let k = 0; k < 1400; k++) {
      const a = R() * Math.PI * 2, d = Math.sqrt(R()) * S * 0.45;
      g.fillStyle = shade(R, 0.5, 0.95);
      g.beginPath(); g.ellipse(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d * 1.1, 6 + R() * 6, 9 + R() * 8, R() * 3, 0, Math.PI * 2); g.fill();
    }
  });
  // 4 olive: narrow silvery leaves
  mk((g, R) => {
    g.strokeStyle = 'rgba(80,70,55,1)'; g.lineWidth = 2;
    for (let k = 0; k < 9; k++) { g.beginPath(); g.moveTo(S / 2, S / 2); g.lineTo(S / 2 + (R() - .5) * S * 0.85, S / 2 + (R() - .5) * S * 0.85); g.stroke(); }
    for (let k = 0; k < 420; k++) {
      const a = R() * Math.PI * 2, d = Math.sqrt(R()) * S * 0.43;
      g.save(); g.translate(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d); g.rotate(R() * Math.PI * 2);
      const silver = R() < 0.4;
      g.fillStyle = silver ? 'rgb(225,230,215)' : shade(R, 0.6, 0.9);
      g.beginPath(); g.ellipse(0, 0, 16 + R() * 8, 3.5 + R() * 1.5, 0, 0, Math.PI * 2); g.fill();
      g.restore();
    }
  });
  return out;
}

export function makeBarkTexture(renderer) {
  const W = 256, H = 512;
  const cv = canvas(W, H); const g = cv.getContext('2d');
  const R = rng(99);
  g.fillStyle = 'rgb(150,150,150)'; g.fillRect(0, 0, W, H);
  // plates and fissures
  for (let k = 0; k < 260; k++) {
    const x = R() * W, y = R() * H, w = 18 + R() * 40, h = 30 + R() * 90;
    const l = Math.round(120 + R() * 90);
    g.fillStyle = `rgb(${l},${l},${l})`;
    g.fillRect(x, y, w, h); g.fillRect(x - W, y, w, h); g.fillRect(x, y - H, w, h);
  }
  g.strokeStyle = 'rgba(40,40,40,0.8)';
  for (let k = 0; k < 90; k++) {
    g.lineWidth = 1 + R() * 3;
    const x = R() * W; let y = R() * H;
    g.beginPath(); g.moveTo(x, y);
    for (let j = 0; j < 6; j++) { y += 12 + R() * 20; g.lineTo(x + (R() - .5) * 10, y); }
    g.stroke();
  }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
