// Traffic: cars driving the street network of the map (world/roadGraph.js) around a point of interest, for any
// game built on the map. Each car keeps to its lane, follows the car ahead (Intelligent Driver Model), stops at red
// lights (and at amber when it can), gives way at junctions (by the class of the street, roundabouts first, give
// way / stop signs) and does not enter a junction it cannot leave, turns along smooth curves with its indicators
// on, and brakes for what crosses its path, cars of the game included (the player: it brakes, moves aside and may
// sound the horn). Drawn as instanced copies of the parked cars' models (assets/models/cars.glb), with brake
// lights and indicators.
//
//   const traffic = new Traffic(graph, { scene, models: await loadTrafficModels(), count, radius, signalTime });
//   traffic.update(dt, focus, externals)   focus: { x, z } (the camera, the player); externals: cars of the game,
//                                          [{ x, z, y?, hx, hz, len, wid, v }] (heading unit vector, speed m/s)
//   traffic.boxes / traffic.count           oriented boxes of the cars, BOX floats each (see BOX below): obstacles
//                                          for a game's physics
//   traffic.onHorn = (x, y, z, i) => …     a car sounds its horn at an external car (blocking it, cutting in)
//   traffic.lights = 0..1                   head and tail lights (night)
//   traffic.camera = camera                 LOD distances from it (default: the focus), and its view (to 250 m) is
//                                          where cars do not appear or vanish; a game's own test instead:
//                                          traffic.visible = (x, y, z) => bool
//   traffic.stats                           cars, spawned, despawned (and why), stuck, ms (simulation), msDraw
//   traffic.explain(car)                    why it is stopped, whom it gives way to (tests, debugging)
//   traffic.loosen(i)                       the game takes car i over (knocked out of its lane in a crash): it leaves
//                                          the traffic rules, keeps its box (the others brake for it) and its hazard
//                                          lights; traffic.setPose(i, x, y, z, axes, v) moves it (axes: the model's
//                                          forward, up and right, 9 floats). Taken away once out of sight and still
//                                          for a few seconds, or with traffic.remove(i)
//   traffic.dispose()
//
// Junction rules, in order: a car inside the junction on a crossing movement holds everybody (a car inside never
// gives way to one waiting for it); a car that cannot stop any more goes; then the rank of the street, a left turn
// gives way, and the first to arrive goes first (also when it waits only for the junction to clear). Nodes a few
// metres apart are one junction (graph.movements links their conflicts), and a car goes into a junction only if it
// can go on through the next one when it is that close. Gridlocks (a full small roundabout, cars waiting for each
// other in a ring) are found by following who waits for whom; one of the ring, inside a junction if there is one,
// goes anyway, still checking its path. Two cars merging into one lane: the one further from it follows the other.
// A narrow street (graph.edgeNarrow, one lane for both ways) is let through one way at a time, first come first
// served, holding the whole run of narrow pieces. A car stuck long and out of sight is taken away.
// Each car picks its way at random as it goes, weighted by the class of the street, straight on and keeping to the
// same street; it turns round (a U-turn, or through a gap in a median) only rarely, and keeps out of dead ends.
//
// Without a scene it only simulates (tests in Node). Signals: graph.signals with the same 60 s cycle the lenses
// show (props.js); pass signalTime: () => propUniforms.uTime.value so both read the same clock.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeCarMaterial, CAR_PBR, CAR_COLOURS } from './carMaterials.js';
import { Q } from '../core/quality.js';
import { signalState, LIGHT, CLASS_WEIGHT } from './roadGraph.js';

export const TRAFFIC_TIERS = {
  low: { count: 16, radius: 210 }, medium: { count: 28, radius: 260 }, high: { count: 42, radius: 320 }, ultra: { count: 56, radius: 380 },
};
// box layout: centre x, y, z · heading hx, hz · half length, half width, height · speed (m/s) · car index
export const BOX = 10;

const TYPES = ['city', 'hatch', 'sedan', 'suv', 'van'];
const TYPE_DIMS = [[3.70, 1.70, 1.51], [4.28, 1.79, 1.48], [4.65, 1.81, 1.47], [4.42, 1.84, 1.65], [4.40, 1.85, 1.85]];   // length, width, height (no mirrors)
const TYPE_MIX = [0.17, 0.33, 0.22, 0.18, 0.10];
const LOD_D = [32, 120];          // m × Q.ds: LOD 0 / 1 / 2 (as the parked cars)
// driving (IDM): max acceleration, comfortable deceleration, time headway, jam distance
const A_MAX = 1.7, B_COMF = 2.6, B_MAX = 8.5, HEADWAY = 1.25, JAM = 2.0;
const MARGIN = 0.18;              // m of clearance beside another car's body
const PAD = 0.25;                 // m along it

const TMP = { x: 0, y: 0, z: 0, hx: 1, hz: 0, v: 99, k: 0, t: 0 };
const TMP_NAR = new Int32Array(4);
const TMP2 = { x: 0, y: 0, z: 0, hx: 1, hz: 0, v: 99, k: 0, t: 0 };
const MAXS = 48;                  // path samples per car
const SV = new Float32Array(MAXS), SX = new Float32Array(MAXS), SZ = new Float32Array(MAXS), SD = new Float32Array(MAXS), SHX = new Float32Array(MAXS), SHZ = new Float32Array(MAXS);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

class Car {
  constructor(i) {
    this.i = i; this.alive = false;
    this.plan = new Int32Array(6); this.planN = 0;
    this.nar = new Int32Array(4); this.narN = 0; this.narWait = false;   // narrow street ways it is in or bound into
    this.col = new Float32Array(3);
    this.wait = 0; this.held = false; this.x = 1e9; this.z = 1e9; this.y = 0;
    this.loose = false; this.R = new Float32Array(9); this.stillT = 0;   // taken over by the game (Traffic.loosen)
  }
}

