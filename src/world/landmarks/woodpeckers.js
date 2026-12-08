// Woodpecker's, Av. de l'Eramprunyà 16, Gavà: the bar's shopfront, sign and awning, measured on Street View
// (March / June 2026, tools/review/scripts/facade_measure.py) against the Catastro facade line of the building.
// u: metres along the facade from its west corner; y: absolute height; w: metres out of the facade.
//   sign 1.33–6.21 / 43.73–44.42 · awning 1.27–6.45, valance down to 43.24 · varnished wood shopfront 1.55–6.2:
//   left window to 3.1, glazed door leaf 3.2–3.85, open doorway to 4.4, right window 4.5–6.2 (posters, menu
//   board) · transom panes over all of it · floor 40.85, a step down to the pavement.
import * as THREE from 'three';
import { facadeFrame, Kit, landmarkTex, aoMat, metricUV } from '../landmarks.js';
import { interiorGlass } from './interior.js';

const A = [-1554.04, -2001.02], B = [-1510.37, -1992.33];
const F = 40.85;                     // shop floor
const HEAD = 43.65, TR0 = 42.88, TR1 = 42.95;
const WG = 0.05;                     // glass plane (the frame members stand 0.02–0.12 out of the facade)
const WF0 = 0.02, WF1 = 0.12;

let MATS = null;
function materials(frame) {
  if (MATS) return MATS;
  const wood = landmarkTex('wood_honey.webp', { repeat: true });
  const room = { u0: 1.55, u1: 6.2, floor: F, ceil: F + 2.9, depth: 5.0, card: 1.7 };
  const back = landmarkTex('bar_interior.webp'), card = landmarkTex('bar_card.webp');
  const awn = landmarkTex('awning_bw.webp', { repeat: true });
  MATS = {
    wood: aoMat(new THREE.MeshPhysicalMaterial({ map: wood, roughness: 0.5, clearcoat: 0.3, clearcoatRoughness: 0.35 })),
    glass: interiorGlass(frame, room, { back, card }),
    open: interiorGlass(frame, room, { back, card, open: true }),
    stone: aoMat(new THREE.MeshStandardMaterial({ color: 0xd8cfbb, roughness: 0.82 })),
    step: aoMat(new THREE.MeshStandardMaterial({ color: 0xa8a49b, roughness: 0.72 })),
    board: aoMat(new THREE.MeshStandardMaterial({ color: 0x1b2d25, roughness: 0.5 })),
    face: aoMat(new THREE.MeshStandardMaterial({ map: landmarkTex('woodpeckers_sign.webp'), normalMap: landmarkTex('woodpeckers_sign_n.webp', { srgb: false }), roughness: 0.45 })),
    lamp: aoMat(new THREE.MeshStandardMaterial({ color: 0x1a2621, roughness: 0.4, metalness: 0.6 })),
    bulb: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xfff0d0, emissiveIntensity: 0.6 }),
    alu: aoMat(new THREE.MeshStandardMaterial({ color: 0xe6e6e2, roughness: 0.35, metalness: 0.25 })),
    fabric: aoMat(new THREE.MeshStandardMaterial({ map: awn, roughness: 0.92, side: THREE.DoubleSide })),
    menu: aoMat(new THREE.MeshStandardMaterial({ map: landmarkTex('bar_menu.webp'), roughness: 0.9 })),
    poster: aoMat(new THREE.MeshStandardMaterial({ map: landmarkTex('bar_posters.webp'), roughness: 0.6 })),
    plaque: aoMat(new THREE.MeshStandardMaterial({ color: 0x23211f, roughness: 0.35, metalness: 0.4 })),
  };
  MATS.bulb.userData.noShadow = true;
  return MATS;
}

// a plane in the facade's (u, y) plane at depth w, facing out; UVs 0–1 over it (or uv rect [u0, v0, u1, v1])
function panel(u0, u1, y0, y1, w, uv = [0, 0, 1, 1]) {
  const g = new THREE.PlaneGeometry(u1 - u0, y1 - y0);
  g.translate((u0 + u1) / 2, (y0 + y1) / 2, w);
  const t = g.attributes.uv;
  for (let i = 0; i < t.count; i++) t.setXY(i, uv[0] + t.getX(i) * (uv[2] - uv[0]), uv[1] + t.getY(i) * (uv[3] - uv[1]));
  return g;
}

// a round rod between two local points
function rod(p0, p1, r, seg = 8) {
  const a = new THREE.Vector3(...p0), b = new THREE.Vector3(...p1);
  const g = new THREE.CylinderGeometry(r, r, a.distanceTo(b), seg, 1);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  g.applyQuaternion(q); g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return g;
}

