// A plan (PNG) of the road graph around a point, with the traffic after some seconds of simulation (no browser):
// lanes and their direction, junction movements, nodes, signals with their light, cars. For debugging the model.
// usage: node --import ./three-hook.mjs plano.mjs x z [r=60] [seconds=0] [out=planos/plano.png]   (tools/review/trafico)
//   SITE=avmar (sim.mjs sites) runs the traffic around that site; LABELS=0 hides node ids
import fs from 'node:fs';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { parsePack } from '../../../src/core/gpack.js';
import { buildRoadGraph, signalState } from '../../../src/world/roadGraph.js';
import { Traffic } from '../../../src/world/traffic.js';
const ROOT = new URL('../../../', import.meta.url).pathname;
const load = (f) => { const b = zlib.gunzipSync(fs.readFileSync(ROOT + 'assets/map/' + f)); return parsePack(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const [xs, zs, rs = '60', secs = '0', out = 'planos/plano.png'] = process.argv.slice(2);
const x = +xs, z = +zs, r = +rs;
const g = buildRoadGraph(load('vectors.bin.gz'), load('props.bin.gz'), { parked: load('cars.bin.gz') });
let clock = 0, seed = +(process.env.SEED || 12345);
const rng = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
const SITES = { centro: [-880, -1400], rotonda: [-460, -1662], avmar: [-95, 420], semaforo: [-695, -1335] };
const focus = process.env.SITE ? { x: SITES[process.env.SITE][0], z: SITES[process.env.SITE][1] } : { x, z };
const traffic = new Traffic(g, { count: +(process.env.N || 42), radius: +(process.env.R || 320), signalTime: () => clock, rng });
for (let s = 0; s < +secs * 60; s++) { clock += 1 / 60; traffic.update(1 / 60, focus); }
const D = { x, z, r, size: +(process.env.SIZE || 1400), labels: process.env.LABELS !== '0', title: `(${x}, ${z}) r ${r} m · t ${(+secs).toFixed(0)} s`, edges: [], lanes: [], moves: [], nodes: [], signals: [], cars: [] };
const tmp = {};
for (const e of g.edgesNear(x, z, r * 1.5, [])) {
  const pts = [];
  for (let k = g.edgePt0[e]; k < g.edgePt0[e + 1]; k++) pts.push(+g.ptX[k].toFixed(2), +g.ptZ[k].toFixed(2));
  D.edges.push({ e, pts, w: g.edgeW[e] });
  for (const d of [0, 1]) {
    const gid = e * 2 + d;
    for (let l = 0; l < g.groupLanes[gid]; l++) {
      const L = g.pieceLen(gid), p = [];
      for (let u = 0; ; u += 1.5) { g.lanePoint(gid, l, Math.min(u, L), tmp); p.push(+tmp.x.toFixed(2), +tmp.z.toFixed(2)); if (u >= L) break; }
      D.lanes.push({ g: gid, l, pts: p, cars: !!g.groupCars[gid] });
    }
  }
}
for (let n = 0; n < g.nNodes; n++) {
  if (Math.abs(g.nodeX[n] - x) > r * 1.2 || Math.abs(g.nodeZ[n] - z) > r * 1.2) continue;
  D.nodes.push({ id: n, x: g.nodeX[n], z: g.nodeZ[n] });
  for (const id of g.movements(n).list) { const m = g.movement(id), p = []; for (let i = 0; i < m.n; i++) p.push(+m.pts[i * 3].toFixed(2), +m.pts[i * 3 + 1].toFixed(2)); D.moves.push({ id, pts: p }); }
}
for (const s of g.signals) if (Math.abs(s.stopX - x) < r * 1.2 && Math.abs(s.stopZ - z) < r * 1.2) D.signals.push({ x: s.stopX, z: s.stopZ, state: signalState(s.phase, clock) });
for (const c of traffic.cars) if (c.alive && Math.abs(c.x - x) < r * 1.2 && Math.abs(c.z - z) < r * 1.2) {
  const e = traffic.explain(c);
  D.cars.push({ i: c.i, x: c.x, z: c.z, hx: c.hx, hz: c.hz, len: c.len, wid: c.wid, v: c.v, wait: e.wait });
  if (process.env.CARS) console.log(JSON.stringify(e));
}
// the parked cars (cars.bin.gz: x, z, heading, type)
{
  const cp = load('cars.bin.gz'), PD = cp.arrays.cars, st = cp.meta.stride, DIM = [[3.70, 1.70], [4.28, 1.79], [4.65, 1.81], [4.42, 1.84], [4.40, 1.85]];
  D.parked = [];
  for (let i = 0; i < PD.length / st; i++) {
    const o = i * st;
    if (Math.abs(PD[o] - x) > r * 1.2 || Math.abs(PD[o + 1] - z) > r * 1.2) continue;
    const d = DIM[PD[o + 3] | 0] || DIM[1];
    D.parked.push({ x: PD[o], z: PD[o + 1], hx: Math.cos(PD[o + 2]), hz: Math.sin(PD[o + 2]), len: d[0], wid: d[1] });
  }
}
fs.mkdirSync(new URL('planos/', import.meta.url).pathname, { recursive: true });
const json = new URL('planos/plano.json', import.meta.url).pathname;
fs.writeFileSync(json, JSON.stringify(D));
execFileSync('python3', ['-I', new URL('plano.py', import.meta.url).pathname, json, out], { stdio: 'inherit', env: { ...process.env, PYTHONPATH: ROOT + 'tools/pylibs' } });