export class Traffic {
  constructor(graph, { scene = null, models = null, count, radius, signalTime = null, rng = Math.random, material = null } = {}) {
    const tier = TRAFFIC_TIERS[Q.tier] || TRAFFIC_TIERS.high;
    this.g = graph;
    this.max = count ?? tier.count;
    this.radius = radius ?? tier.radius;
    this.rng = rng;
    this.signalTime = signalTime || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000);
    this.cars = Array.from({ length: this.max }, (_, i) => new Car(i));
    this.boxes = new Float32Array(this.max * BOX);
    this.count = 0;
    this.time = 0;
    this.lights = 0;
    this.camera = null;
    this.visible = null;
    this._frustum = new THREE.Frustum(); this._pv = new THREE.Matrix4(); this._vp = new THREE.Vector3();
    this.onHorn = null;
    this.stats = { cars: 0, spawned: 0, despawned: 0, stuck: 0, ms: 0, msDraw: 0, redRun: 0, why: {} };
    this._cand = []; this._candW = []; this._candTot = 0; this._candAt = { x: 1e9, z: 1e9 };
    this._edges = [];
    this._sv = SV; this._next = 0.6; this._hitK = 0;
    this._filled = false;
    // narrow streets (graph.edgeNarrow): one lane for both ways, one way at a time. Cars in (or bound into) each way
    // of each, and the earliest arrival waiting to go in
    const nE = graph.edgeLen.length;
    this._nar = graph.edgeNarrow && graph.edgeNarrow.some((v) => v) ? { occ: new Uint16Array(nE * 2), wait: new Float32Array(nE * 2) } : null;
    this.scene = scene;
    this.group = null;
    if (scene && models) this._buildMeshes(models, material);
  }

  // in sight? the game's own test (this.visible(x, y, z)), or the camera's view up to 250 m (this.camera); with
  // neither, nothing is seen. Cars are not made to appear or vanish where they are seen
  _seen(x, y, z) {
    if (this.visible) return this.visible(x, y, z);
    if (!this.camera) return false;
    const p = this.camera.position;
    if ((x - p.x) ** 2 + (z - p.z) ** 2 > (250 * Q.ds) ** 2) return false;
    return this._frustum.containsPoint(this._vp.set(x, y, z));
  }

  // ---------------------------------------------------------------------------------------------- per frame
  update(dt, focus, externals = null) {
    const t0 = now();
    dt = Math.min(dt, 0.1);
    this.time += dt;
    this.tSig = this.signalTime();
    if (this.camera && !this.visible) {
      this._pv.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
      this._frustum.setFromProjectionMatrix(this._pv);
    }
    if (focus) this._population(focus);
    const cars = this.cars, n = cars.length;
    // A: where each car is going next (the next junction, how far its stop line is)
    for (let i = 0; i < n; i++) { const c = cars[i]; if (c.alive && !c.loose) this._junctionInfo(c); }
    if (this._nar) this._narrowCount();
    // B: junction decisions (who goes first), on everybody's state of this frame
    for (let i = 0; i < n; i++) { const c = cars[i]; if (c.alive && !c.loose) this._decide(c); }
    // C: what is ahead (cars, the game's cars, lights, stop lines, curves) -> acceleration
    for (let i = 0; i < n; i++) { const c = cars[i]; if (c.alive && !c.loose) this._drive(c, externals, dt); }
    this._unlock(dt);
    // D: move
    for (let i = 0; i < n; i++) { const c = cars[i]; if (c.alive && !c.loose) this._advance(c, dt); }
    // E: pose, boxes
    let nb = 0, stuck = 0;
    for (let i = 0; i < n; i++) {
      const c = cars[i];
      if (!c.alive) continue;
      if (!c.loose) this._pose(c, dt);
      if (c.stuck > 30) stuck++;
      const o = nb * BOX, B = this.boxes;
      B[o] = c.x; B[o + 1] = c.y; B[o + 2] = c.z; B[o + 3] = c.hx; B[o + 4] = c.hz;
      B[o + 5] = c.len / 2; B[o + 6] = c.wid / 2; B[o + 7] = c.hgt; B[o + 8] = c.v; B[o + 9] = i;
      nb++;
    }
    this.count = nb;
    this.stats.cars = nb; this.stats.stuck = stuck;
    const t1 = now();
    if (this.group) this._draw(focus, dt);
    this.stats.ms = t1 - t0; this.stats.msDraw = now() - t1;
  }

  // ---------------------------------------------------------------------------------------------- population
  _population(f) {
    const R = this.radius, R2out = (R * 1.15) ** 2;
    const moved = Math.hypot(f.x - this._candAt.x, f.z - this._candAt.z);
    if (moved > R * 0.8) this._filled = false;          // a jump (a new place): fill again, in sight or not
    if (moved > 40) this._candidates(f);
    for (const c of this.cars) {
      if (!c.alive) continue;
      const d2 = (c.x - f.x) ** 2 + (c.z - f.z) ** 2;
      const seen = this._seen(c.x, c.y + 1, c.z);
      if (c.loose) {
        // a wreck of the game's: away once nobody sees it and it has stood still a moment (or far off)
        if (!seen && (d2 > R2out || this.time - c.stillT > 3)) this._kill(c, 'loose');
        continue;
      }
      if (d2 > R2out && !(seen && d2 < (R * 1.5) ** 2)) this._kill(c, 'far');
      else if (c.stuck > 45 && (!seen || c.stuck > 90)) this._kill(c, 'stuck');
      else if (c.end && (!seen || c.stuck > 8)) this._kill(c, 'end');
    }
    let alive = 0;
    for (const c of this.cars) if (c.alive) alive++;
    const want = this.max - alive;
    if (want <= 0) return;
    const fill = !this._filled;
    for (let k = 0, tries = fill ? want * 8 : 6; k < tries && alive < this.max; k++) if (this._spawn(f, fill)) alive++;
    if (fill) this._filled = true;
  }
  _candidates(f) {
    this._candAt.x = f.x; this._candAt.z = f.z;
    const g = this.g, list = g.edgesNear(f.x, f.z, this.radius, this._edges);
    this._cand.length = 0; this._candW.length = 0;
    let tot = 0;
    for (const e of list) for (let d = 0; d < 2; d++) {
      const gid = e * 2 + d;
      if (!g.groupCars[gid]) continue;
      const w = (CLASS_WEIGHT[g.edgeCls[e]] || 0) * g.pieceLen(gid) * g.groupLanes[gid];
      if (w <= 0) continue;
      tot += w; this._cand.push(gid); this._candW.push(tot);
    }
    this._candTot = tot;
  }
  _spawn(f, fill) {
    if (!this._cand.length) return false;
    const g = this.g, R = this.radius;
    const pick = this.rng() * this._candTot;
    let lo = 0, hi = this._candW.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this._candW[m] < pick) lo = m + 1; else hi = m; }
    const gid = this._cand[lo], lane = Math.floor(this.rng() * g.groupLanes[gid]);
    const pl = g.pieceLen(gid);
    if (pl < 8) return false;
    if (this._nar && g.edgeNarrow[gid >> 1] && (this._nar.occ[gid] || this._nar.occ[gid ^ 1])) return false;
    const u = 5 + this.rng() * (pl - 5);
    const p = g.lanePoint(gid, lane, u, TMP);
    const d = Math.hypot(p.x - f.x, p.z - f.z);
    if (d > R) return false;
    if (!fill) {
      if (d < R * 0.55) return false;
      if (d < R * 0.9 && this._seen(p.x, p.y + 1, p.z)) return false;
    }
    for (const o of this.cars) if (o.alive && (o.x - p.x) ** 2 + (o.z - p.z) ** 2 < 14 * 14) return false;
    // a red light just ahead: not here
    for (const s of g.stopsOf(gid)) if (s.u > u && s.u - u < 45 && signalState(s.phase, this.tSig) !== LIGHT.GREEN) return false;
    let c = null;
    for (const o of this.cars) if (!o.alive) { c = o; break; }
    if (!c) return false;
    const r = this.rng();
    let ty = 0;
    for (let a = 0, k = 0; k < TYPES.length; k++) { a += TYPE_MIX[k]; if (r < a) { ty = k; break; } ty = k; }
    c.alive = true; c.type = ty; c.loose = false;
    const dims = TYPE_DIMS[ty];
    c.len = dims[0]; c.wid = dims[1]; c.hgt = dims[2];
    pickColour(this.rng(), c.col);
    c.kind = 0; c.g = gid; c.lane = lane; c.u = u; c.m = -1;
    c.pk = -1; c.pg = gid; c.pl = lane; c.pm = -1; c.plen = 0;
    c.planN = 0; c.hint = -1; c.phint = -1;
    c.factor = 0.88 + this.rng() * 0.22;
    c.v = Math.min(g.edgeSpeed[gid >> 1] * c.factor, p.v) * 0.7; c.a = 0;
    c.arrive = 0; c.commit = false; c.ready = false; c.go = false; c.signStop = false; c.amber = -1;
    c.nextM = -1; c.dLine = 1e9; c.occM = -1; c.occM2 = -1; c.lastM = -1; c.narN = 0; c.narWait = false;
    c.stuck = 0; c.end = false; c.wait = 0; c.held = false; c.why = -1; c.waitFor = -1; c.force = 0; c.seen = 0; c.lightStop = 1e9; c.lightHeld = false; c.boxed = false; c.blocker = -1; c.blockT = 0; c.ignore = -1; c.ignoreT = 0;
    c.brake = 0; c.brakeHold = 0; c.ind = 0; c.blink = this.rng();
    c.side = 0; c.sideT = 0; c.sideHold = 0; c.passT = 0; c.horn = 0; c.hornWait = 0;
    c.level = this._levelOf(gid);
    c.x = p.x; c.y = p.y; c.z = p.z; c.hx = p.hx; c.hz = p.hz; c.pitch = 0;
    this._plan(c, 1);
    this._pose(c, 0);
    this.stats.spawned++;
    return true;
  }
  _kill(c, why) { c.alive = false; this.stats.despawned++; this.stats.why[why] = (this.stats.why[why] || 0) + 1; }
  _levelOf(gid) {
    const e = gid >> 1, f = this.g.edgeFlags[e];
    return this.g.edgeLayer[e] + ((f & 2) && this.g.edgeLayer[e] <= 0 ? 1 : 0);
  }

  // ---------------------------------------------------------------------------------------------- route
  // the lane piece that precedes plan[k]: the current one (or the one after the current movement), then the
  // out lane of plan[k-1]
  _plan(c, need) {
    const g = this.g;
    while (c.planN < need && c.planN < c.plan.length) {
      let gid, lane;
      if (c.planN === 0) {
        if (c.kind === 0) { gid = c.g; lane = c.lane; }
        else { const m = g.movement(c.m); gid = m.gOut; lane = m.laneOut; }
      } else {
        const prev = c.plan[c.planN - 1];
        if (prev < 0) return;
        const m = g.movement(prev); gid = m.gOut; lane = m.laneOut;
      }
      c.plan[c.planN++] = this._choose(gid, lane, c);
      if (c.plan[c.planN - 1] < 0) return;
    }
  }
  _choose(gid, lane, c) {
    const g = this.g, opts = g.movesFrom(gid, lane);
    if (!opts.length) return -1;
    const nameIn = g.edgeName[gid >> 1];
    let tot = 0;
    for (let i = 0; i < opts.length; i++) tot += this._weight(opts[i], nameIn);
    if (tot <= 0) return -1;
    let r = this.rng() * tot;
    for (let i = 0; i < opts.length; i++) { r -= this._weight(opts[i], nameIn); if (r <= 0) return opts[i]; }
    return opts[opts.length - 1];
  }
  _weight(mid, nameIn) {
    const g = this.g, m = g.movement(mid), go = m.gOut, e = go >> 1;
    if (!g.groupCars[go]) return 0;
    let w = (CLASS_WEIGHT[g.edgeCls[e]] || 0) + 0.03;
    if (m.kind === 2 || this._crossTurn(m)) w *= 0.02;              // U-turn: only at a dead end, and rather not
    else if (Math.abs(m.turn) < 0.5) w *= 2.2;                     // straight on
    if (nameIn >= 0 && g.edgeName[e] === nameIn) w *= 1.6;           // the same street
    const sink = g.groupSink(go);
    if (sink === 1) w *= 0.01;                                         // no way out for cars
    else if (sink === 2) w *= 0.05;                                    // a dead end, or the way on is not for cars
    return w;
  }

  // turning round through a gap in a median: a left turn onto a short crossing whose only ways on turn left again
  _crossTurn(m) {
    const g = this.g, go = m.gOut;
    if (m.turn > -0.6 || g.edgeLen[go >> 1] > 20) return false;
    let n = 0;
    for (const id of g.movements(g.groupEnd(go)).list) {
      const mm = g.movement(id);
      if (mm.gIn !== go || !g.groupCars[mm.gOut]) continue;
      if (m.turn + mm.turn > -2.0) return false;
      n++;
    }
    return n > 0;
  }

  // ---------------------------------------------------------------------------------------------- junctions
  _junctionInfo(c) {
    const g = this.g;
    this._plan(c, 2);
    if (c.kind === 0) c.dLine = g.pieceLen(c.g) - c.u;
    else { const m = g.movement(c.m); c.dLine = (m.len - c.u) + g.pieceLen(m.gOut); }
    // the next junction that asks anything of it: movements with nothing to cross or give way to (a bend of the
    // way, a node between two pieces of a street) are passed over, so a junction just after one is seen in time
    c.nextM = -1;
    for (let k = 0; k < c.plan.length; k++) {
      if (k >= c.planN) this._plan(c, k + 1);
      const id = k < c.planN ? c.plan[k] : -1;
      if (id < 0) break;
      const m = g.movement(id);
      if (m.conflicts.size || g.groupYield[m.gIn] === 2 || g.edgeNarrow[m.gOut >> 1] || c.dLine > 80) { c.nextM = id; break; }
      c.dLine += m.len + g.pieceLen(m.gOut);
    }
    // the line it waits at: a little behind the end of the piece where the others' turns sweep past it (m.hold)
    if (c.nextM >= 0) c.dLine -= g.movement(c.nextM).hold;
    // occupying: the movement it is on, or the one its tail is still in
    c.occM = c.kind === 1 ? c.m : (c.pk === 1 && c.u < c.len + 0.5 ? c.pm : -1);
    // and the one before, through a piece shorter than the car (a junction of two nodes close together)
    // (not along a roundabout: its ring flows on, and the entries would wait for good)
    c.occM2 = c.kind === 1 && c.lastM >= 0 && c.u + g.pieceLen(c.pg) < c.len + 0.5 && !g.movement(c.lastM).ring ? c.lastM : -1;
  }
  _decide(c) {
    const g = this.g;
    c.go = true;
    if (c.nextM < 0) return;
    const m = g.movement(c.nextM);
    const zone = Math.max(16, c.v * c.v / (2 * 2.0) + 10);
    if (c.dLine > zone) { c.arrive = 0; c.commit = false; c.ready = false; return; }
    if (!c.arrive) c.arrive = this.time;
    // a stop sign: stop at the line first
    if (g.groupYield[m.gIn] === 2 && !c.signStop) {
      if (c.v < 0.3 && c.dLine < 3) c.signStop = true;
      else { c.go = false; c.ready = false; return; }
    }
    const forced = c.force > 0;
    let ok = !m.conflicts.size || this._canGo(c, m, c.dLine, forced);
    // a junction right after this one (closer than a car length or so): it goes into the first only if it may
    // also go on through the second, not to stop between the two in the way of others
    if (ok && !forced) {
      let k = 0;
      while (k < c.planN && c.plan[k] !== m.id) k++;
      let d2 = c.dLine + m.len, mm = m;
      for (k++; k < c.plan.length && ok; k++) {
        d2 += g.pieceLen(mm.gOut);
        if (d2 - c.dLine - m.len > c.len + 3) break;
        if (k >= c.planN) this._plan(c, k + 1);
        if (k >= c.planN || c.plan[k] < 0) break;
        mm = g.movement(c.plan[k]);
        if (mm.conflicts.size && !this._canGo(c, mm, d2)) ok = false;
        d2 += mm.len;
      }
    }
    let narrowOk = true;
    if (this._nar && ok) narrowOk = ok = this._narrowGo(c, m);
    if (!m.conflicts.size && ok) { c.ready = true; c.go = true; return; }
    if (!ok && c.commit && narrowOk) ok = true;
    if (ok && c.dLine < c.v * c.v / (2 * 5.5) + 1.0) c.commit = true;
    c.go = ok; c.ready = ok;
  }
  // the narrow streets: who is in each way of each, or holds it (bound into it, or through it along a run of narrow
  // pieces), and who waits to go in
  _narrowCount() {
    const g = this.g, N = g.edgeNarrow, occ = this._nar.occ, wt = this._nar.wait, cars = this.cars;
    occ.fill(0); wt.fill(1e9);
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (!c.alive || c.loose) continue;
      let cur = -1;
      if (c.kind === 0) cur = c.g;
      else {
        const m = g.movement(c.m);
        cur = N[m.gOut >> 1] ? m.gOut : N[m.gIn >> 1] && c.u < c.len ? m.gIn : m.gOut;     // its tail still in
      }
      if (N[cur >> 1]) occ[cur]++;
      if (c.narN) {
        // the pieces it holds: from the one it is in on (those behind are let go), or all if it is bound in
        let j = 0;
        while (j < c.narN && c.nar[j] !== cur) j++;
        if (j < c.narN) { for (let k = j; k < c.narN; k++) c.nar[k - j] = c.nar[k]; c.narN -= j; }
        else if (!(c.ready && c.go)) c.narN = 0;
        for (let k = 0; k < c.narN; k++) if (c.nar[k] !== cur) occ[c.nar[k]]++;
      }
      if (c.narWait && c.arrive && c.nextM >= 0) { const go = g.movement(c.nextM).gOut; if (c.arrive < wt[go]) wt[go] = c.arrive; }
    }
  }
  // a narrow street ahead (one lane for both ways): in only if nobody is in it or holds it the other way and nobody
  // waiting at its other end came first; along the plan, while narrow pieces follow each other. Going: the pieces
  // are held at once (so the cars deciding after it in this frame see them), until it is through
  _narrowGo(c, m) {
    const g = this.g, N = g.edgeNarrow, { occ, wait } = this._nar;
    c.narWait = false;
    if (!N[m.gOut >> 1]) return true;
    let k = 0;
    while (k < c.planN && c.plan[k] !== m.id) k++;
    const own = c.kind === 0 ? c.g : g.movement(c.m).gIn;
    let n = 0;
    for (let gg = m.gOut; N[gg >> 1] && n < 4;) {
      const op = gg ^ 1;
      let held = false;
      for (let j = 0; j < c.narN; j++) if (c.nar[j] === gg) held = true;
      if (!held && (occ[op] - (own === op ? 1 : 0) > 0 || wait[op] < c.arrive)) { c.narWait = true; return false; }
      TMP_NAR[n++] = gg;
      if (++k >= c.planN) this._plan(c, k + 1);
      if (k >= c.planN || c.plan[k] < 0) break;
      gg = g.movement(c.plan[k]).gOut;
    }
    return this._narrowHold(c, n);
  }
  _narrowHold(c, n) {
    const occ = this._nar.occ;
    for (let j = 0; j < n; j++) {
      let had = false;
      for (let i = 0; i < c.narN; i++) if (c.nar[i] === TMP_NAR[j]) had = true;
      if (!had) occ[TMP_NAR[j]]++;
    }
    for (let j = 0; j < n; j++) c.nar[j] = TMP_NAR[j];
    c.narN = n;
    return true;
  }
  // may c go into movement m (dLine ahead)? forced (breaking a gridlock): only a car inside the junction holds it
  _canGo(c, m, dLine, forced = false) {
    const g = this.g, cars = this.cars;
    c.why = -1;
    const cOcc = c.occM >= 0 ? g.movement(c.occM) : null;
    const x = Math.max(0, dLine) + m.hold + m.len + c.len;
    const tc = (Math.sqrt(c.v * c.v + 2 * 1.8 * x) - c.v) / 1.8;      // time to clear the junction
    // merging into the lane of the other (entering a roundabout, joining a street): enough to be in it ahead of it
    const xm = Math.max(0, dLine) + m.hold + m.len;
    const tm = (Math.sqrt(c.v * c.v + 2 * 1.8 * xm) - c.v) / 1.8 - 0.6;
    for (let i = 0; i < cars.length; i++) {
      const d = cars[i];
      if (d === c || !d.alive) continue;
      // inside the junction on a crossing / merging movement
      if (d.occM >= 0 && d.occM !== m.id && m.conflicts.has(d.occM)) { c.why = d.i * 10 + 1; return false; }
      if (d.occM2 >= 0 && d.occM2 !== m.id && m.conflicts.has(d.occM2)) { c.why = d.i * 10 + 1; return false; }
      if (forced || d.nextM < 0 || d.nextM === m.id) continue;
      const md = g.movement(d.nextM);
      if (!m.conflicts.has(md.id) || d.dLine > 70) continue;
      if (cOcc && cOcc.conflicts.has(md.id)) continue;               // c is in d's way inside the junction: d waits for it
      if (d.lightStop <= d.dLine + 0.5) continue;                     // it stops at a red light before the junction
      const eta = d.dLine / Math.max(d.v, 0.5);
      const t = md.gOut === m.gOut && md.laneOut === m.laneOut ? tm : tc;
      const cantStop = d.commit || d.dLine < d.v * d.v / (2 * 4.5) + 0.5;
      if (cantStop && eta < t + 1.0) { c.why = d.i * 10 + 2; return false; }
      if (this._before(d, md, c, m, eta)) {
        const waiting = d.v < 1.0 && d.dLine < 4;
        // a car waiting at its line goes first when it may go (not held by the queue past the junction), and also
        // when it has waited a while only for the junction to clear: the others leave it the gap
        const claim = waiting && !d.boxed && (d.ready || (!d.go && d.why % 10 === 1 && this.time - d.arrive > 4));
        if (waiting ? claim : eta < t + 1.6) { c.why = d.i * 10 + (waiting ? 3 : 4); return false; }
      }
    }
    return true;
  }
  // does d (on movement md, eta s away) go before c (on m)? After 15 s at the line c pushes in ahead of the cars
  // still coming (they have time to brake)
  _before(d, md, c, m, eta) {
    if (c.arrive && this.time - c.arrive > 15 && eta > 2.5 && d.v > 2 && !(d.arrive && d.arrive < c.arrive)) return false;
    if (md.rank !== m.rank) return md.rank < m.rank;
    if (md.kind !== m.kind) return md.kind < m.kind;          // turning left gives way to straight on and right
    if (d.arrive && c.arrive) return d.arrive < c.arrive || (d.arrive === c.arrive && d.i < c.i);
    return false;
  }

  // ---------------------------------------------------------------------------------------------- driving
  // samples of the path ahead of the front bumper (SX, SZ, SD, SHX, SHZ), speed constraints and stops on the way
  _drive(c, ext, dt) {
    const g = this.g;
    const v = c.v;
    const look = clamp(14 + v * 3.6 + v * v / (2 * B_COMF), 26, 140);
    let v0 = 99, gap = 1e9, vl = 0, obst = -1;                     // the nearest obstacle on the path (gap, its speed)
    let gapStop = 1e9, why = 0;                                     // the nearest stop line: 1 light, 2 junction, 6 end
    let lightStop = 1e9;
    // --- walk the pieces ahead; pi: the plan entry at the end of the lane piece being walked
    let kind = c.kind, gid = c.g, lane = c.lane, mid = c.m, u = c.u, dist = 0, pi = c.kind === 1 ? -1 : 0;
    let ns = 0, firstJ = true;
    this._next = 0.6;
    for (let guard = 0; guard < 8 && dist < look; guard++) {
      let len, lim, mv = -1;
      if (kind === 0) {
        len = g.pieceLen(gid);
        lim = g.edgeSpeed[gid >> 1] * c.factor;
        // traffic lights on this piece
        const stops = g.stopsOf(gid);
        mv = pi < c.planN ? c.plan[pi] : -1;
        const hold = mv >= 0 ? g.movement(mv).hold : 0;
        for (let k = 0; k < stops.length; k++) {
          const s = stops[k];
          if (s.u < u - 0.05) continue;
          const d = dist + s.u - u - (g.signals[s.sig].atEnd ? hold : 0);
          if (d > look) break;
          const st = signalState(s.phase, this.tSig);
          if (st === LIGHT.GREEN) { if (c.amber === s.sig) c.amber = -1; continue; }
          if (c.amber === s.sig) continue;                                   // went on amber: going through
          if (st === LIGHT.AMBER && dist === 0 && d < v * v / (2 * 3.2) + 0.5) { c.amber = s.sig; continue; }   // too close to stop
          if (d < gapStop) { gapStop = d; why = 1; }
          if (d < lightStop) lightStop = d;
        }
        // the junction at its end
        const dEnd = dist + len - u;
        if (mv < 0) { if (dEnd + 0.3 < gapStop) { gapStop = dEnd + 0.3; why = 6; } }
        else if (mv === c.nextM && !c.go && dEnd - hold < gapStop) { gapStop = Math.max(0, dEnd - hold); why = 2; }
        firstJ = false;
      } else {
        const m = g.movement(mid);
        len = m.len; lim = m.vmax;
      }
      ns = this._samples(kind, gid, lane, mid, u, len, dist, ns, look);
      if (lim < 99) {
        const va = Math.sqrt(lim * lim + 2 * 1.6 * Math.max(0, dist - 2));
        if (va < v0) v0 = va;
      }
      dist += len - u;
      if (kind === 0) {
        if (mv < 0) break;
        kind = 1; mid = mv; u = 0;
        if (c.planN < pi + 2) this._plan(c, pi + 2);
      } else {
        const m = g.movement(mid);
        kind = 0; gid = m.gOut; lane = m.laneOut; u = 0; pi++;
        if (c.planN < pi + 1) this._plan(c, pi + 1);
      }
    }
    // curve limits along the samples
    const sv = this._sv;
    for (let k = 0; k < ns; k++) if (sv[k] < 99) {
      const va = Math.sqrt(sv[k] * sv[k] + 2 * 1.6 * Math.max(0, SD[k] - 2));
      if (va < v0) v0 = va;
    }
    if (c.sideHold > 0) v0 *= 0.75;
    // --- other cars on the path
    const cars = this.cars, hwA = c.wid / 2;
    const fx = c.x + c.hx * c.len / 2, fz = c.z + c.hz * c.len / 2;      // front bumper
    const gNow = c.kind === 0 ? c.g : g.movement(c.m).gOut;
    const passRoom = g.edgeNarrow[gNow >> 1] ? 0 : Math.min(0.3, (g.edgeLaneW[gNow >> 1] - c.wid) / 2 - 0.05);
    c.passT = 0;
    for (let i = 0; i < cars.length; i++) {
      const d = cars[i];
      if (d === c || !d.alive || d.level !== c.level) continue;
      const dx = d.x - fx, dz = d.z - fz, dd = dx * dx + dz * dz, rr = look + d.len;
      if (dd > rr * rr) continue;
      const head = d.hx * c.hx + d.hz * c.hz, cross = d.hx * c.hz - d.hz * c.hx;
      // one coming the other way close by on the left (two carriageways meeting a two-way street, a narrow lane):
      // keep to the right of the lane while it passes
      if (head < -0.5 && passRoom > 0.05 && dd < 400) {
        const lat = -dx * c.hz + dz * c.hx;
        if (lat < 0 && lat > -(hwA + d.wid / 2 + 1.0) && dx * c.hx + dz * c.hz > -(c.len + d.len / 2)) c.passT = passRoom;   // (until it is by)
      }
      // all of it behind the front bumper (its foremost corner along c's way)
      if (dx * c.hx + dz * c.hz + d.len / 2 * Math.abs(head) + d.wid / 2 * Math.abs(cross) < -0.3) continue;
      // the one of two cars blocking each other that goes first squeezes by: only a real touch of the bodies stops it
      const strict = d.i === c.ignore;
      // the last guard: a car just ahead (its centre ahead of ours, not coming the other way: those pass by close)
      // that our body would touch a moment from now, whatever the paths say (bodies cut corners where pieces and
      // curves meet)
      if (!strict && dd < 49 && head > -0.5) {
        const ax = d.x - c.x, az = d.z - c.z, al = ax * c.hx + az * c.hz;
        if (al > 0 || (al === 0 && d.i < c.i)) {
          const st = Math.max(0.35, v * 0.35);
          if (obbHit(c.x + c.hx * st, c.z + c.hz * st, c.hx, c.hz, c.len / 2 + 0.05, c.wid / 2 + 0.03, d.x, d.z, d.hx, d.hz, d.len / 2, d.wid / 2)
            && !obbHit(c.x, c.z, c.hx, c.hz, c.len / 2, c.wid / 2, d.x, d.z, d.hx, d.hz, d.len / 2, d.wid / 2)) {
            if (0 < gap) { gap = 0; obst = i; vl = 0; }
            continue;
          }
        }
      }
      const hit = this._hitPath(ns, Math.sqrt(dd) - d.len / 2 - d.wid - hwA, d.x, d.z, d.hx, d.hz, d.len / 2 + (strict ? 0.05 : PAD),
        d.wid / 2 + (strict ? -0.05 : head < -0.5 ? -0.1 : MARGIN), hwA);
      if (hit >= 0 && hit < gap) { gap = hit; obst = i; vl = d.v * (d.hx * SHX[this._hitK] + d.hz * SHZ[this._hitK]); }
    }
    // merging (two movements into one lane): the one further from the lane follows the other, also while they are
    // still side by side and the path ahead does not cross the other's body yet
    if (c.kind === 1) {
      const mc = g.movement(c.m), remC = mc.len - c.u;
      for (let i = 0; i < cars.length; i++) {
        const d = cars[i];
        if (d === c || !d.alive || d.loose || d.kind !== 1 || d.m === c.m) continue;
        const md = g.movement(d.m);
        if (md.gOut !== mc.gOut || md.laneOut !== mc.laneOut) continue;
        const remD = md.len - d.u;
        if (remD > remC || (remD === remC && d.i > c.i)) continue;
        const gm = Math.max(0, remC - remD - d.len - 0.6);
        if (gm < gap) { gap = gm; obst = i; vl = d.v; }
      }
    }
    // --- the game's cars
    let extHit = -1;
    if (ext) for (let i = 0; i < ext.length; i++) {
      const e = ext[i];
      if (e.y !== undefined && Math.abs(e.y - c.y) > 4) continue;
      const el = e.len || 4.4, ew = e.wid || 1.9;
      const dx = e.x - fx, dz = e.z - fz, dd = dx * dx + dz * dz;
      if (dd > (look + el) ** 2) continue;
      const along = dx * c.hx + dz * c.hz, lat = -dx * c.hz + dz * c.hx;
      // coming fast from behind in this lane: move aside and let it by
      if (along < -c.len && along > -40 && Math.abs(lat) < 2.6) {
        const ev = (e.v || 0) * (e.hx * c.hx + e.hz * c.hz);
        if (ev - v > 3) { c.sideT = Math.min(1.0, g.edgeLaneW[(c.kind === 0 ? c.g : g.movement(c.m).gOut) >> 1] * 0.32); c.sideHold = 3; }
      }
      if (along < -el / 2 - 0.5) continue;
      const hit = this._hitPath(ns, Math.sqrt(dd) - el / 2 - ew - hwA, e.x, e.z, e.hx, e.hz, el / 2 + PAD, ew / 2 + MARGIN, hwA);
      if (hit >= 0 && hit < gap) { gap = hit; obst = -2 - i; extHit = i; vl = (e.v || 0) * (e.hx * SHX[this._hitK] + e.hz * SHZ[this._hitK]); }
    }
    // don't block the junction: something stopped just past it
    // (or a light not green just past it): it waits at the line, not in the middle of the junction
    let box = false;
    if (!c.commit && c.force <= 0 && c.nextM >= 0 && c.dLine > 0.3 && gapStop > c.dLine) {
      const m = g.movement(c.nextM);
      const room = c.dLine + m.len + c.len + 1.5;
      if (m.deg >= 3 && !m.ring) {
        if (gap < 1e9 && gap > c.dLine && gap < room && Math.max(0, vl) < 2.0) {
          gapStop = c.dLine; box = true;
          why = obst >= 0 && cars[obst].wait === 1 ? 1 : 2;          // the queue of a red light
        } else if (lightStop > c.dLine && lightStop < room - 1.5) { gapStop = c.dLine; box = true; why = 1; }
      }
    }
    c.boxed = box;
    // --- acceleration (IDM): free road, the obstacle, the stop line
    const vdes = Math.max(0.1, Math.min(v0, 40));
    const aFree = A_MAX * (1 - Math.pow(Math.min(v / vdes, 2), 4));
    const aCar = gap < 1e9 ? idm(v, vl, gap, JAM, vdes) : 99;
    const aStop = gapStop < 1e9 ? idm(v, 0, Math.max(0.01, gapStop - 0.4), 0.6, vdes) : 99;
    c.a = clamp(Math.min(aFree, aCar, aStop), -B_MAX, A_MAX);
    // why it is held: 1 a red light (or the queue of one), 2 a junction, 3 a car, 4 a game car, 6 the end of the road
    c.wait = aStop <= aCar && gapStop < 10 ? why : aCar < aFree && gap < 12 ? (obst >= 0 ? (cars[obst].wait === 1 ? 1 : 3) : 4) : 0;
    c.held = c.wait !== 0;
    c.lightStop = lightStop;
    // at the end of a road with no way on: it goes when nobody sees it
    if (why === 6 && gapStop < 2 && v < 0.3) c.end = true;
    // the car it waits for (gridlock detection, _unlock): the one in its way, the one it gives way to
    c.waitFor = c.wait === 3 || c.wait === 4 || box ? (obst >= 0 ? obst : -1) : c.wait === 2 && !c.go && c.why >= 0 ? Math.floor(c.why / 10) : -1;
    // mutual blocking (two cars nose to nose): remembered for _unlock
    c.blocker = obst >= 0 && gap < 4 && v < 0.5 ? obst : -1;
    // the horn: an external car in the way (blocking a stopped car, or cutting in close)
    if (c.horn > 0) c.horn -= dt;
    if (extHit >= 0) {
      c.hornWait = v < 0.5 && gap < 8 ? c.hornWait + dt : 0;
      if (c.horn <= 0 && (c.hornWait > 1.5 || (gap < 4 && v > 5))) {
        c.horn = 6; c.hornWait = 0;
        if (this.onHorn) this.onHorn(c.x, c.y, c.z, c.i);
      }
    } else c.hornWait = 0;
  }
  // samples from u to len of a piece (the piece starts `dist` ahead of the front bumper), at growing spacing;
  // returns the new sample count. this._next carries the distance of the next sample from piece to piece
  _samples(kind, gid, lane, mid, u, len, dist, ns, look) {
    const g = this.g, sv = this._sv;
    let next = Math.max(this._next, dist), hint = -1;
    const m = kind === 1 ? g.movement(mid) : null;
    while (ns < MAXS && next <= look) {
      const uu = u + (next - dist);
      if (uu > len) break;
      const p = kind === 0 ? g.lanePoint(gid, lane, uu, TMP2, hint) : g.movePoint(m, uu, TMP2, hint);
      hint = p.k;
      SX[ns] = p.x; SZ[ns] = p.z; SD[ns] = next; SHX[ns] = p.hx; SHZ[ns] = p.hz; sv[ns] = kind === 0 ? p.v : 99;
      ns++;
      next += Math.max(1.4, next * 0.11);
    }
    this._next = next;
    return ns;
  }
  // first path sample inside the box (centre bx, bz, heading hx, hz, half sizes hl, hw), refined; -1 if none.
  // skip: path distance below which the box cannot be reached
  // the first sample of the path (the front bumper's centre further on) where this car would touch box b (centre,
  // heading, half length hl, half width hw): b grown by this car's half width hwA turned to the path's heading there
  // (a corner meeting a corner when the two cross at an angle)
  _hitPath(ns, skip, bx, bz, hx, hz, hl, hw, hwA) {
    let prev = -1;
    for (let k = 0; k < ns; k++) {
      if (SD[k] < skip) { prev = k; continue; }
      const dx = SX[k] - bx, dz = SZ[k] - bz;
      const al = dx * hx + dz * hz, lt = -dx * hz + dz * hx;
      const sn = Math.abs(SHX[k] * hz - SHZ[k] * hx), cs = Math.abs(SHX[k] * hx + SHZ[k] * hz);
      const HL = hl + hwA * sn, HW = hw + hwA * cs;
      if (Math.abs(al) <= HL && Math.abs(lt) <= HW) {
        this._hitK = k;
        if (prev < 0) return k === 0 ? 0 : SD[k];
        // refine between prev (outside) and k (inside) on the chord
        let lo = 0, hi = 1;
        for (let it = 0; it < 4; it++) {
          const mt = (lo + hi) / 2;
          const x = SX[prev] + (SX[k] - SX[prev]) * mt - bx, z = SZ[prev] + (SZ[k] - SZ[prev]) * mt - bz;
          if (Math.abs(x * hx + z * hz) <= HL && Math.abs(-x * hz + z * hx) <= HW) hi = mt; else lo = mt;
        }
        return SD[prev] + (SD[k] - SD[prev]) * hi;
      }
      prev = k;
    }
    return -1;
  }
  // Gridlock: cars waiting for each other in a ring (a full small roundabout, a junction where every way out is
  // blocked). Every half second the chain of «waits for» of each stopped car is followed; if it comes back, the car
  // of the ring held by a junction rule (giving way, a junction it may not enter) that has waited longest goes
  // anyway for a few seconds: its path is still checked, so it only moves into room there is. Two cars nose to nose
  // (each in the other's path): the one that goes first ignores the other a moment.
  _unlock(dt) {
    const cars = this.cars;
    for (const c of cars) {
      if (!c.alive || c.loose) continue;
      if (c.ignoreT > 0 && (c.ignoreT -= dt) <= 0) c.ignore = -1;
      if (c.force > 0) c.force -= dt;
      if (c.blocker < 0) { c.blockT = 0; continue; }
      const d = cars[c.blocker];
      if (d.alive && d.blocker === c.i) {
        c.blockT += dt;
        if (c.blockT > 2.5 && c.i < d.i) { c.ignore = d.i; c.ignoreT = 3; c.blockT = 0; }
      } else c.blockT = 0;
    }
    if ((this._cycleT = (this._cycleT || 0) + dt) < 0.5) return;
    this._cycleT = 0;
    for (const c of cars) {
      if (!c.alive || c.loose || c.v > 0.3 || c.stuck < 4 || c.force > 0) continue;
      let k = c.waitFor, best = null, bestScore = 0, n = 0;
      const mark = ++this._mark || (this._mark = 1);
      c.seen = mark;
      while (k >= 0 && n++ < 40) {
        const d = cars[k];
        if (!d.alive || d.v > 0.3) break;
        if (d.seen === mark) {
          // a ring (from d around): pick who goes
          let e = d, guard = 0;
          do {
            // who goes: one held by a junction rule, the ones already inside a junction first (they clear it)
            const score = (e.occM >= 0 ? 1000 : 0) + e.stuck;
            if ((!e.go || e.wait === 2 || e.boxed) && (!best || score > bestScore)) { best = e; bestScore = score; }
            e = cars[e.waitFor];
          } while (e && e !== d && guard++ < 40);
          break;
        }
        d.seen = mark;
        k = d.waitFor;
      }
      if (best) { best.force = 4; this.stats.unlocked = (this.stats.unlocked || 0) + 1; }
    }
  }

  _advance(c, dt) {
    const g = this.g;
    const v1 = Math.max(0, c.v + c.a * dt);
    const du = (c.v + v1) / 2 * dt;
    c.v = v1;
    c.u += du;
    // stuck: stopped, and not for a red light (or in the queue of one)
    // (nor for one that waits for a light: a queue, a junction kept clear for one stopped at a red just past it)
    const wf = c.waitFor >= 0 ? this.cars[c.waitFor] : null;
    c.lightHeld = c.v < 0.3 && (c.wait === 1 || (wf !== null && wf.alive && wf.lightHeld === true));
    c.stuck = c.v >= 0.3 ? 0 : c.lightHeld ? c.stuck : c.stuck + dt;
    for (let guard = 0; guard < 4; guard++) {
      const len = c.kind === 0 ? g.pieceLen(c.g) : g.movement(c.m).len;
      if (c.u <= len) break;
      if (c.kind === 0) {
        if (!c.planN) this._plan(c, 1);
        const mv = c.planN ? c.plan[0] : -1;
        if (mv < 0) { c.u = len; c.v = 0; c.end = true; break; }
        c.lastM = c.pk === 1 ? c.pm : -1;
        c.pk = 0; c.pg = c.g; c.pl = c.lane; c.plen = len; c.pm = -1;
        c.kind = 1; c.m = mv; c.u -= len;
        for (let k = 1; k < c.planN; k++) c.plan[k - 1] = c.plan[k];
        c.planN--;
        if (mv === c.nextM) { c.arrive = 0; c.commit = false; c.ready = false; c.signStop = false; }
        c.hint = -1;
        const M = g.movement(mv);
        c.ind = M.kind === 2 ? -1 : Math.abs(M.turn) > 0.6 ? (M.turn > 0 ? 1 : -1) : 0;
      } else {
        const M = g.movement(c.m);
        c.pk = 1; c.pm = c.m; c.plen = len;
        c.kind = 0; c.g = M.gOut; c.lane = M.laneOut; c.u -= len; c.m = -1; c.hint = -1;
        c.level = this._levelOf(c.g);
        c.amber = -1;
      }
    }
    // red lights crossed (a test of the model: should stay 0)
    if (c.kind === 0 && du > 0) {
      const stops = g.stopsOf(c.g);
      for (let k = 0; k < stops.length; k++) {
        const s = stops[k];
        if (c.u - du < s.u && c.u >= s.u && signalState(s.phase, this.tSig) === LIGHT.RED && c.amber !== s.sig) this.stats.redRun++;
      }
    }
  }

  // ---------------------------------------------------------------------------------------------- pose
  // front point at u (current piece), rear axle behind it (current or previous piece): the body points from one
  // to the other, as a real car's rear wheels follow the front ones
  _pose(c, dt) {
    const g = this.g;
    const fa = c.u - c.len * 0.22, ra = c.u - c.len * 0.78;
    this._pointAt(c, fa, TMP);
    const x1 = TMP.x, y1 = TMP.y, z1 = TMP.z;
    let hx = TMP.hx, hz = TMP.hz;
    this._pointAt(c, ra, TMP);
    let dx = x1 - TMP.x, dz = z1 - TMP.z;
    const dl = Math.hypot(dx, dz);
    if (dl > 0.3) { hx = dx / dl; hz = dz / dl; }
    // moving aside (an external car passing)
    if (c.sideHold > 0) c.sideHold -= dt; else c.sideT = 0;
    c.side += clamp(Math.max(c.sideT, c.passT) - c.side, -0.9 * dt, 0.9 * dt);
    c.x = (x1 + TMP.x) / 2 - hz * c.side; c.z = (z1 + TMP.z) / 2 + hx * c.side;
    c.y = (y1 + TMP.y) / 2;
    c.hx = hx; c.hz = hz;
    c.pitch = dl > 0.3 ? Math.atan2(y1 - TMP.y, dl) : 0;
    // lights: brake (held a moment, no flicker), indicators before and through a turn
    if (c.a < -0.7 || (c.v < 0.25 && c.held)) c.brakeHold = 0.35;
    else c.brakeHold -= dt;
    c.brake = c.brakeHold > 0 || c.v < 0.05 ? 1 : 0;
    if (c.kind === 0) {
      const mv = c.planN ? c.plan[0] : -1;
      if (mv >= 0 && c.dLine < 45) { const M = g.movement(mv); c.ind = M.kind === 2 ? -1 : Math.abs(M.turn) > 0.6 ? (M.turn > 0 ? 1 : -1) : 0; }
      else if (c.u > c.len * 1.5) c.ind = 0;
    }
  }
  // a point on the car's path at distance u along its current piece (negative: back on the previous one)
  _pointAt(c, u, out) {
    const g = this.g;
    if (u >= 0 || c.pk < 0) {
      if (c.kind === 0) g.lanePoint(c.g, c.lane, u, out);
      else g.movePoint(g.movement(c.m), Math.max(0, u), out);
      if (c.kind === 1 && u < 0) this._extend(out, u);
      return out;
    }
    const up = c.plen + u;
    if (c.pk === 0) g.lanePoint(c.pg, c.pl, up, out);
    else g.movePoint(g.movement(c.pm), Math.max(0, up), out);
    if (up < 0) this._extend(out, up);
    return out;
  }
  _extend(out, u) { out.x += out.hx * u; out.z += out.hz * u; }

  // ---------------------------------------------------------------------------------------------- drawing
  _buildMeshes(models, material) {
    this.group = new THREE.Group(); this.group.name = 'traffic';
    const bodyMat = material || makeCarMaterial();
    this.lightMat = makeLightMaterial();
    this.uLights = this.lightMat.userData.uLights;
    this.meshes = [];
    const shadows = Q.tier !== 'low';
    for (let t = 0; t < TYPES.length; t++) {
      const row = [];
      for (let lod = 0; lod < 3; lod++) {
        const md = models.types[t] && models.types[t].lods[lod];
        const cap = this.max;
        const im = new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16).setUsage(THREE.DynamicDrawUsage);
        const ic = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
        const il = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
        const e = { im, ic, il, n: 0, body: null, lights: null };
        if (md) {
          const body = new THREE.InstancedMesh(md.body, bodyMat, cap);
          body.instanceMatrix = im; body.instanceColor = ic; body.count = 0; body.frustumCulled = false;
          body.castShadow = shadows && lod < 2; body.receiveShadow = lod < 2; body.name = `traffic_${TYPES[t]}_${lod}`;
          this.group.add(body); e.body = body;
          if (md.lights) {
            const lg = md.lights.clone();
            lg.setAttribute('aLight', il);
            const lights = new THREE.InstancedMesh(lg, this.lightMat, cap);
            lights.instanceMatrix = im; lights.count = 0; lights.frustumCulled = false; lights.name = `traffic_${TYPES[t]}_lights_${lod}`;
            this.group.add(lights); e.lights = lights;
          }
        }
        row.push(e);
      }
      this.meshes.push(row);
    }
    this.scene.add(this.group);
  }
  _draw(focus, dt) {
    const cam = this.camera ? this.camera.position : focus;
    const ds = Q.ds, L0 = (LOD_D[0] * ds) ** 2, L1 = (LOD_D[1] * ds) ** 2;
    this.uLights.value = this.lights;
    for (const row of this.meshes) for (const e of row) e.n = 0;
    const t = this.time;
    for (const c of this.cars) {
      if (!c.alive) continue;
      const d2 = (c.x - cam.x) ** 2 + (c.z - cam.z) ** 2 + (c.y - (cam.y || 0)) ** 2;
      const e = this.meshes[c.type][d2 < L0 ? 0 : d2 < L1 ? 1 : 2];
      if (!e.body) continue;
      const k = e.n++, M = e.im.array, o = k * 16;
      // R = Ry(-heading) · Rz(pitch); model +X forward, +Z right (a loose car: the axes the game gives)
      if (c.loose) {
        const R = c.R;
        M[o] = R[0]; M[o + 1] = R[1]; M[o + 2] = R[2]; M[o + 3] = 0;
        M[o + 4] = R[3]; M[o + 5] = R[4]; M[o + 6] = R[5]; M[o + 7] = 0;
        M[o + 8] = R[6]; M[o + 9] = R[7]; M[o + 10] = R[8]; M[o + 11] = 0;
      } else {
        const ch = c.hx, sh = c.hz, cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
        M[o] = ch * cp; M[o + 1] = sp; M[o + 2] = sh * cp; M[o + 3] = 0;
        M[o + 4] = -ch * sp; M[o + 5] = cp; M[o + 6] = -sh * sp; M[o + 7] = 0;
        M[o + 8] = -sh; M[o + 9] = 0; M[o + 10] = ch; M[o + 11] = 0;
      }
      M[o + 12] = c.x; M[o + 13] = c.y; M[o + 14] = c.z; M[o + 15] = 1;
      e.ic.array[k * 3] = c.col[0]; e.ic.array[k * 3 + 1] = c.col[1]; e.ic.array[k * 3 + 2] = c.col[2];
      const on = ((t * 1.45 + c.blink) % 1) < 0.5 ? 1 : 0;
      // (ind 2: hazard lights, both sides)
      e.il.array[k * 3] = c.brake; e.il.array[k * 3 + 1] = c.ind < 0 || c.ind === 2 ? on : 0; e.il.array[k * 3 + 2] = c.ind > 0 ? on : 0;
    }
    for (const row of this.meshes) for (const e of row) {
      if (!e.body) continue;
      e.body.count = e.n; e.body.visible = e.n > 0;
      if (e.lights) { e.lights.count = e.n; e.lights.visible = e.n > 0; }
      if (e.n) {
        e.im.clearUpdateRanges(); e.im.addUpdateRange(0, e.n * 16); e.im.needsUpdate = true;
        e.ic.clearUpdateRanges(); e.ic.addUpdateRange(0, e.n * 3); e.ic.needsUpdate = true;
        e.il.clearUpdateRanges(); e.il.addUpdateRange(0, e.n * 3); e.il.needsUpdate = true;
      }
    }
  }

  // why a car is held (tests and debugging)
  explain(c) {
    if (c.loose) return { i: c.i, loose: true, v: +c.v.toFixed(2), x: +c.x.toFixed(1), z: +c.z.toFixed(1) };
    const g = this.g, W = ['free', 'light', 'junction', 'car', 'game car', '', 'end of road'];
    const o = { i: c.i, wait: W[c.wait] || c.wait, v: +c.v.toFixed(2), stuck: +c.stuck.toFixed(1), kind: c.kind, group: c.kind ? -1 : c.g, lane: c.lane, u: +c.u.toFixed(1),
      dLine: +c.dLine.toFixed(1), go: c.go, commit: c.commit, nextM: c.nextM, x: +c.x.toFixed(1), z: +c.z.toFixed(1), blocker: c.blocker, street: g.names[g.edgeName[(c.kind ? g.movement(c.m).gIn : c.g) >> 1]] };
    if (c.nextM >= 0) { const m = g.movement(c.nextM); o.node = m.node; o.rank = m.rank; o.turn = +m.turn.toFixed(2); o.deg = m.deg; }
    if (!c.go && c.narWait) o.yieldsTo = { car: -1, rule: 'narrow street' };
    else if (!c.go && c.why >= 0) o.yieldsTo = { car: Math.floor(c.why / 10), rule: ['', 'inside', 'cannot stop', 'waiting first', 'coming first'][c.why % 10] };
    return o;
  }

  // ---------------------------------------------------------------------------------------------- the game's wrecks
  // car i leaves the traffic rules (a crash knocked it out of its lane): what it held at junctions and in narrow
  // streets is let go, and it waits (hazard lights on) for the game to move it. Returns the car, or null
  loosen(i) {
    const c = this.cars[i];
    if (!c || !c.alive) return null;
    if (c.loose) return c;
    c.loose = true; c.stillT = this.time;
    c.occM = -1; c.occM2 = -1; c.nextM = -1; c.commit = false; c.go = true; c.ready = false; c.narN = 0; c.narWait = false;
    c.wait = 0; c.held = false; c.waitFor = -1; c.blocker = -1; c.force = 0; c.lightHeld = false; c.boxed = false; c.lightStop = 1e9; c.dLine = 1e9;
    c.brake = 0; c.ind = 2; c.a = 0; c.side = 0; c.sideT = 0; c.passT = 0;
    const R = c.R, cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
    R[0] = c.hx * cp; R[1] = sp; R[2] = c.hz * cp; R[3] = -c.hx * sp; R[4] = cp; R[5] = -c.hz * sp; R[6] = -c.hz; R[7] = 0; R[8] = c.hx;
    return c;
  }
  // where a loose car is: centre on the ground (x, y, z), the model's axes (forward, up, right: 9 floats) and speed
  setPose(i, x, y, z, axes, v = 0) {
    const c = this.cars[i];
    if (!c || !c.alive || !c.loose) return;
    c.x = x; c.y = y; c.z = z;
    for (let k = 0; k < 9; k++) c.R[k] = axes[k];
    const l = Math.hypot(axes[0], axes[2]);
    if (l > 1e-3) { c.hx = axes[0] / l; c.hz = axes[2] / l; }
    c.pitch = Math.asin(clamp(axes[1], -1, 1));
    c.v = v;
    if (v > 0.5) c.stillT = this.time;
  }
  remove(i) { const c = this.cars[i]; if (c && c.alive) this._kill(c, 'removed'); }

  dispose() {
    if (this.group) {
      this.scene.remove(this.group);
      this.group.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); if (o.dispose) o.dispose(); } });
      this.lightMat.dispose();
      this.group = null;
    }
    for (const c of this.cars) c.alive = false;
    this.count = 0;
  }
}

