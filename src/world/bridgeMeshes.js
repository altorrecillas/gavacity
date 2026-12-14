// The bridge decks of bridges.js as meshes: a concrete slab from abutment to abutment with its roadway, edge and
// centre lines and a parapet on each side. The terrain keeps its gap underneath, so the road below shows through.
//
//   const group = bridgeMeshes(decks.list.filter((d) => d.solid));   scene.add(group);   …   group.dispose();
//
// One geometry and one material for all of them (vertex colours).
import * as THREE from 'three';
import { DECK_EMBED } from './bridges.js';

const SLAB = 1.15;        // m of deck under the roadway
const PARAPET = [0.32, 0.92];   // width and height of the parapets
const C = {
  road: new THREE.Color(0x5b5b5d), kerb: new THREE.Color(0x8f8d86), concrete: new THREE.Color(0xa7a59c),
  under: new THREE.Color(0x67665f), line: new THREE.Color(0xe6e5dd),
};

export function bridgeMeshes(decks) {
  const pos = [], nor = [], col = [], idx = [];
  const quad = (a, b, c, d, n, k) => {                 // a-b-c-d counter-clockwise seen from where n points
    const o = pos.length / 3;
    for (const p of [a, b, c, d]) { pos.push(p[0], p[1], p[2]); nor.push(n[0], n[1], n[2]); col.push(k.r, k.g, k.b); }
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };
  for (const d of decks) {
    // the axis, run EMBED metres into each embankment, with its arc length and mitred left normal
    const P = d.pts, n = P.length, ax = [];
    const dir = (a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
    const d0 = dir(P[0], P[1]), d1 = dir(P[n - 2], P[n - 1]);
    ax.push({ x: P[0][0] - d0[0] * DECK_EMBED, z: P[0][1] - d0[1] * DECK_EMBED, s: -DECK_EMBED });
    P.forEach((p, k) => ax.push({ x: p[0], z: p[1], s: d.arc[k] }));
    ax.push({ x: P[n - 1][0] + d1[0] * DECK_EMBED, z: P[n - 1][1] + d1[1] * DECK_EMBED, s: d.length + DECK_EMBED });
    ax.forEach((a, k) => {
      const p = ax[Math.max(0, k - 1)], q = ax[Math.min(ax.length - 1, k + 1)], t = dir([p.x, p.z], [q.x, q.z]);
      a.nx = t[1]; a.nz = -t[0];                         // to the left of travel (x east, z south)
      a.y = d.ha + (d.hb - d.ha) * a.s / d.length;
    });
    const at = (a, off, dy) => [a.x + a.nx * off, a.y + dy, a.z + a.nz * off];
    const H = d.half, road = Math.min(H - PARAPET[0] - 0.4, d.w / 2 + 0.6), [pw, ph] = PARAPET;
    for (let k = 0; k < ax.length - 1; k++) {
      const a = ax[k], b = ax[k + 1];
      const up = [0, 1, 0], dn = [0, -1, 0], L = [a.nx, 0, a.nz], Rr = [-a.nx, 0, -a.nz];
      // roadway, and the raised strips between it and the parapets
      quad(at(a, road, 0), at(a, -road, 0), at(b, -road, 0), at(b, road, 0), up, C.road);
      for (const sg of [1, -1]) {
        const i0 = sg * road, i1 = sg * (H - pw), o = sg * H, side = sg > 0 ? L : Rr, inn = sg > 0 ? Rr : L;
        const f = (p0, p1, p2, p3, nn, kk) => (sg > 0 ? quad(p0, p1, p2, p3, nn, kk) : quad(p3, p2, p1, p0, nn, kk));
        f(at(a, i1, 0.12), at(a, i0, 0.12), at(b, i0, 0.12), at(b, i1, 0.12), up, C.kerb);            // sidewalk strip
        f(at(a, i0, 0.12), at(a, i0, 0), at(b, i0, 0), at(b, i0, 0.12), inn, C.kerb);                 // its kerb
        f(at(a, i1, ph), at(a, i1, 0.12), at(b, i1, 0.12), at(b, i1, ph), inn, C.concrete);            // parapet, inner face
        f(at(a, o, ph), at(a, i1, ph), at(b, i1, ph), at(b, o, ph), up, C.concrete);                   // parapet, top
        f(at(a, o, -SLAB), at(a, o, ph), at(b, o, ph), at(b, o, -SLAB), side, C.concrete);             // outer face, down to under the slab
      }
      quad(at(a, -H, -SLAB), at(a, H, -SLAB), at(b, H, -SLAB), at(b, -H, -SLAB), dn, C.under);        // underside
      // edge lines
      for (const sg of [1, -1]) {
        const e0 = sg * (road - 0.35), e1 = sg * (road - 0.2);
        if (sg > 0) quad(at(a, e1, 0.015), at(a, e0, 0.015), at(b, e0, 0.015), at(b, e1, 0.015), up, C.line);
        else quad(at(a, e0, 0.015), at(a, e1, 0.015), at(b, e1, 0.015), at(b, e0, 0.015), up, C.line);
      }
      // centre line, dashed (3 m every 8 m)
      const len = b.s - a.s;
      for (let s = Math.ceil(a.s / 8) * 8; s < b.s; s += 8) {
        const t0 = (s - a.s) / len, t1 = Math.min(1, (s + 3 - a.s) / len);
        const m = (t, off) => [a.x + (b.x - a.x) * t + a.nx * off, a.y + (b.y - a.y) * t + 0.015, a.z + (b.z - a.z) * t + a.nz * off];
        quad(m(t0, 0.06), m(t0, -0.06), m(t1, -0.06), m(t1, 0.06), up, C.line);
      }
    }
  }
  const group = new THREE.Group(); group.name = 'bridges';
  if (!idx.length) { group.dispose = () => {}; return group; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93, metalness: 0 });
  const mesh = new THREE.Mesh(g, mat);
  mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'bridge decks';
  group.add(mesh);
  group.dispose = () => { g.dispose(); mat.dispose(); };
  return group;
}
