// Escalators and stairs of Carrer de J. Fiveller, beside Woodpecker's (Av. de l'Eramprunyà), up to the Parc
// Arqueològic Mines de Gavà: two flights, each an outdoor escalator (glass balustrades, black handrails, moving
// aluminium steps, stainless deck and floor plates) beside a 35-step stair with a white concrete parapet and
// stainless handrails; a landing between the flights and a deck at the top. Plan from OpenStreetMap (ways
// 1024201388/89 escalators, 1024201391/92 steps); levels from the game's terrain at the street, landing and top.
import * as THREE from 'three';
import { facadeFrame, Kit, landmarkTex, aoMat } from '../landmarks.js';

const FLIGHTS = [
  // shift: metres east of the OSM line, onto the gap between the AMB-surveyed retaining wall and the stair wall;
  // stairC: stair centre (m east of the OSM escalator line) where the survey's rails put it
  { a: [-1565.0, -1999.4], b: [-1570.1, -2013.1], yb: 41.2, yt: 46.45, stairs: [[-1562.5, -2000.1], [-1567.0, -2014.0]], steps: 35, shift: 0.65, stairC: 3.0 },
  { a: [-1566.9, -2019.6], b: [-1572.8, -2037.0], yb: 46.45, yt: 51.55, stairs: [[-1568.9, -2018.9], [-1575.4, -2038.5]], steps: 35, shift: 0.3 },
];
// landing between the flights and deck at the top: rectangles in a flight's frame (s past its end, w across)
const LANDINGS = [
  { flight: 0, s: [-1.2, 6.0], w: [-1.0, 5.6], y: 46.45 },
  { flight: 1, s: [-4.0, 3.6], w: [-4.1, 1.2], y: 51.55 },
];
const STEP = 0.4, PLATE_B = 1.2, PLATE_T = 1.6, FLAT = 1.0, LT = 1.0;
const W_SKIRT = 0.505, W_GLASS = 0.6, W_OUT = 0.82, R_NEWEL = 0.42, SPEED = 0.45;

let MATS = null;
function materials() {
  if (MATS) return MATS;
  const glass = new THREE.MeshStandardMaterial({ color: 0xd2e0da, roughness: 0.08, metalness: 0, transparent: true, opacity: 0.16, envMapIntensity: 0.5, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: false });
  glass.userData.noShadow = true;
  MATS = {
    concrete: aoMat(new THREE.MeshStandardMaterial({ color: 0xd7d3cb, roughness: 0.88 })),
    paving: aoMat(new THREE.MeshStandardMaterial({ color: 0xa9a7a1, roughness: 0.8 })),
    nosing: aoMat(new THREE.MeshStandardMaterial({ color: 0x5d5c59, roughness: 0.7 })),
    steel: aoMat(new THREE.MeshStandardMaterial({ color: 0xc4c6c6, roughness: 0.42, metalness: 0.75 })),
    clad: aoMat(new THREE.MeshStandardMaterial({ color: 0x9da1a4, roughness: 0.55, metalness: 0.35 })),
    plate: aoMat(new THREE.MeshStandardMaterial({ map: landmarkTex('esc_plate.webp', { repeat: true }), roughness: 0.55, metalness: 0.6 })),
    step: aoMat(new THREE.MeshStandardMaterial({ map: landmarkTex('esc_step.webp'), roughness: 0.5, metalness: 0.2 })),
    comb: aoMat(new THREE.MeshStandardMaterial({ color: 0xe0b020, roughness: 0.5, metalness: 0.2 })),
    rubber: aoMat(new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.55 })),
    glass,
  };
  return MATS;
}

// nosing line of an escalator: flat, a 1 m transition, the incline, a transition, flat
function profile(L, yb, yt) {
  const rise = yt - yb, sb = PLATE_B + FLAT;
  const fixed = sb + LT + FLAT + PLATE_T;
  let tan = Math.tan(THREE.MathUtils.degToRad(30));
  if (fixed + rise / tan > L) tan = Math.min(Math.tan(THREE.MathUtils.degToRad(35)), rise / (L - fixed));
  const s2 = sb + rise / tan, s3 = s2 + LT, sSteps = s3 + FLAT, sEnd = sSteps + PLATE_T;
  const y = (s) => {
    if (s <= sb) return yb;
    if (s <= sb + LT) return yb + tan * (s - sb) ** 2 / (2 * LT);
    if (s <= s2) return yb + tan * (s - sb - LT / 2);
    if (s <= s3) return yt - tan * (s3 - s) ** 2 / (2 * LT);
    return yt;
  };
  return { y, sSteps, sEnd, tan };
}