function idm(v, vl, gap, s0, vdes) {
  const dv = v - vl;
  const ss = s0 + Math.max(0, v * HEADWAY + v * dv / (2 * Math.sqrt(A_MAX * B_COMF)));
  const s = Math.max(gap, 0.05);
  return A_MAX * (1 - Math.pow(Math.min(v / vdes, 2), 4) - (ss / s) * (ss / s));
}
// do two oriented boxes overlap? centre, heading (unit), half length, half width each (separating axes)
function obbHit(ax, az, ahx, ahz, al, aw, bx, bz, bhx, bhz, bl, bw) {
  const dx = bx - ax, dz = bz - az;
  const c1 = Math.abs(ahx * bhx + ahz * bhz), c2 = Math.abs(ahx * bhz - ahz * bhx);
  if (Math.abs(dx * ahx + dz * ahz) > al + bl * c1 + bw * c2) return false;
  if (Math.abs(-dx * ahz + dz * ahx) > aw + bl * c2 + bw * c1) return false;
  if (Math.abs(dx * bhx + dz * bhz) > bl + al * c1 + aw * c2) return false;
  if (Math.abs(-dx * bhz + dz * bhx) > bw + al * c2 + aw * c1) return false;
  return true;
}
function now() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }

const _col = new THREE.Color();
function pickColour(r, out) {
  let tot = 0;
  for (const [, w] of CAR_COLOURS) tot += w;
  let a = r * tot, hex = CAR_COLOURS[0][0];
  for (const [h, w] of CAR_COLOURS) { if ((a -= w) <= 0) { hex = h; break; } }
  _col.setHex(hex);
  out[0] = _col.r; out[1] = _col.g; out[2] = _col.b;
  return out;
}

