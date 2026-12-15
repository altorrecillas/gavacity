// Survey: what stands in the driving lanes. Walks every car lane of the road graph (src/world/roadGraph.js, with the
// parked cars) every 3 m and asks the collision world (src/world/collision.js, as the game builds it: crossings
// opened, the parked cars the graph finds standing in a lane left out) whether a car-wide disc (r = 1 m, from 0.3 to
// 1.3 m above the ground) fits there. Prints the metres of lane blocked by each kind of obstacle and the worst places.
// usage: node --import ./three-hook.mjs carriles.mjs [list=25]          (from tools/review/trafico; NOSTATICS=1: the
// graph without the static obstacles, to compare)
import fs from 'node:fs';
import zlib from 'node:zlib';
import { parsePack } from '../../../src/core/gpack.js';
import { HeightField } from '../../../src/world/heightfield.js';
import { extractStatics, SEG, CIR, BOX } from '../../../src/world/collision.js';
import { openCrossings } from '../../../src/world/crossings.js';
import { findDecks, Decks } from '../../../src/world/bridges.js';
import { buildRoadGraph } from '../../../src/world/roadGraph.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const gz = (f) => { const b = zlib.gunzipSync(fs.readFileSync(ROOT + 'assets/map/' + f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const load = (f) => parsePack(gz(f));
const N = +(process.argv[2] || 25);
const tm = JSON.parse(fs.readFileSync(ROOT + 'assets/map/terrain.json', 'utf8'));
const near = new HeightField(tm.near, new Uint16Array(gz('height_near.bin.gz')), tm.offset, tm.scale);
const far = new HeightField(tm.far, new Uint16Array(gz('height_far.bin.gz')), tm.offset, tm.scale);
if (tm.feet && near.setFeet) near.setFeet(new Float32Array(gz('feet.bin.gz')));
const heightAt = (x, z) => (near.contains(x, z) ? near.sample(x, z) : far.sample(x, z));
const P = { bpack: load('buildings.bin.gz'), wpack: load('walls.bin.gz'), cpack: load('cars.bin.gz'), ppack: load('props.bin.gz'), tpack: load('trees.bin.gz'), vpack: load('vectors.bin.gz'), spack: load('sidewalks.bin.gz') };
openCrossings(P.wpack, P.vpack);
const statics = extractStatics(P, heightAt);
// (the lanes clear of the static obstacles too, as the games build it; NOSTATICS=1: only of the parked cars)
const decks0 = new Decks(findDecks(P.vpack, heightAt).filter((d) => d.cls <= 9));
let t0 = performance.now();
const g = buildRoadGraph(P.vpack, P.ppack, { heightAt, decks: decks0, parked: P.cpack, statics: process.env.NOSTATICS ? null : statics });
console.log(`graph ${Math.round(performance.now() - t0)} ms · ${JSON.stringify(g.stats)}`);
statics.setParkedSolid(g.parkedInLanes, false);
// bridge decks: a lane on a deck is above what lies under it
const decks = new Decks(findDecks(P.vpack, heightAt).filter((d) => d.cls <= 9));
console.log(`${g.nEdges} edges · ${g.parkedInLanes.length} parked cars in lanes left out · ${decks.list.length} decks`);

const SEGK = Object.fromEntries(Object.entries(SEG).map(([k, v]) => [v, k.toLowerCase()]));
const CIRK = Object.fromEntries(Object.entries(CIR).map(([k, v]) => [v, k.toLowerCase()]));
const BOXK = Object.fromEntries(Object.entries(BOX).map(([k, v]) => [v, k.toLowerCase()]));
const S = statics.seg, C = statics.cir, B = statics.box, SN = statics.SEGN, CN = statics.CIRN, BN = statics.BOXN;
const R = 1.0, STEP = 3, metres = {}, places = new Map(), pt = { x: 0, z: 0 }, lp = {};
let total = 0, blocked = 0;
// what touches the disc at (x, z): the kinds, from the grid query (seg: distance to the segment; cir / box: centre)
function touching(x, z, y0, y1) {
  const out = new Set(), q = statics.query(x, z, R + 2.5);
  for (const k of q.seg) {
    const o = k * SN, ax = S[o], az = S[o + 1], ex = S[o + 2] - ax, ez = S[o + 3] - az, l2 = ex * ex + ez * ez || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2)), d = Math.hypot(ax + ex * t - x, az + ez * t - z);
    if (d < R && S[o + 7] > y0 && S[o + 6] < y1) out.add(SEGK[S[o + 4]] || 'seg');
  }
  for (const k of q.cir) { const o = k * CN; if (C[o + 3] === CIR.SMALL) continue; if (Math.hypot(C[o] - x, C[o + 1] - z) < R + C[o + 2] && C[o + 5] > y0 && C[o + 4] < y1) out.add(CIRK[C[o + 3]]); }
  for (const k of q.box) {
    const o = k * BN, dx = x - B[o], dz = z - B[o + 1], ca = B[o + 2], sa = B[o + 3];
    const u = Math.abs(dx * ca + dz * sa) - B[o + 4], v = Math.abs(-dx * sa + dz * ca) - B[o + 5];
    if (Math.hypot(Math.max(u, 0), Math.max(v, 0)) < R && B[o + 8] > y0 && B[o + 7] < y1) out.add((BOXK[B[o + 6]] || 'box') + (k >= statics.parkedFirst ? '(parked)' : ''));
  }
  return out;
}
for (let gid = 0; gid < g.nEdges * 2; gid++) {
  if (!g.groupLanes[gid] || !g.groupCars[gid]) continue;
  const e = gid >> 1, L = g.pieceLen(gid), name = g.edgeName[e] >= 0 ? g.names[g.edgeName[e]] : '';
  for (let l = 0; l < g.groupLanes[gid]; l++) {
    for (let u = 1; u < L - 1; u += STEP) {
      g.lanePoint(gid, l, u, lp);
      const x = lp.x, z = lp.z;
      // (on a bridge deck: the lane runs above what is under it)
      if (decks.heightAt(x, z) > -Infinity && decks.heightAt(x, z) > heightAt(x, z) + 2) continue;
      const h = heightAt(x, z), y0 = h + 0.3, y1 = h + 1.3;
      total += STEP;
      pt.x = x; pt.z = z;
      if (!statics.pushOut(pt, R, y0, y1, false)) continue;
      const kinds = touching(x, z, y0, y1);
      if (!kinds.size) continue;
      blocked += STEP;
      for (const k of kinds) metres[k] = (metres[k] || 0) + STEP;
      const key = Math.round(x / 25) + ',' + Math.round(z / 25);
      const p = places.get(key) || { x: Math.round(x), z: Math.round(z), name, cls: g.edgeCls[e], m: 0, kinds: new Set() };
      p.m += STEP; for (const k of kinds) p.kinds.add(k);
      places.set(key, p);
    }
  }
}
console.log(`car lanes: ${(total / 1000).toFixed(0)} km · blocked ${(blocked / 1000).toFixed(2)} km (${(100 * blocked / total).toFixed(2)} %)`);
console.log('by kind (m):', Object.entries(metres).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · '));
const worst = [...places.values()].sort((a, b) => b.m - a.m).slice(0, N);
for (const p of worst) console.log(`  ${String(p.m).padStart(4)} m  (${p.x}, ${p.z})  cls ${p.cls}  «${p.name}»  ${[...p.kinds].join(', ')}`);