// vertical strip in the (s, y) plane at lateral w: samples [s, yBottom, yTop]; faces +w (flip for -w)
function ribbon(samples, w, flip = false, uvScale = 1) {
  const pos = [], nrm = [], uv = [];
  const nz = flip ? -1 : 1;
  for (let i = 0; i < samples.length - 1; i++) {
    const [s0, b0, t0] = samples[i], [s1, b1, t1] = samples[i + 1];
    const quad = [[s0, b0], [s1, b1], [s1, t1], [s0, b0], [s1, t1], [s0, t0]];
    const q = flip ? [quad[0], quad[2], quad[1], quad[3], quad[5], quad[4]] : quad;
    for (const [s, y] of q) { pos.push(s, y, w); nrm.push(0, 0, nz); uv.push(s / uvScale, y / uvScale); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

// horizontal-ish strip between w0 and w1 following y(s), facing up
function deck(s0, s1, w0, w1, yf, n = 40) {
  const pos = [], nrm = [], uv = [];
  for (let i = 0; i < n; i++) {
    const a = s0 + (s1 - s0) * i / n, b = s0 + (s1 - s0) * (i + 1) / n, ya = yf(a), yb = yf(b);
    for (const [s, y, w] of [[a, ya, w0], [a, ya, w1], [b, yb, w1], [a, ya, w0], [b, yb, w1], [b, yb, w0]]) {
      pos.push(s, y, w); nrm.push(0, 1, 0); uv.push(s, w);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

function tube(pts, r, seg) {
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)), false, 'centripetal'), seg, r, 8, false);
}

// plan of a flight: frame on the (shifted) escalator line, stair centre and width beside it
function plan(F) {
  const L = Math.hypot(F.b[0] - F.a[0], F.b[1] - F.a[1]);
  const nx = -(F.b[1] - F.a[1]) / L, nz = (F.b[0] - F.a[0]) / L, sh = F.shift || 0;
  const a = [F.a[0] + nx * sh, F.a[1] + nz * sh], b = [F.b[0] + nx * sh, F.b[1] + nz * sh];
  const frame = facadeFrame(a, b);
  const T = frame.userData.T, N = frame.userData.N;
  const local = (p) => { const dx = p[0] - a[0], dz = p[1] - a[1]; return [dx * T.x + dz * T.z, dx * N.x + dz * N.z]; };
  const [sa, wa] = local(F.stairs[0]), [sb, wb] = local(F.stairs[1]);
  const wc = F.stairC !== undefined ? F.stairC - sh : (wa + wb) / 2, side = Math.sign(wc);
  const SW = Math.min(3.0, 2 * (Math.abs(wc) - W_OUT - 0.12));
  return { frame, L, sa, sb, wc, side, SW };
}

function flight(F, terrain, M) {
  const { frame, L, sa, sb: sb2, wc, side, SW } = plan(F);
  const gnd = (s, w) => { const [x, z] = frame.userData.toWorld(s, w); return terrain.heightAt(x, z); };
  const { y, sSteps, sEnd, tan } = profile(L, F.yb, F.yt);
  const yFloor = (s) => (s < PLATE_B ? F.yb : s > sSteps ? F.yt : y(s));
  const k = new Kit();
  const S = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n);

  // floor plates and yellow comb plates
  k.box('plate', 0, PLATE_B, F.yb - 0.12, F.yb + 0.012, -W_SKIRT, W_SKIRT, 0.25, false);
  k.box('plate', sSteps, sEnd, F.yt - 0.12, F.yt + 0.012, -W_SKIRT, W_SKIRT, 0.25, false);
  k.box('comb', PLATE_B - 0.07, PLATE_B, F.yb + 0.012, F.yb + 0.03, -W_SKIRT, W_SKIRT, 1, false);
  k.box('comb', sSteps, sSteps + 0.07, F.yt + 0.012, F.yt + 0.03, -W_SKIRT, W_SKIRT, 1, false);
  // skirts beside the steps, inner decks, glass, outer decks, cladding down into the ground
  const ss = S(0.0, sEnd, 120);
  for (const sg of [1, -1]) {
    const flip = sg < 0;
    k.add('steel', ribbon(ss.map((s) => [s, yFloor(s) - 0.3, yFloor(s) + 0.1]), sg * W_SKIRT, !flip));
    k.add('steel', deck(0, sEnd, sg * W_SKIRT, sg * W_GLASS, (s) => yFloor(s) + 0.13));
    k.add('steel', deck(0, sEnd, sg * W_GLASS, sg * W_OUT, (s) => yFloor(s) + 0.16));
    const gs = S(0.55 - R_NEWEL + 0.03, sEnd - 0.55 + R_NEWEL - 0.03, 120);
    const top = (s) => {
      if (s < 0.55) return F.yb + 0.5 + Math.sqrt(Math.max(0, R_NEWEL ** 2 - (s - 0.55) ** 2)) - 0.035;
      if (s > sEnd - 0.55) return F.yt + 0.5 + Math.sqrt(Math.max(0, R_NEWEL ** 2 - (s - sEnd + 0.55) ** 2)) - 0.035;
      return yFloor(s) + 0.92 - 0.035;
    };
    k.add('glass', ribbon(gs.map((s) => [s, yFloor(s) + 0.14, Math.max(top(s), yFloor(s) + 0.15)]), sg * W_GLASS, flip));
    k.add('clad', ribbon(ss.map((s) => [s, yFloor(s) - 0.22, yFloor(s) + 0.16]), sg * W_OUT, flip));
    k.add('concrete', ribbon(ss.map((s) => [s, Math.min(gnd(s, sg * W_OUT), yFloor(s)) - 0.6, yFloor(s) - 0.22]), sg * W_OUT, flip, 2));
    // handrail: round the bottom newel, up the incline, round the top newel
    const hr = [], yc0 = F.yb + 0.5, yc1 = F.yt + 0.5, sT = sEnd - 0.55;
    for (let a = 1.5 * Math.PI; a >= 0.5 * Math.PI; a -= Math.PI / 12) hr.push([0.55 + R_NEWEL * Math.cos(a), yc0 + R_NEWEL * Math.sin(a), sg * W_GLASS]);
    for (const s of S(0.75, sT - 0.2, Math.ceil((sT - 0.95) / 0.25))) hr.push([s, yFloor(s) + 0.92, sg * W_GLASS]);
    for (let a = 0.5 * Math.PI; a >= -0.5 * Math.PI; a -= Math.PI / 12) hr.push([sT + R_NEWEL * Math.cos(a), yc1 + R_NEWEL * Math.sin(a), sg * W_GLASS]);
    k.add('rubber', tube(hr, 0.036, 260));
  }
  // retaining wall on the slope side, up to the ground outside the cut
  const wr = -side * (W_OUT + 0.03);
  const ret = ss.map((s) => [s, yFloor(s) + 0.1, Math.max(yFloor(s) + 0.16, gnd(s, -side * (W_OUT + 0.6)) + 0.08)]);
  k.add('concrete', ribbon(ret, wr, side > 0, 2));
  k.add('concrete', ribbon(ret, wr - side * 0.2, side < 0, 2));
  k.add('concrete', deck(0, sEnd, Math.min(wr, wr - side * 0.2), Math.max(wr, wr - side * 0.2), (s) => Math.max(yFloor(s) + 0.16, gnd(s, -side * (W_OUT + 0.6)) + 0.08)));
  // end walls under the plates
  k.box('concrete', -0.02, 0.0, Math.min(gnd(0, 0), F.yb) - 0.6, F.yb - 0.12, -W_OUT, W_OUT, 2, false);

  // the stair beside it: 35 steps from the street / landing up, then level to its top node
  const riser = (F.yt - F.yb) / F.steps;
  const tread = Math.min(0.32, (sb2 - sa - 0.6) / F.steps);
  // the stair climbs beside the escalator: both reach mid height at the same place
  const sMid = PLATE_B + FLAT + LT / 2 + (F.yt - F.yb) / (2 * tan);
  const s0 = THREE.MathUtils.clamp(sMid - F.steps * tread / 2, sa + 0.3, sb2 - F.steps * tread);
  const yStair = (s) => F.yb + riser * THREE.MathUtils.clamp(Math.floor((s - s0) / tread) + 1, 0, F.steps);
  for (let i = 1; i <= F.steps; i++) {
    const a = s0 + (i - 1) * tread, b = i === F.steps ? sb2 : a + tread + 0.02, top = F.yb + riser * i;
    k.box('paving', a, b, top - riser - 0.25, top, wc - SW / 2, wc + SW / 2, 0.5, false);
    k.box('nosing', a, a + 0.05, top - 0.03, top + 0.003, wc - SW / 2, wc + SW / 2, 0.5, false);
  }
  k.box('paving', sa - 0.3, s0 + 0.02, F.yb - 0.3, F.yb, wc - SW / 2, wc + SW / 2, 0.5, false);
  // stair surface line (nosings) for walls and rails
  const ys = (s) => F.yb + riser * THREE.MathUtils.clamp((s - s0) / tread, 0, F.steps);
  const st = S(sa - 0.3, sb2, 90);
  // outer parapet: white concrete, 0.2 m thick, 0.95 m over the nosings, with a stainless handrail on brackets
  const wp = wc + side * (SW / 2 + 0.1);
  const ptop = (s) => Math.max(ys(s) + 0.95, gnd(s, wp + side * 0.6) + 0.08);      // retains the ground outside
  k.add('concrete', ribbon(st.map((s) => [s, Math.min(gnd(s, wp), ys(s)) - 0.6, ptop(s)]), wp - side * 0.1, side > 0, 2));
  k.add('concrete', ribbon(st.map((s) => [s, Math.min(gnd(s, wp), ys(s)) - 0.6, ptop(s)]), wp + side * 0.1, side < 0, 2));
  k.add('concrete', deck(sa - 0.3, sb2, Math.min(wp - 0.1, wp + 0.1), Math.max(wp - 0.1, wp + 0.1), ptop));
  const rw = wp - side * 0.18;
  k.add('steel', tube(st.map((s) => [s, ys(s) + 0.88, rw]), 0.022, 90));
  for (let s = sa; s < sb2; s += 1.8) k.add('steel', tube([[s, ys(s) + 0.88, rw], [s, ys(s) + 0.88, wp - side * 0.1]], 0.012, 1));
  // inner side: a concrete spine up to the escalator's cladding, a stainless rail on posts at the stair edge
  const wi = wc - side * SW / 2, we = side * W_OUT;
  k.add('concrete', deck(sa - 0.3, sb2, Math.min(wi, we), Math.max(wi, we), (s) => Math.max(ys(s), yFloor(s)) + 0.12));
  k.add('concrete', ribbon(st.map((s) => [s, Math.min(gnd(s, wi), ys(s)) - 0.6, Math.max(ys(s), yFloor(s)) + 0.12]), wi, side < 0, 2));
  k.add('concrete', ribbon(st.map((s) => [s, yFloor(s) + 0.16, Math.max(ys(s), yFloor(s)) + 0.12]), we, side > 0, 2));
  const ri = wi + side * 0.12;
  k.add('steel', tube(st.map((s) => [s, ys(s) + 0.9, ri]), 0.024, 90));
  for (let s = sa + 0.2; s < sb2; s += 1.6) k.box('steel', s - 0.02, s + 0.02, ys(s) - 0.05, ys(s) + 0.9, ri - 0.02, ri + 0.02, 1, false);
  // central handrail on posts
  k.add('steel', tube(st.map((s) => [s, ys(s) + 0.9, wc]), 0.024, 90));
  for (let s = sa + 0.6; s < sb2; s += 1.6) k.box('steel', s - 0.02, s + 0.02, ys(s) - 0.05, ys(s) + 0.9, wc - 0.02, wc + 0.02, 1, false);

  // moving steps (instanced, advanced every frame)
  const tg = new THREE.BoxGeometry(STEP, 0.04, 2 * W_SKIRT - 0.01);
  tg.translate(STEP / 2, -0.02, 0);
  const rg = new THREE.BoxGeometry(0.02, 0.24, 2 * W_SKIRT - 0.01);
  rg.translate(0.01, -0.16, 0);
  for (const g of [tg, rg]) {
    const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      if (g === tg && n.getY(i) > 0.5) uv.setXY(i, (p.getZ(i) + W_SKIRT) / (2 * W_SKIRT), 1 - p.getX(i) / STEP);
      else uv.setXY(i, 0.5, 0.5);
    }
  }
  const stepGeo = BufferMerge([tg, rg]);
  const nSteps = Math.ceil((sSteps - PLATE_B + STEP) / STEP) + 1;
  const steps = new THREE.InstancedMesh(stepGeo, M.step, nSteps);
  steps.castShadow = true; steps.receiveShadow = true;
  steps.frustumCulled = false;
  const m4 = new THREE.Matrix4(), hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  const tick = (t) => {
    const ph = (t * SPEED) % STEP;
    for (let i = 0; i < nSteps; i++) {
      const s = PLATE_B - STEP + i * STEP + ph;
      if (s > sSteps) { steps.setMatrixAt(i, hidden); continue; }
      m4.makeTranslation(s, y(s) - 0.006, 0);
      steps.setMatrixAt(i, m4);
    }
    steps.instanceMatrix.needsUpdate = true;
  };
  tick(0);

  // landings this flight carries: paved slabs from below the ground up to their level
  const clip = [];
  const reg = (s0, s1, w0, w1, c, d) => ({ o: [frame.position.x, frame.position.z], t: [frame.userData.T.x, frame.userData.T.z], s: [s0, s1], w: [w0, w1], c, d });
  for (const Ld of LANDINGS.filter((q) => FLIGHTS[q.flight] === F)) {
    const s0 = L + Ld.s[0], s1 = L + Ld.s[1];
    const low = Math.min(gnd(s0, Ld.w[0]), gnd(s1, Ld.w[0]), gnd(s0, Ld.w[1]), gnd(s1, Ld.w[1]), Ld.y) - 0.6;
    k.box('paving', s0, s1, low, Ld.y - 0.01, Ld.w[0], Ld.w[1], 2, false);
    clip.push(reg(s0, s1, Ld.w[0], Ld.w[1], [Ld.y, Ld.y, 0, 0]));
  }
  // the ground is cut away over the escalator and the stair (clip.js)
  const sb0 = PLATE_B + FLAT;
  clip.unshift(reg(Math.min(0, sa) - 0.3, Math.max(sEnd, L, sb2), Math.min(-W_OUT, wc - SW / 2 - 0.2) - 0.03, Math.max(W_OUT, wc + SW / 2 + 0.2) + 0.03,
    [F.yb, F.yt, sb0, sb0 + (F.yt - F.yb) / tan], [s0, F.steps * tread]));

  const grp = k.build(M);
  grp.add(steps);
  frame.add(grp);
  frame.userData.tick = tick;
  frame.userData.clip = clip;
  return frame;
}

