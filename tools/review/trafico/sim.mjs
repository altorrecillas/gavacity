// Traffic without a browser (src/world/roadGraph.js + src/world/traffic.js, the real map packs, no drawing): runs
// the cars around each test site for a while and checks the model.
//   - no two cars overlap (oriented boxes, same level)
//   - no car crosses a stop line while its light is red
//   - every car stays on its lane (distance to the lane centre) and runs its way
//   - no eternal jams (cars stopped for more than 30 s not at a red light)
//   - the cost of an update
// usage: node --import ./three-hook.mjs sim.mjs [seconds=300] [site]     (from tools/review/trafico; NOSTATICS=1:
// the lanes clear of the parked cars only)
import fs from 'node:fs';
import zlib from 'node:zlib';
import { parsePack } from '../../../src/core/gpack.js';
import { buildRoadGraph, signalState } from '../../../src/world/roadGraph.js';
import { Traffic } from '../../../src/world/traffic.js';
import { setTier } from '../../../src/core/quality.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const load = (f) => { const b = zlib.gunzipSync(fs.readFileSync(ROOT + 'assets/map/' + f)); return parsePack(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
export const SITES = {
  centro: { x: -880, z: -1400, label: 'Gavà, centro' },
  rotonda: { x: -460, z: -1662, label: 'rotonda de la riera de Sant Llorenç' },
  avmar: { x: -95, z: 420, label: 'avenida del Mar' },
  semaforo: { x: -695, z: -1335, label: 'semáforo de la carretera de Santa Creu de Calafell' },
};
const [secs = '300', only = ''] = process.argv.slice(2);
setTier(process.env.Q || 'high');
const vpack = load('vectors.bin.gz'), ppack = load('props.bin.gz');
const cpack = load('cars.bin.gz'), PD = cpack.arrays.cars, PST = cpack.meta.stride;
// the lanes clear of the static obstacles too, as the map and the games build it (NOSTATICS=1: only of the cars)
async function staticsOf() {
  const { HeightField } = await import('../../../src/world/heightfield.js');
  const { extractStatics } = await import('../../../src/world/collision.js');
  const { openCrossings } = await import('../../../src/world/crossings.js');
  const gz = (f) => { const b = zlib.gunzipSync(fs.readFileSync(ROOT + 'assets/map/' + f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
  const tm = JSON.parse(fs.readFileSync(ROOT + 'assets/map/terrain.json', 'utf8'));
  const near = new HeightField(tm.near, new Uint16Array(gz('height_near.bin.gz')), tm.offset, tm.scale), far = new HeightField(tm.far, new Uint16Array(gz('height_far.bin.gz')), tm.offset, tm.scale);
  const heightAt = (x, z) => (near.contains(x, z) ? near.sample(x, z) : far.sample(x, z));
  const P = { bpack: load('buildings.bin.gz'), wpack: load('walls.bin.gz'), cpack: load('cars.bin.gz'), ppack: load('props.bin.gz'), tpack: load('trees.bin.gz'), vpack: load('vectors.bin.gz'), spack: load('sidewalks.bin.gz') };
  openCrossings(P.wpack, P.vpack);
  return { statics: extractStatics(P, heightAt), heightAt };
}
const ST = process.env.NOSTATICS ? null : await staticsOf();
const graph = buildRoadGraph(vpack, ppack, { parked: process.env.NOPARK ? null : cpack, statics: ST && ST.statics, heightAt: ST && ST.heightAt });
console.log("graph", JSON.stringify(graph.stats));
// the parked cars (cars.bin.gz: x, z, heading, type, …): the traffic must not drive through them
const LP = {};
// the parked cars the graph finds standing in a lane (graph.parkedInLanes): moving traffic the survey caught, not
// counted against the traffic
const inLaneSet = new Set(graph.parkedInLanes);
console.log('aparcados en un carril (graph.parkedInLanes):', graph.parkedInLanes.length);
const PDIM = [[3.70, 1.70], [4.28, 1.79], [4.65, 1.81], [4.42, 1.84], [4.40, 1.85]];
const parkGrid = new Map();
for (let i = 0; i < PD.length / PST; i++) {
  const k = Math.floor(PD[i * PST] / 16) * 65536 + Math.floor(PD[i * PST + 1] / 16);
  let a = parkGrid.get(k); if (!a) parkGrid.set(k, (a = [])); a.push(i);
}
function parkedHit(c) {
  const ci = Math.floor(c.x / 16), cj = Math.floor(c.z / 16);
  for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
    const a = parkGrid.get(i * 65536 + j); if (!a) continue;
    for (const p of a) {
      if (inLaneSet.has(p)) continue;
      const o = p * PST, h = PD[o + 2], d = PDIM[PD[o + 3] | 0] || PDIM[1];
      if ((PD[o] - c.x) ** 2 + (PD[o + 1] - c.z) ** 2 > 36) continue;
      if (obbOverlap(c, { x: PD[o], z: PD[o + 1], hx: Math.cos(h), hz: Math.sin(h), len: d[0], wid: d[1] }, 0.25)) return p;
    }
  }
  return -1;
}
let fails = 0;
const fail = (m) => { fails++; console.log('  FALLA: ' + m); };

function obbOverlap(a, b, shrink) {
  // separating axis test of two oriented rectangles (centre, heading, half sizes)
  const ax = [[a.hx, a.hz], [-a.hz, a.hx]], bx = [[b.hx, b.hz], [-b.hz, b.hx]];
  const dx = b.x - a.x, dz = b.z - a.z;
  for (const [ux, uz] of [...ax, ...bx]) {
    const ra = Math.abs((a.len / 2 - shrink) * (a.hx * ux + a.hz * uz)) + Math.abs((a.wid / 2 - shrink) * (-a.hz * ux + a.hx * uz));
    const rb = Math.abs((b.len / 2 - shrink) * (b.hx * ux + b.hz * uz)) + Math.abs((b.wid / 2 - shrink) * (-b.hz * ux + b.hx * uz));
    if (Math.abs(dx * ux + dz * uz) > ra + rb) return false;
  }
  return true;
}

for (const [name, site] of Object.entries(SITES)) {
  if (only && name !== only) continue;
  let clock = 0;
  let seed = +(process.env.SEED || 12345);
  const rng = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const traffic = new Traffic(graph, { count: +(process.env.N || 42), radius: +(process.env.R || 320), signalTime: () => clock, rng });
  // JIT=1: uneven frames as in a browser (8 to 50 ms, now and then a 100 ms hitch); the checks still every step
  const dt0 = 1 / 60, steps = Math.round(+secs / dt0);
  let jr = 12345; const jit = () => ((jr = (jr * 1103515245 + 12345) >>> 0) / 4294967296);
  // EXT=1: the game's cars: one stalled in a lane near the place for the first minute, one driven along a route at
  // 12 m/s that ignores the traffic (a player). The traffic must never drive into them; horns are counted
  let ext = null, moveExt = null, extHits = 0, extFault = 0, horns = 0;
  if (process.env.EXT) {
    const n = graph.nearestLane(site.x, site.z, 0, 0, 60, {}, { cars: true });
    const st = graph.lanePoint(n.group, n.lane, Math.min(graph.pieceLen(n.group) - 3, n.u + 10), {});
    const r = graph.route(site.x, site.z, site.x + 300, site.z - 250, { cars: true }) || graph.route(site.x, site.z, site.x - 300, site.z + 250, { cars: true });
    const P = r ? r.points : [];
    ext = [{ x: st.x, y: st.y, z: st.z, hx: st.hx, hz: st.hz, v: 0, len: 4.4, wid: 1.9 }, { x: 1e9, z: 1e9, hx: 1, hz: 0, v: 0, len: 4.5, wid: 1.9 }];
    let s0 = 0;
    moveExt = (t, dt) => {
      if (t > 60) ext[0].x = 1e9;
      if (P.length < 4) return;
      s0 = (s0 + 12 * dt) % ((P.length / 2 - 1) * 3);
      const k = Math.floor(s0 / 3), f = s0 / 3 - k;
      const ax = P[k * 2], az = P[k * 2 + 1], bx = P[k * 2 + 2], bz = P[k * 2 + 3], l = Math.hypot(bx - ax, bz - az);
      Object.assign(ext[1], { x: ax + (bx - ax) * f, z: az + (bz - az) * f, v: 12 });
      if (l > 1e-3) { ext[1].hx = (bx - ax) / l; ext[1].hz = (bz - az) / l; }      // (a repeated point: keep the heading)
    };
    traffic.onHorn = () => horns++;
  }
  const ms = [];
  const overlapPairs = new Set();
  let parkedHits = 0; const parkedPairs = new Set(), parkedN = new Map();
  let overlapFrames = 0, offLane = 0, worstOff = 0, samples = 0, moving = 0, vsum = 0, maxStuck = 0, stuckCars = 0;
  for (let s = 0; s < steps; s++) {
    const dt = process.env.JIT ? (jit() < 0.01 ? 0.1 : 0.008 + jit() * 0.042) : dt0;
    clock += dt;
    const t0 = performance.now();
    if (ext) moveExt(clock, dt);
    traffic.update(dt, site, ext);
    ms.push(performance.now() - t0);
    const cars = traffic.cars.filter((c) => c.alive);
    if (process.env.OVL || process.env.MUT) for (const c of cars) {
      // the last 3 s of each car, to see who moved into whom
      const h = (c._hist ||= []);
      if (s % 15 === 0) { h.push(`t${clock.toFixed(2)} ${c.kind ? 'm' + c.m : 'g' + c.g}/${c.lane} u${c.u.toFixed(2)} v${c.v.toFixed(2)} w${c.wait}${c.go ? '' : ' cede' + c.why}${c.commit ? ' C' : ''}${c.force > 0 ? ' F' : ''} n${c.nextM} d${c.dLine.toFixed(1)}`); if (h.length > 24) h.shift(); }
    }
    // TRACE="x,z,r[,t0,t1]": every half second, the cars within r m of (x, z) and why they go as they do
    if (process.env.TRACE && s % 30 === 0) {
      const [tx, tz, tr, t0 = 0, t1 = 1e9] = process.env.TRACE.split(',').map(Number);
      if (clock >= t0 && clock <= t1) for (const c of cars) if (Math.hypot(c.x - tx, c.z - tz) < tr) console.log('   traza t=' + clock.toFixed(1), JSON.stringify(traffic.explain(c)),
        'm', c.kind ? c.m : -1, 'occ', c.occM, c.occM2, 'conf', c.nextM >= 0 ? [...graph.movement(c.nextM).conflicts].join(',') : '',
        ...(c.nextM >= 0 && traffic._nar ? (() => { const go = graph.movement(c.nextM).gOut; return ['nar', go, graph.edgeNarrow[go >> 1], 'occOp', traffic._nar.occ[go ^ 1], 'occ', traffic._nar.occ[go], 'waitOp', traffic._nar.wait[go ^ 1], 'arrive', c.arrive, 'held', Array.from(c.nar.slice(0, c.narN)).join(',')]; })() : []));
    }
    if (process.env.MUT && s % 30 === 0) for (const c of cars) {
      const d = c.blocker >= 0 ? traffic.cars[c.blocker] : null;
      if (!d || d.blocker !== c.i || c.i > d.i || c.v > 0.1 || d.v > 0.1) continue;
      const key = 'm' + c.i + '-' + d.i;
      if (overlapPairs.has(key)) continue;
      overlapPairs.add(key);
      const mc = c.kind ? c.m : c.pm, md = d.kind ? d.m : d.pm;
      const conf = mc >= 0 && md >= 0 ? graph.movement(mc).conflicts.has(md) : null;
      console.log('   bloqueo mutuo t=' + clock.toFixed(1), 'mov', mc, md, 'nodos', mc >= 0 ? graph.movement(mc).node : -1, md >= 0 ? graph.movement(md).node : -1, 'conflicto', conf,
        '\n     ' + c.i + ': ' + (c._hist || []).join(' | '), '\n     ' + d.i + ': ' + (d._hist || []).join(' | '));
    }
    if (s % 6 === 0) {
      for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
        const a = cars[i], b = cars[j];
        if (a.level !== b.level || (a.x - b.x) ** 2 + (a.z - b.z) ** 2 > 49) continue;
        if (obbOverlap(a, b, 0.06)) {      // (as strict as trafico.mjs: 0.12 m between the two)
          overlapFrames++;
          const key = Math.min(a.i, b.i) + '-' + Math.max(a.i, b.i);
          if (process.env.OVL && !overlapPairs.has(key)) {
            const info = (x) => { const id = x.kind ? x.m : x.pm; if (id < 0) return null; const m = graph.movement(id); return { id, node: m.node, gIn: m.gIn, l: m.laneIn, gOut: m.gOut, lo: m.laneOut, n: m.n, pts: m.pts }; };
            const A = info(a), B = info(b);
            let dmin = null;
            if (A && B) { dmin = 1e9; for (let i = 0; i < A.n; i++) for (let j = 0; j < B.n; j++) dmin = Math.min(dmin, Math.hypot(A.pts[i * 3] - B.pts[j * 3], A.pts[i * 3 + 1] - B.pts[j * 3 + 1])); }
            const strip = (o) => o && { id: o.id, node: o.node, gIn: o.gIn, l: o.l, gOut: o.gOut, lo: o.lo };
            console.log('   movimientos', JSON.stringify(strip(A)), JSON.stringify(strip(B)), 'conflicto', A && B ? graph.movement(A.id).conflicts.has(B.id) : null, 'dmin', dmin && dmin.toFixed(2),
              'nodos a', A && B ? Math.hypot(graph.nodeX[A.node] - graph.nodeX[B.node], graph.nodeZ[A.node] - graph.nodeZ[B.node]).toFixed(1) : '');
          }
          if (process.env.OVL && !overlapPairs.has(key)) console.log('   solape t=' + clock.toFixed(2), JSON.stringify(traffic.explain(a)), '\n                ', JSON.stringify(traffic.explain(b)), '\n     ' + a.i + ': ' + (a._hist || []).join(' | '), '\n     ' + b.i + ': ' + (b._hist || []).join(' | '));
          overlapPairs.add(key);
        }
      }
      if (ext) for (const c of cars) for (const e of ext) {
        if ((c.x - e.x) ** 2 + (c.z - e.z) ** 2 > 49) continue;
        if (!obbOverlap(c, { x: e.x, z: e.z, hx: e.hx, hz: e.hz, len: e.len, wid: e.wid }, 0.12)) continue;
        extHits++;
        // the traffic car's fault if it drove into it: into the stalled one, or into the moving one from behind (that
        // one ahead and slower along the traffic car's way); not when the player cuts in or rams it
        const ahead = (e.x - c.x) * c.hx + (e.z - c.z) * c.hz > 0, ve = e.v * (e.hx * c.hx + e.hz * c.hz);
        const across = e.v * Math.abs(e.hx * c.hz - e.hz * c.hx);          // the player crossing its way fast
        if (c.v > 0.5 && ahead && ve > -0.5 && ve < c.v - 1 && across < 3) { extFault++; if (process.env.OVL) console.log('   choca con coche del juego t=' + clock.toFixed(2), JSON.stringify(traffic.explain(c)), JSON.stringify(e)); }
      }
      for (const c of cars) {
        const ph = parkedHit(c);
        if (ph >= 0 && process.env.PWATCH == ph && parkedN.get(ph) % 50 === 0) console.log("   vigila", ph, JSON.stringify(traffic.explain(c)));
        if (ph >= 0) { parkedHits++; parkedN.set(ph, (parkedN.get(ph) || 0) + 1); if (process.env.PARK && !parkedPairs.has(ph)) console.log('   aparcado', ph, JSON.stringify(traffic.explain(c))); parkedPairs.add(ph); }
        samples++; vsum += c.v; if (c.v > 1) moving++;
        if (c.kind === 0 && c.u > c.len && c.u < graph.pieceLen(c.g) - 1) {
          // distance from the car's centre to its lane (the curve between its axles: the body cuts inside a bend)
          const p = graph.lanePoint(c.g, c.lane, c.u - c.len / 2, {});
          let off = 1e9;
          for (let t = c.len * 0.22; t <= c.len * 0.78 + 1e-6; t += c.len * 0.07) { graph.lanePoint(c.g, c.lane, c.u - t, LP); off = Math.min(off, Math.hypot(LP.x - c.x, LP.z - c.z)); }
          off -= Math.abs(c.side);
          if (off > 0.6) { offLane++; if (process.env.OFF) console.log('   fuera t=' + clock.toFixed(1), off.toFixed(2), 'side', c.side.toFixed(2), 'k', p.k !== undefined ? p.k.toFixed(3) : '', JSON.stringify(traffic.explain(c))); }
          worstOff = Math.max(worstOff, off);
          if (p.hx * c.hx + p.hz * c.hz < 0.5) offLane++;
        }
        maxStuck = Math.max(maxStuck, c.stuck);
        if (process.env.DUMP && c.stuck > 30) {
          for (const d of traffic.cars) if (d.alive) console.log('   ', JSON.stringify(traffic.explain(d)));
          process.exit(2);
        }
        if (process.env.WHY && c.stuck > 30 && c.stuck < 30.11) {
          console.log('   atascado t=' + clock.toFixed(0), JSON.stringify(traffic.explain(c)));
          for (let k = c.waitFor, n = 0; k >= 0 && n < (+process.env.WHYN || 8); k = traffic.cars[k].waitFor, n++) console.log('     espera a', JSON.stringify(traffic.explain(traffic.cars[k])));
        }
      }
    }
  }
  stuckCars = traffic.stats.stuck;
  ms.sort((a, b) => a - b);
  const med = ms[Math.floor(ms.length / 2)], p99 = ms[Math.floor(ms.length * 0.99)];
  console.log(`${site.label}: ${secs} s · ${traffic.stats.cars} coches · aparecidos ${traffic.stats.spawned}, retirados ${traffic.stats.despawned} ${JSON.stringify(traffic.stats.why)}`);
  console.log(`  velocidad media ${(vsum / samples * 3.6).toFixed(1)} km/h, en marcha ${(100 * moving / samples).toFixed(0)} % · solapes ${overlapFrames} (${overlapPairs.size} parejas) · rojos saltados ${traffic.stats.redRun}`);
  console.log(`  fuera del carril ${offLane} (peor ${worstOff.toFixed(2)} m) · parado más tiempo ${maxStuck.toFixed(0)} s, atascados ahora ${stuckCars} · coste mediana ${med.toFixed(3)} ms, p99 ${p99.toFixed(3)} ms`);
  console.log(`  coches aparcados atravesados: ${parkedPairs.size} (${parkedHits} muestras)`);
  if (process.env.PARK) console.log('   por coche', JSON.stringify([...parkedN].sort((p, q) => q[1] - p[1]).slice(0, 12)));
  if (ext) {
    console.log(`  coches del juego: contactos ${extHits} (culpa del tráfico ${extFault}) · bocinazos ${horns}`);
    if (extFault) fail(`${name}: el tráfico choca con los coches del juego`);
  }
  if (overlapPairs.size) fail(`${name}: coches que se solapan (${[...overlapPairs].slice(0, 6).join(' ')})`);
  if (traffic.stats.redRun) fail(`${name}: ${traffic.stats.redRun} rojos saltados`);
  if (offLane) fail(`${name}: ${offLane} muestras fuera del carril`);
  if (stuckCars > 1) fail(`${name}: ${stuckCars} coches atascados`);
  if (moving / samples < 0.35) fail(`${name}: solo ${(100 * moving / samples).toFixed(0)} % en marcha`);
}
console.log(fails ? `${fails} fallos` : 'todo bien');
process.exit(fails ? 1 : 0);