// glazing: one glass plane plus a grid of wood glazing bars in front of it
function glazing(k, u0, u1, y0, y1, cols, rows, bar = 0.035) {
  k.add('glass', panel(u0, u1, y0, y1, WG));
  for (let c = 1; c < cols; c++) {
    const u = u0 + (u1 - u0) * c / cols;
    k.box('wood', u - bar / 2, u + bar / 2, y0, y1, WG - 0.01, WG + 0.035, 0.6);
  }
  for (let r = 1; r < rows; r++) {
    const y = y0 + (y1 - y0) * r / rows;
    k.box('wood', u0, u1, y - bar / 2, y + bar / 2, WG - 0.01, WG + 0.035, 0.6);
  }
}

// solid wood panel with a raised field
function kick(k, u0, u1, y0, y1) {
  k.box('wood', u0, u1, y0, y1, WF0, WF1 - 0.03, 0.6);
  if (u1 - u0 > 0.2 && y1 - y0 > 0.2) k.box('wood', u0 + 0.07, u1 - 0.07, y0 + 0.07, y1 - 0.07, WF1 - 0.03, WF1 - 0.01, 0.6);
}

export function buildWoodpeckers(terrain) {
  const frame = facadeFrame(A, B);
  const M = materials(frame);
  const k = new Kit();
  const gnd = (u, w) => { const [x, z] = frame.userData.toWorld(u, w); return terrain.heightAt(x, z); };

  // cream stone cladding around the shop (the ground floor of the block) and over the shopfront, behind the sign
  const g0 = Math.min(gnd(0, 0.3), gnd(1.5, 0.3)) - 0.15, g1 = Math.min(gnd(6.2, 0.3), gnd(7.6, 0.3)) - 0.15;
  k.box('stone', 0.0, 1.55, g0, 44.58, 0.0, 0.03, 0.6, false);
  k.box('stone', 6.2, 7.6, g1, 44.58, 0.0, 0.03, 0.6, false);
  k.box('stone', 1.55, 6.2, HEAD - 0.02, 44.58, 0.0, 0.03, 0.6, false);
  // dark oval plaque on the right pier
  const pl = new THREE.CylinderGeometry(0.13, 0.13, 0.02, 24); pl.rotateX(Math.PI / 2); pl.scale(1, 0.62, 1); pl.translate(6.78, 42.95, 0.04);
  k.add('plaque', pl);

  // step and plinth: from the pavement up to the shop floor, in 0.5 m pieces that follow the slope
  for (let u = 1.27; u < 6.45 - 1e-3; u += 0.5) {
    const u1 = Math.min(u + 0.5, 6.45);
    const g = Math.min(gnd(u, 0.15), gnd(u1, 0.15), gnd(u, 0.6), gnd(u1, 0.6));
    k.box('step', u, u1, g - 0.2, F, 0.0, 0.34, 0.5, false);
    if (F - g > 0.28) k.box('step', u, u1, g - 0.2, (F + g) / 2, 0.34, 0.64, 0.5, false);
  }

  // shopfront frame: jambs, head, transom rail, posts
  k.box('wood', 1.55, 1.65, F, HEAD, WF0, WF1, 0.6);
  k.box('wood', 6.1, 6.2, F, HEAD, WF0, WF1, 0.6);
  k.box('wood', 1.55, 6.2, HEAD - 0.1, HEAD, WF0, WF1, 0.6);
  k.box('wood', 1.65, 6.1, TR0, TR1, WF0, WF1, 0.6);
  k.box('wood', 3.1, 3.2, F, TR0, WF0, WF1, 0.6);           // mullion window | door
  k.box('wood', 4.4, 4.5, F, HEAD, WF0, WF1, 0.6);          // post doorway | right window
  // transom panes: 8 over the left window and the doors, 3 over the right window
  glazing(k, 1.65, 4.4, TR1, HEAD - 0.1, 8, 1);
  glazing(k, 4.5, 6.1, TR1, HEAD - 0.1, 3, 1);
  // left window
  kick(k, 1.65, 3.1, F, 41.33);
  k.box('wood', 1.65, 3.1, 41.33, 41.4, WF0, WF1 + 0.02, 0.6);
  glazing(k, 1.65, 3.1, 41.4, TR0, 2, 2);
  // glazed door leaf (closed): stiles, rails, bottom panel, 2 x 4 panes
  k.box('wood', 3.2, 3.27, F, TR0, WF0, WF1, 0.6);
  k.box('wood', 3.78, 3.85, F, TR0, WF0, WF1, 0.6);
  kick(k, 3.27, 3.78, F, 41.2);
  k.box('wood', 3.27, 3.78, 42.8, TR0, WF0, WF1, 0.6);
  glazing(k, 3.27, 3.78, 41.2, 42.8, 2, 4, 0.03);
  const kn = rod([3.74, 41.9, WF1], [3.74, 41.9, WF1 + 0.06], 0.012); k.add('alu', kn);   // knob
  // open doorway: the bar seen straight through, a stone threshold
  k.add('open', panel(3.85, 4.4, F, TR0, 0.0));
  k.box('step', 3.85, 4.4, F - 0.02, F + 0.015, -0.05, 0.12, 0.5, false);
  // right window: kick panel, 3 panes with posters, menu board, transom above
  kick(k, 4.5, 6.1, F, 41.33);
  k.box('wood', 4.5, 6.1, 41.33, 41.4, WF0, WF1 + 0.02, 0.6);
  glazing(k, 4.5, 6.1, 41.4, 42.33, 3, 1);
  k.box('wood', 4.5, 6.1, 42.33, 42.38, WF0, WF1, 0.6);
  k.box('wood', 4.5, 6.1, 42.38, TR0, WF0, WF0 + 0.03, 0.6);
  k.add('menu', panel(4.56, 6.04, 42.4, TR0 - 0.02, WF0 + 0.031));
  k.add('poster', panel(4.58, 4.98, 41.62, 42.18, WG + 0.003, [0, 0, 0.5, 1]));
  k.add('poster', panel(5.12, 5.5, 41.7, 42.1, WG + 0.003, [0.5, 0, 1, 1]));
  k.add('poster', panel(4.56, 4.88, 43.0, 43.42, WG + 0.003, [0.02, 0.1, 0.4, 0.9]));

  // sign: painted board 4.88 x 0.69 m with a thin moulding round it, lettering on its face
  const s0 = 1.33, s1 = 6.21, y0 = 43.73, y1 = 44.42;
  k.box('board', s0, s1, y0, y1, 0.03, 0.09, 1, false);
  k.add('face', panel(s0 + 0.03, s1 - 0.03, y0 + 0.03, y1 - 0.03, 0.0905, [0.006, 0.043, 0.994, 0.957]));
  k.box('board', s0, s1, y1 - 0.03, y1, 0.09, 0.105, 1, false);
  k.box('board', s0, s1, y0, y0 + 0.03, 0.09, 0.105, 1, false);
  k.box('board', s0, s0 + 0.03, y0, y1, 0.09, 0.105, 1, false);
  k.box('board', s1 - 0.03, s1, y0, y1, 0.09, 0.105, 1, false);
  // three gooseneck lamps over it
  for (const f of [0.14, 0.52, 0.83]) {
    const u = s0 + (s1 - s0) * f;
    const pts = [[u, y1 + 0.16, 0.03], [u, y1 + 0.24, 0.12], [u, y1 + 0.25, 0.3], [u, y1 + 0.17, 0.42]].map((p) => new THREE.Vector3(...p));
    k.add('lamp', new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 12, 0.011, 6));
    k.box('lamp', u - 0.04, u + 0.04, y1 + 0.1, y1 + 0.22, 0.03, 0.045, 1, false);           // wall plate
    const sh = new THREE.ConeGeometry(0.075, 0.12, 16, 1, true);
    sh.rotateX(1.04); sh.translate(u, y1 + 0.15, 0.43);
    k.add('lamp', sh);
    const bl = new THREE.SphereGeometry(0.03, 10, 6); bl.translate(u, y1 + 0.13, 0.4);
    k.add('bulb', bl);
  }

  // awning (folding-arm): roller box under the sign, striped canvas sloping out 1 m, straight valance to 43.24
  const a0 = 1.27, a1 = 6.45, wt = 0.14, yt = 43.6, wf = 1.0, yf = 43.42, yv = 43.24;
  k.box('alu', a0, a1, 43.55, 43.69, 0.03, 0.17, 1, false);
  const nu = 26, nv = 5, pos = [], uvs = [], idx = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const s = i / nu, t = j / nv, u = a0 + (a1 - a0) * s;
    const sag = 0.025 * Math.sin(Math.PI * t) * (0.6 + 0.4 * Math.sin(Math.PI * s));
    pos.push(u, yt + (yf - yt) * t - sag, wt + (wf - wt) * t); uvs.push((u - a0) / 0.24, t * 3.6);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const canvas = new THREE.BufferGeometry();
  canvas.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  canvas.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  canvas.setIndex(idx); canvas.computeVertexNormals();
  k.add('fabric', canvas);
  const val = new THREE.PlaneGeometry(a1 - a0, yf - yv, 1, 1); val.translate((a0 + a1) / 2, (yf + yv) / 2, wf + 0.02);
  const vu = val.attributes.uv; for (let i = 0; i < vu.count; i++) vu.setXY(i, vu.getX(i) * (a1 - a0) / 0.24, vu.getY(i) * 0.75);
  k.add('fabric', val);
  k.box('alu', a0, a1, yf - 0.03, yf + 0.04, wf - 0.02, wf + 0.03, 1, false);                 // front bar
  for (const u of [a0 + 0.2, a1 - 0.2]) {                                                      // folding arms
    k.add('alu', rod([u, 43.28, 0.05], [u + (u < 3 ? 0.35 : -0.35), 43.33, 0.55], 0.018));
    k.add('alu', rod([u + (u < 3 ? 0.35 : -0.35), 43.33, 0.55], [u, yf - 0.01, wf - 0.02], 0.018));
    k.box('alu', u - 0.05, u + 0.05, 43.22, 43.34, 0.02, 0.06, 1, false);
  }

  const grp = k.build(M);
  frame.add(grp);
  frame.updateMatrixWorld(true);
  return frame;
}