// Brake lights and indicators: the head- and taillight parts of the models, lit per car (aLight: brake, left,
// right), the outer third of each cluster flashing amber as the indicator; uLights: position lights (night).
function makeLightMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.12, metalness: 0.2, name: 'traffic_lights' });
  const uLights = { value: 0 };
  m.userData.uLights = uLights;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uLights = uLights;
    sh.vertexShader = 'attribute float aLamp;\nattribute float aOut;\nattribute vec3 aLight;\nuniform float uLights;\nvarying vec3 vEm;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
  {
    float ind = position.z > 0.0 ? aLight.z : aLight.y;
    bool outer = aOut > 0.64;
    vec3 amber = vec3(1.0, 0.42, 0.02) * 2.6 * ind;
    if (aLamp < 0.5) {
      vec3 red = vec3(1.0, 0.035, 0.02);
      vEm = outer && ind > 0.5 ? amber : red * (0.35 * uLights + 2.2 * aLight.x * (outer ? 0.6 : 1.0));
    } else {
      vEm = outer ? amber + vec3(0.9, 0.5, 0.2) * 0.2 * uLights : vec3(1.0, 0.96, 0.88) * 2.4 * uLights;
    }
  }`);
    sh.fragmentShader = 'varying vec3 vEm;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = vEm;');
  };
  m.customProgramCacheKey = () => 'traffic_lights1';
  return m;
}

// The traffic's models: the parked cars' (assets/models/cars.glb), each type / LOD as one geometry with per-vertex
// colour and PBR values (as world/cars.js), the head / tail lights apart (LOD 0 and 1) so they can light up.
export async function loadTrafficModels(url = 'assets/models/cars.glb') {
  const gltf = await new GLTFLoader().loadAsync(url);
  gltf.scene.updateMatrixWorld(true);
  const col = new THREE.Color();
  const types = [];
  for (let t = 0; t < TYPES.length; t++) {
    const lods = [];
    for (let lod = 0; lod < 3; lod++) {
      const node = gltf.scene.getObjectByName(`car_${TYPES[t]}_lod${lod}`);
      if (!node) { lods.push(null); continue; }
      const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
      const body = [], lamps = [];
      node.traverse((o) => {
        if (!o.isMesh) return;
        let geo = o.geometry.clone();
        for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'normal') geo.deleteAttribute(k);
        if (!geo.index) geo.setIndex([...Array(geo.attributes.position.count).keys()]);
        geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
        const slot = o.material && o.material.name;
        const pbr = CAR_PBR[slot] || CAR_PBR.trim;
        const n = geo.attributes.position.count;
        const c = new Float32Array(n * 3), a = new Float32Array(n * 4);
        col.setHex(pbr[0]);
        for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; a[i * 4] = pbr[1]; a[i * 4 + 1] = pbr[2]; a[i * 4 + 2] = pbr[3]; a[i * 4 + 3] = pbr[4]; }
        geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
        if ((slot === 'taillight' || slot === 'headlight') && lod < 2) {
          const pos = geo.attributes.position, lamp = new Float32Array(n), out = new Float32Array(n);
          let zmax = 0;
          for (let i = 0; i < n; i++) zmax = Math.max(zmax, Math.abs(pos.getZ(i)));
          let zmin = zmax;
          for (let i = 0; i < n; i++) zmin = Math.min(zmin, Math.abs(pos.getZ(i)));
          for (let i = 0; i < n; i++) { lamp[i] = slot === 'headlight' ? 1 : 0; out[i] = (Math.abs(pos.getZ(i)) - zmin) / Math.max(1e-3, zmax - zmin); }
          geo.setAttribute('aLamp', new THREE.BufferAttribute(lamp, 1));
          geo.setAttribute('aOut', new THREE.BufferAttribute(out, 1));
          lamps.push(geo);
        } else {
          geo.setAttribute('aPbr', new THREE.BufferAttribute(a, 4));
          body.push(geo);
        }
      });
      lods.push({ body: mergeGeometries(body, false), lights: lamps.length ? mergeGeometries(lamps, false) : null });
    }
    types.push({ name: TYPES[t], dims: TYPE_DIMS[t], lods });
  }
  return { types };
}