function BufferMerge(list) {
  const g = list.map((x) => x.toNonIndexed());
  const out = new THREE.BufferGeometry();
  for (const a of ['position', 'normal', 'uv']) {
    const n = g[0].attributes[a].itemSize;
    const arr = new Float32Array(g.reduce((t, x) => t + x.attributes[a].array.length, 0));
    let o = 0; for (const x of g) { arr.set(x.attributes[a].array, o); o += x.attributes[a].array.length; }
    out.setAttribute(a, new THREE.BufferAttribute(arr, n));
  }
  return out;
}

export function buildEscalator(terrain) {
  const M = materials();
  const grp = new THREE.Group();
  const flights = FLIGHTS.map((F) => flight(F, terrain, M));
  for (const f of flights) grp.add(f);
  grp.userData.clip = flights.flatMap((f) => f.userData.clip);
  grp.userData.tick = (t) => { for (const f of flights) f.userData.tick(t); };
  grp.updateMatrixWorld(true);
  return grp;
}

// ground plan the model replaces (world x, z rings): the surveyed walls and rails inside go (landmarks.js)
export function escalatorFootprint() {
  const out = [];
  for (const F of FLIGHTS) {
    const { frame: fr, L, sa, sb, wc, side, SW } = plan(F);
    const w0 = -side * (W_OUT + 0.4), w1 = wc + side * (SW / 2 + 0.45);
    const s0 = Math.min(0, sa) - 0.6, s1 = Math.max(L, sb) + 0.4;
    out.push([[s0, w0], [s1, w0], [s1, w1], [s0, w1]].map(([s, w]) => fr.userData.toWorld(s, w)));
  }
  for (const Ld of LANDINGS) {
    const { frame: fr, L } = plan(FLIGHTS[Ld.flight]);
    out.push([[Ld.s[0], Ld.w[0]], [Ld.s[1], Ld.w[0]], [Ld.s[1], Ld.w[1]], [Ld.s[0], Ld.w[1]]].map(([s, w]) => fr.userData.toWorld(L + s, w)));
  }
  return out;
}
