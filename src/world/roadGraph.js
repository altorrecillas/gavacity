// The drivable street network of the map: for the traffic (world/traffic.js) and for the games built on this map
// (free driving, point-to-point events, spawn points). Taken from the vector pack before the engine consumes it
// (like collision.js and townMap.js): Streets.init() drops vpack.arrays.
//
//   const graph = buildRoadGraph(vpack, ppack, { heightAt, decks, parked: cpack, statics });   // before Streets.init()
//                                                   (parked: the cars pack, the lanes keep clear of the parked cars;
//                                                   statics: the collision world (world/collision.js), they keep
//                                                   clear of the walls, hedges, rails, fronts, trees and poles too)
//   graph.nearestLane(x, z, hx, hz, maxDist, out)   the lane under / nearest to a point (a heading (hx, hz) picks the
//                                                   lane that runs that way): { group, lane, s, x, z, hx, hz, dist, … }
//   graph.route(ax, az, bx, bz, opts)               a way between two points along the streets, obeying one-way
//                                                   streets: { groups, nodes, length, time, points (x, z pairs), names }
//   graph.spawnPoints(n, opts)                      n points on the lanes, spread over the network (or around a point)
//   graph.lanePoint(group, lane, u, out)            a point on a lane: x, y, z and the heading (hx, hz)
//   graph.signals                                   the vehicle traffic lights and the stop line each one rules
//   signalState(phase, t)                           what a light shows at time t: 0 green, 1 amber, 2 red
//   graph.movements(node)                           the turns possible at a junction (lazily built; see below)
//   graph.parkedInLanes                             parked cars (indices in the cars pack) still standing in a lane
//                                                   of the traffic: cars caught driving or queuing by the survey
//
// Model
//   node   a junction or a dead end: the end points of the OSM ways, the junctions of the vector pack (OSM nodes
//          shared by several ways of the motor classes) and the points where two ways cross at the same level
//          without one, merged within a tolerance (the LiDAR-measured streets were moved to the middle of their
//          carriageway, so they no longer pass exactly through the OSM node). Nodes closer than NEAR_JUNCTION are
//          one junction for the traffic: their movements that cross conflict with each other too
//   edge   a piece of street between two nodes: polyline with rounded corners, resampled; class, width, lanes,
//          one-way, roundabout (flagged in the map, or a ring of short one-way ways closing on itself turning
//          left, but not the gap in the median of a dual carriageway), bridge / tunnel, layer, name, speed limit. Tunnels are not drawn by the map: the traffic keeps
//          out of them (graph.groupCars)
//   group  an edge in one direction of travel (id = edge * 2 + dir; dir 0 runs from node a to node b): its lanes,
//          numbered from the left (the middle of the street) to the right (the kerb); right-hand traffic
//   lane piece  the drivable part of a lane: the group without the junction areas at both ends (the trims). Its
//          coordinate u runs from 0 at the start stop line to `pieceLen` at the end one
//   movement  a way through a node from the end of one lane piece to the start of another: a smooth curve (cubic
//          Bézier, close to a circular arc), with its priority and the other movements it crosses or merges with;
//          `hold`: how far behind the end of its piece a car waiting to take it stands, clear of the others' turns
//
// Map plane: x east, z south, y up. A heading (hx, hz) is a unit vector; the right of travel (hx, hz) is (-hz, hx).

// ---- road classes (tools/mapbuild/vectors.py RC): 1 motorway … 6 residential, 7 service, 8 living street,
// 9 pedestrian; 10+ are footways, tracks, cycleways, paths (not drivable)
export const DRIVABLE_MAX_CLASS = 9;
// speed limits by class, km/h: [in town, out of town]
const SPEED_KMH = [[0, 0], [80, 100], [60, 80], [50, 70], [50, 70], [50, 60], [30, 40], [20, 20], [20, 20], [10, 10]];
const ROUNDABOUT_KMH = 30;
const FLAG = { URBAN: 1, BRIDGE: 2, TUNNEL: 4, ONEWAY: 8, ROUNDABOUT: 16, UNPAVED: 32, SETTS: 64 };
export const ROAD_FLAG = FLAG;

// ---- traffic lights (src/world/props.js makeLensMaterial): one 60 s cycle per head, offset by its phase
// (props pack param, tools/mapbuild/signals.py): green 0–26 s, amber 26–29 s, red 29–60 s of (t + phase) mod 60.
export const SIGNAL_CYCLE = 60, SIGNAL_GREEN = 26, SIGNAL_AMBER = 29;
export const LIGHT = { GREEN: 0, AMBER: 1, RED: 2 };
export function signalState(phase, t) {
  const c = (((t + phase) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  return c < SIGNAL_GREEN ? LIGHT.GREEN : c < SIGNAL_AMBER ? LIGHT.AMBER : LIGHT.RED;
}
// seconds until the light next turns `state` (0 if it shows it now)
export function signalWait(phase, t, state = LIGHT.GREEN) {
  const c = (((t + phase) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  const a = state === LIGHT.GREEN ? 0 : state === LIGHT.AMBER ? SIGNAL_GREEN : SIGNAL_AMBER;
  const b = state === LIGHT.GREEN ? SIGNAL_GREEN : state === LIGHT.AMBER ? SIGNAL_AMBER : SIGNAL_CYCLE;
  return c >= a && c < b ? 0 : (a - c + SIGNAL_CYCLE) % SIGNAL_CYCLE;
}

const TOL = 3.0;          // m: a junction / way end this close to a way joins it
const MERGE = 1.5;        // m: junction candidates this close are one node
const SPACING = 3.0;      // m between resampled edge points
const FILLET_R = 30;      // m: largest radius used to round a polyline corner
const A_LAT = 2.2;        // m/s²: lateral acceleration for the curve speed limits
const CELL = 32;          // m: spatial index cell
const TURN_STRAIGHT = 0.55;   // rad (~30°): below this a movement goes straight on
const NEAR_JUNCTION = 14;     // m: nodes closer than this are one junction for the traffic (cross-node conflicts)
const HAIRPIN = 2.3;          // rad (~130°): sharper turns back are not taken (but at dead ends)

// ------------------------------------------------------------------------------------------------ build
export function buildRoadGraph(vpack, ppack = null, opts = {}) {
  const t0 = now();
  const V = vpack.arrays, RS = (vpack.meta.strides && vpack.meta.strides.roads) || 10;
  const P = V.pts, R = V.roads, nR = R.length / RS;
  const names = vpack.meta.names || [];

  // ---- drivable ways, cleaned (no repeated points)
  const ways = [];
  for (let r = 0; r < nR; r++) {
    const cls = R[r * RS + 2];
    if (cls < 1 || cls > DRIVABLE_MAX_CLASS) continue;
    const s = R[r * RS], n = R[r * RS + 1];
    const xs = [], zs = [];
    for (let k = s; k < s + n; k++) {
      const x = P[k * 2], z = P[k * 2 + 1];
      if (xs.length && Math.abs(x - xs[xs.length - 1]) + Math.abs(z - zs[zs.length - 1]) < 0.02) continue;
      xs.push(x); zs.push(z);
    }
    if (xs.length < 2) continue;
    const acc = [0];
    for (let k = 1; k < xs.length; k++) acc.push(acc[k - 1] + Math.hypot(xs[k] - xs[k - 1], zs[k] - zs[k - 1]));
    if (acc[acc.length - 1] < 0.5) continue;
    const flags = R[r * RS + 6], layer = R[r * RS + 8];
    ways.push({ r, cls, xs, zs, acc, len: acc[acc.length - 1], w: R[r * RS + 3] / 100, park: R[r * RS + 4] / 100, flags,
      lanes: R[r * RS + 7], layer, name: R[r * RS + 9], elevated: !!(flags & (FLAG.BRIDGE | FLAG.TUNNEL)) || layer !== 0, att: [] });
  }
  // ---- spatial index of the way segments
  const segIdx = new SegIndex(CELL);
  ways.forEach((w, wi) => { for (let k = 0; k < w.xs.length - 1; k++) segIdx.add(w.xs[k], w.zs[k], w.xs[k + 1], w.zs[k + 1], wi, k); });
  segIdx.finish();

  // ---- junction candidates: the junction points of the pack and the ends of every way
  const cx = [], cz = [], cElev = [];
  const J = V.junctions || [];
  for (let i = 0; i < J.length; i += 2) { cx.push(J[i]); cz.push(J[i + 1]); cElev.push(0); }
  const endCand = new Int32Array(ways.length * 2);
  ways.forEach((w, wi) => {
    for (const e of [0, 1]) {
      const k = e ? w.xs.length - 1 : 0;
      endCand[wi * 2 + e] = cx.length; cx.push(w.xs[k]); cz.push(w.zs[k]); cElev.push(w.elevated ? 1 : 0);
    }
  });
  // ways crossing at the same level with no junction point there (the pack lists only junctions of the motor
  // classes 1–7: a living street crossing a residential one has none): a candidate where they cross
  {
    const seen = new Map(), key = (x, z) => Math.round(x / MERGE) * 100003 + Math.round(z / MERGE);
    for (let c = 0; c < cx.length; c++) seen.set(key(cx[c], cz[c]), 1);
    ways.forEach((w, wi) => {
      if (w.elevated) return;
      for (let k = 0; k < w.xs.length - 1; k++) {
        const ax = w.xs[k], az = w.zs[k], bx = w.xs[k + 1], bz = w.zs[k + 1];
        segIdx.query((ax + bx) / 2, (az + bz) / 2, Math.hypot(bx - ax, bz - az) / 2 + 0.1, (wj, q) => {
          if (wj <= wi || ways[wj].elevated) return;
          const o = ways[wj];
          const hit = segX(ax, az, bx, bz, o.xs[q], o.zs[q], o.xs[q + 1], o.zs[q + 1]);
          if (!hit) return;
          const kk = key(hit.x, hit.z);
          if (seen.has(kk)) return;
          seen.set(kk, 1);
          cx.push(hit.x); cz.push(hit.z); cElev.push(0);
        });
      }
    });
  }
  const nC = cx.length, uf = new UnionFind(nC);
  {   // candidates closer than MERGE are one node
    const g = new Map(), key = (i, j) => i * 100003 + j;
    for (let c = 0; c < nC; c++) {
      const i = Math.floor(cx[c] / MERGE), j = Math.floor(cz[c] / MERGE);
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const l = g.get(key(i + di, j + dj));
        if (l) for (const o of l) if (Math.hypot(cx[o] - cx[c], cz[o] - cz[c]) < MERGE) uf.union(o, c);
      }
      const k0 = key(i, j); let l = g.get(k0); if (!l) g.set(k0, l = []); l.push(c);
    }
  }
  // ---- attachments: where each candidate meets each way within TOL. A way on a bridge / in a tunnel / on another
  // layer only meets others at its ends (it passes over / under the rest)
  const near = [];
  for (let c = 0; c < nC; c++) {
    near.length = 0;
    segIdx.query(cx[c], cz[c], TOL, (wi, k) => {
      const w = ways[wi];
      const d = projSeg(cx[c], cz[c], w.xs[k], w.zs[k], w.xs[k + 1], w.zs[k + 1]);
      if (d.dist > TOL) return;
      const s = w.acc[k] + d.t * (w.acc[k + 1] - w.acc[k]);
      const prev = near.find((q) => q.wi === wi);
      if (prev) { if (d.dist < prev.dist) { prev.dist = d.dist; prev.s = s; prev.k = k; } return; }
      near.push({ wi, s, dist: d.dist, k });
    });
    // a parallel way much farther than the nearest one (the other carriageway of a dual road) does not get it
    for (const q of near) {
      const w = ways[q.wi];
      const ux = w.xs[q.k + 1] - w.xs[q.k], uz = w.zs[q.k + 1] - w.zs[q.k], ul = Math.hypot(ux, uz) || 1;
      q.ux = ux / ul; q.uz = uz / ul;
    }
    for (const q of near) {
      const w = ways[q.wi];
      if (near.some((o) => o !== q && o.dist + 1.5 < q.dist && Math.abs(o.ux * q.ux + o.uz * q.uz) > 0.9)) continue;
      let s = q.s;
      const atEnd = s < 1.0 ? 0 : s > w.len - 1.0 ? w.len : -1;
      if (w.elevated && atEnd < 0) { if (s < TOL) s = 0; else if (s > w.len - TOL) s = w.len; else continue; }
      else if (atEnd >= 0) s = atEnd;
      w.att.push({ s, c, dist: q.dist });
    }
  }
  ways.forEach((w, wi) => { w.att.push({ s: 0, c: endCand[wi * 2], dist: 0 }, { s: w.len, c: endCand[wi * 2 + 1], dist: 0 }); });
  // two nodes on one way closer than 1 m along it are one node
  for (const w of ways) {
    w.att.sort((a, b) => a.s - b.s);
    for (let i = 1; i < w.att.length; i++) if (w.att[i].s - w.att[i - 1].s < 1.0) uf.union(w.att[i].c, w.att[i - 1].c);
  }
  // ---- nodes
  const nodeOfRoot = new Map(), nodeX = [], nodeZ = [], nodeW = [];
  const nodeOf = (c) => {
    const r = uf.find(c);
    let n = nodeOfRoot.get(r);
    if (n === undefined) { n = nodeX.length; nodeOfRoot.set(r, n); nodeX.push(0); nodeZ.push(0); nodeW.push(0); }
    return n;
  };
  for (let c = 0; c < nC; c++) {   // position: mean of the candidates, the pack's junction points (OSM nodes) count more
    const n = nodeOf(c), wgt = c < J.length / 2 ? 4 : 1;
    nodeX[n] += cx[c] * wgt; nodeZ[n] += cz[c] * wgt; nodeW[n] += wgt;
  }
  for (let n = 0; n < nodeX.length; n++) { nodeX[n] /= nodeW[n]; nodeZ[n] /= nodeW[n]; }

  // ---- edges: each way cut at its attachments
  const E = [];       // { way, a, b, s0, s1 }
  for (const w of ways) {
    const list = [];
    for (const at of w.att) {
      const n = nodeOf(at.c);
      const last = list[list.length - 1];
      if (last && last.n === n && at.s - last.s < 5) continue;    // the same node again (merged): keep the first
      if (last && at.s - last.s < 0.3) { if (at.s >= w.len - 1e-3) { last.s = at.s; last.n = n; } continue; }
      list.push({ s: at.s, n });
    }
    for (let i = 0; i < list.length - 1; i++) {
      if (list[i].n === list[i + 1].n && list[i + 1].s - list[i].s < 8) continue;    // a tiny loop
      E.push({ w, a: list[i].n, b: list[i + 1].n, s0: list[i].s, s1: list[i + 1].s });
    }
  }
  const g = new RoadGraph();
  g.names = names;
  g.heightAt = opts.heightAt || null;
  g.decks = opts.decks || null;
  g.nNodes = nodeX.length;
  g.nodeX = Float32Array.from(nodeX); g.nodeZ = Float32Array.from(nodeZ);
  const nE = E.length;
  g.nEdges = nE;
  g.edgeA = new Int32Array(nE); g.edgeB = new Int32Array(nE);
  g.edgeCls = new Uint8Array(nE); g.edgeFlags = new Uint8Array(nE); g.edgeLayer = new Int8Array(nE);
  g.edgeName = new Int32Array(nE); g.edgeWay = new Int32Array(nE); g.edgeLen = new Float32Array(nE);
  g.edgeW = new Float32Array(nE); g.edgeLaneW = new Float32Array(nE); g.edgeSpeed = new Float32Array(nE);
  g.edgePt0 = new Int32Array(nE + 1);
  g.groupLanes = new Uint8Array(nE * 2);
  // ---- edge geometry: the way between s0 and s1, corners rounded, resampled
  const PX = [], PZ = [], PS = [], PV = [];
  for (let e = 0; e < nE; e++) {
    const { w, a, b, s0, s1 } = E[e];
    const raw = slice(w, s0, s1);
    const pts = resample(fillet(raw), SPACING);
    g.edgePt0[e] = PX.length;
    let acc = 0;
    for (let k = 0; k < pts.length; k += 2) {
      if (k) acc += Math.hypot(pts[k] - pts[k - 2], pts[k + 1] - pts[k - 1]);
      PX.push(pts[k]); PZ.push(pts[k + 1]); PS.push(acc);
    }
    // curve speed limit at every point, from the heading change around it
    const n = pts.length / 2;
    for (let k = 0; k < n; k++) {
      let vmax = 99;
      if (k > 0 && k < n - 1) {
        const ax = pts[k * 2] - pts[k * 2 - 2], az = pts[k * 2 + 1] - pts[k * 2 - 1];
        const bx = pts[k * 2 + 2] - pts[k * 2], bz = pts[k * 2 + 3] - pts[k * 2 + 1];
        const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
        const ang = Math.acos(clamp((ax * bx + az * bz) / (la * lb || 1), -1, 1));
        const kappa = ang / Math.max(0.5, (la + lb) / 2);
        if (kappa > 1e-4) vmax = Math.sqrt(A_LAT / kappa);
      }
      PV.push(Math.max(3, vmax));
    }
    g.edgeA[e] = a; g.edgeB[e] = b;
    g.edgeCls[e] = w.cls; g.edgeFlags[e] = w.flags; g.edgeLayer[e] = clamp(w.layer, -9, 9);
    g.edgeName[e] = w.name; g.edgeWay[e] = w.r; g.edgeLen[e] = acc;
    g.edgeW[e] = w.w;
    // ---- lanes: from the OSM lane count, or guessed from the carriageway width
    const oneway = !!(w.flags & FLAG.ONEWAY), rb = !!(w.flags & FLAG.ROUNDABOUT);
    const dw = Math.max(2.6, w.w - w.park);
    let nf, nb, lw;
    if (oneway) {
      nf = w.lanes > 0 ? Math.min(5, w.lanes) : rb ? (dw >= 8 ? 2 : 1) : w.cls >= 6 ? (dw >= 6.8 ? 2 : 1) : clamp(Math.round(dw / 3.5), 1, 4);
      nb = 0;
      lw = clamp(dw / nf, 2.6, 3.7);
    } else {
      if (w.lanes >= 2) { nf = Math.min(4, Math.round(w.lanes / 2)); nb = Math.min(4, Math.max(1, w.lanes - nf)); }
      else if (w.lanes === 1 || w.cls >= 6) { nf = nb = 1; }
      else { nf = nb = clamp(Math.floor(dw / 2 / 3.1), 1, 3); }
      lw = clamp(dw / (nf + nb), 2.35, 3.6);
    }
    g.groupLanes[e * 2] = nf; g.groupLanes[e * 2 + 1] = nb;
    g.edgeLaneW[e] = lw;
    const kmh = rb ? ROUNDABOUT_KMH : SPEED_KMH[w.cls][w.flags & FLAG.URBAN ? 0 : 1];
    g.edgeSpeed[e] = kmh / 3.6;
  }
  g.edgePt0[nE] = PX.length;
  g.stats = {};
  g.ptX = Float32Array.from(PX); g.ptZ = Float32Array.from(PZ); g.ptS = Float32Array.from(PS); g.ptV = Float32Array.from(PV);
  g.ptY = new Float32Array(PX.length).fill(NaN);     // heights, sampled on first use (edgeHeights)
  g.edgeHasY = new Uint8Array(nE);

  // ---- legs: the edges at each node (CSR), with the direction each leaves the node in
  const deg = new Int32Array(g.nNodes + 1);
  for (let e = 0; e < nE; e++) { deg[g.edgeA[e] + 1]++; deg[g.edgeB[e] + 1]++; }
  for (let n = 0; n < g.nNodes; n++) deg[n + 1] += deg[n];
  g.nodeLeg0 = deg;
  g.legEdge = new Int32Array(deg[g.nNodes]); g.legEnd = new Uint8Array(deg[g.nNodes]);   // end 0: the edge starts here
  g.legHx = new Float32Array(deg[g.nNodes]); g.legHz = new Float32Array(deg[g.nNodes]);
  {
    const fill = deg.slice(0, g.nNodes);
    for (let e = 0; e < nE; e++) for (const end of [0, 1]) {
      const n = end ? g.edgeB[e] : g.edgeA[e], i = fill[n]++;
      g.legEdge[i] = e; g.legEnd[i] = end;
      // direction away from the node, measured a few metres in (not at the first point: corners)
      const L = g.edgeLen[e], d = Math.min(L, 6);
      const p = g._edgeAt(e, end ? L - d : d, {}), q = g._edgeAt(e, end ? L : 0, {});
      let hx = p.x - q.x, hz = p.z - q.z; const hl = Math.hypot(hx, hz) || 1;
      g.legHx[i] = hx / hl; g.legHz[i] = hz / hl;
    }
  }
  // ---- trims: how far from the node the lanes start / end (the junction area)
  g.trim = new Float32Array(nE * 2);     // [edge*2 + end]
  for (let n = 0; n < g.nNodes; n++) {
    const l0 = g.nodeLeg0[n], l1 = g.nodeLeg0[n + 1], dn = l1 - l0;
    for (let i = l0; i < l1; i++) {
      const e = g.legEdge[i], end = g.legEnd[i], L = g.edgeLen[e];
      let t;
      if (dn <= 1) t = 0.5;
      else if (dn === 2) {
        const j = i === l0 ? l0 + 1 : l0;
        const dev = Math.PI - Math.acos(clamp(g.legHx[i] * g.legHx[j] + g.legHz[i] * g.legHz[j], -1, 1));
        t = 1.0 + 7 * Math.sin(Math.min(dev, 2.6) / 2);
      } else {
        t = 0;
        for (let j = l0; j < l1; j++) {
          if (j === i) continue;
          const e2 = g.legEdge[j];
          const sin = Math.abs(g.legHx[i] * g.legHz[j] - g.legHz[i] * g.legHx[j]);
          const cos = g.legHx[i] * g.legHx[j] + g.legHz[i] * g.legHz[j];
          if (cos < -0.95) continue;                      // the street going on straight across
          const hw = g.edgeW[e2] / 2;
          t = Math.max(t, Math.min(hw / Math.max(sin, 0.35), hw * 2.5));
        }
        t += 1.0;
      }
      // a sharp bend of the way just before the node (drawn with a corner there): the junction curve takes it
      if (dn >= 2) t = Math.max(t, kinkNearEnd(g, e, end, 8) + 1.0);
      g.trim[e * 2 + end] = Math.min(t, L * 0.42);
    }
  }
  // ---- rings of short one-way ways that close on themselves turning left (a roundabout the map does not flag as
  // one: junction=circular, or drawn as plain one-way ways): they are roundabouts for the traffic
  g.stats.rings = detectRings(g);
  // ---- traffic: which groups the traffic uses (not pedestrian streets, dirt roads or tunnels; the tunnels are not
  // drawn), and the rank of each group at its end node (priority: lower goes first)
  g.groupCars = new Uint8Array(nE * 2);
  g.groupYield = new Uint8Array(nE * 2);    // 1 give way sign, 2 stop sign at the end of the group
  for (let e = 0; e < nE; e++) for (const d of [0, 1]) {
    const f = g.edgeFlags[e];
    // (nor rings closing on one node: the aisles of a car park, a turning loop, leading nowhere)
    g.groupCars[e * 2 + d] = g.groupLanes[e * 2 + d] > 0 && g.edgeCls[e] <= 8 && !(f & FLAG.UNPAVED) && !(f & FLAG.TUNNEL) && g.edgeA[e] !== g.edgeB[e] ? 1 : 0;
  }
  g.index = new SegIndex(CELL);
  for (let e = 0; e < nE; e++) for (let k = g.edgePt0[e]; k < g.edgePt0[e + 1] - 1; k++) g.index.add(g.ptX[k], g.ptZ[k], g.ptX[k + 1], g.ptZ[k + 1], e, k);
  g.index.finish();
  // ---- parked cars (opts.parked: the cars pack): the lanes keep clear of them. The carriageway width includes the
  // parking strip of the street (tools/mapbuild/vectors.py), but the rows of cars stand where they were measured,
  // often on one side only: the lanes of each edge move sideways into the free part (narrower, if they must)
  g.edgeShift = new Float32Array(nE);       // m, to the right of a→b
  g.edgeNarrow = new Uint8Array(nE);        // 1: one lane for both ways (in turn)
  g.parkedInLanes = new Int32Array(0);       // parked cars standing in a lane of the traffic (see parkedLanes)
  g.stats.parkedEdges = opts.parked || opts.statics ? parkedLanes(g, opts.parked || null, opts.statics || null) : 0;
  // ---- traffic lights and give way / stop signs from the props pack
  g.signals = [];
  g.groupStops = new Map();    // group -> [{ u, phase, sig }] sorted by u
  if (ppack && ppack.arrays && ppack.arrays.props) g._signals(ppack);
  // groups the traffic cannot leave (a one-way street into a pedestrian zone or out of the map): found when first
  // asked (groupSink), so the route choice can avoid them
  g._sink = new Int8Array(nE * 2).fill(-1);
  Object.assign(g.stats, { ways: ways.length, nodes: g.nNodes, edges: nE, km: 0, ms: 0 });
  let km = 0; for (let e = 0; e < nE; e++) km += g.edgeLen[e];
  g.stats.km = +(km / 1000).toFixed(1);
  g.stats.signals = g.signals.length;
  g.stats.ms = Math.round(now() - t0);
  return g;
}

// ------------------------------------------------------------------------------------------------ graph
export class RoadGraph {
  constructor() {
    this._mov = [];             // movements, global ids
    this._nodeMov = new Map();  // node -> { first, count, conflict: Uint8Array(count²) }
    this._tmp = { x: 0, z: 0, hx: 1, hz: 0, k: 0, v: 99 };
  }

  // ---- basic geometry -----------------------------------------------------------------------------------------
  groupOf(edge, dir) { return edge * 2 + dir; }
  groupEdge(g) { return g >> 1; }
  groupDir(g) { return g & 1; }
  groupStart(g) { return g & 1 ? this.edgeB[g >> 1] : this.edgeA[g >> 1]; }     // node the group leaves
  groupEnd(g) { return g & 1 ? this.edgeA[g >> 1] : this.edgeB[g >> 1]; }       // node it arrives at
  lanes(g) { return this.groupLanes[g]; }
  // drivable length of a lane piece and the trims (in the group's own direction)
  trimStart(g) { return this.trim[(g >> 1) * 2 + (g & 1 ? 1 : 0)]; }
  trimEnd(g) { return this.trim[(g >> 1) * 2 + (g & 1 ? 0 : 1)]; }
  pieceLen(g) { return Math.max(0.1, this.edgeLen[g >> 1] - this.trimStart(g) - this.trimEnd(g)); }
  // lateral offset of a lane's centre from the edge line, to the right of travel
  laneOffset(g, lane) {
    const e = g >> 1, lw = this.edgeLaneW[e], n = this.groupLanes[g], sh = g & 1 ? -this.edgeShift[e] : this.edgeShift[e];
    if (this.edgeNarrow[e]) return sh;                                     // one lane for both ways
    if (this.groupLanes[g ^ 1] === 0) return sh + (lane - (n - 1) / 2) * lw;    // one-way: centred
    return sh + (lane + 0.5) * lw;
  }

  // a point on edge e at arc length s (edge direction): x, z, tangent (hx, hz), curve speed limit v; k = segment
  _edgeAt(e, s, out, hint = -1) {
    const k0 = this.edgePt0[e], k1 = this.edgePt0[e + 1] - 1;
    const S = this.ptS, X = this.ptX, Z = this.ptZ;
    if (s <= 0) s = 0;
    let k = hint >= k0 && hint < k1 ? hint : k0;
    while (k < k1 - 1 && S[k + 1] < s) k++;
    while (k > k0 && S[k] > s) k--;
    const ls = S[k + 1] - S[k] || 1e-6;
    const t = clamp((s - S[k]) / ls, 0, 1);
    const dx = X[k + 1] - X[k], dz = Z[k + 1] - Z[k];
    out.x = X[k] + dx * t; out.z = Z[k] + dz * t;
    const dl = Math.hypot(dx, dz) || 1;
    out.hx = dx / dl; out.hz = dz / dl;
    out.v = Math.min(this.ptV[k], this.ptV[k + 1]);
    out.k = k; out.t = t;
    return out;
  }
  // heights along an edge, sampled on first use (terrain, or the bridge deck when decks were given)
  edgeHeights(e) {
    if (this.edgeHasY[e] || !this.heightAt) return this.edgeHasY[e] ? this.ptY : null;
    const k0 = this.edgePt0[e], k1 = this.edgePt0[e + 1];
    const bridge = (this.edgeFlags[e] & FLAG.BRIDGE) || this.edgeLayer[e] > 0;
    for (let k = k0; k < k1; k++) {
      let y = this.heightAt(this.ptX[k], this.ptZ[k]);
      if (bridge && this.decks) { const d = this.decks.heightAt(this.ptX[k], this.ptZ[k]); if (d > y) y = d; }
      this.ptY[k] = y;
    }
    this.edgeHasY[e] = 1;
    return this.ptY;
  }
  _edgeY(e, k, t) {
    const Y = this.edgeHeights(e);
    if (!Y) return 0;
    return Y[k] + (Y[k + 1] - Y[k]) * t;
  }
  // a point on a lane: u from the start of the lane piece (may run into the trims: negative / past pieceLen).
  // out: x, y, z, hx, hz (travel heading), v (curve limit), k (segment hint, pass it back as hint)
  lanePoint(g, lane, u, out = {}, hint = -1) {
    const e = g >> 1, L = this.edgeLen[e];
    const st = this.trimStart(g) + u;
    const s = g & 1 ? L - st : st;
    this._edgeAt(e, s, out, hint);
    if (g & 1) { out.hx = -out.hx; out.hz = -out.hz; }
    const off = this.laneOffset(g, lane);
    out.x += -out.hz * off; out.z += out.hx * off;
    out.y = this.heightAt ? this._edgeY(e, out.k, out.t) : 0;
    return out;
  }

  // ---- queries ------------------------------------------------------------------------------------------------
  // the lane nearest to (x, z); with a heading (hx, hz) only lanes running within ~70° of it. cars: only lanes the
  // traffic uses. Returns out (or null): group, lane, u (along the lane piece), s (along the edge), x, z (on the
  // lane), hx, hz, dist, edge, name
  nearestLane(x, z, hx = 0, hz = 0, maxDist = 30, out = {}, { cars = false } = {}) {
    let best = Infinity, found = false;
    const tmp = this._tmp;
    this.index.query(x, z, maxDist, (e, k) => {
      const d = projSeg(x, z, this.ptX[k], this.ptZ[k], this.ptX[k + 1], this.ptZ[k + 1]);
      if (d.dist > maxDist + 12) return;
      const s = this.ptS[k] + d.t * (this.ptS[k + 1] - this.ptS[k]);
      const tx = this.ptX[k + 1] - this.ptX[k], tz = this.ptZ[k + 1] - this.ptZ[k], tl = Math.hypot(tx, tz) || 1;
      const ux = tx / tl, uz = tz / tl;
      const side = ((x - d.x) * -uz + (z - d.z) * ux);       // to the right of the edge direction
      const along = (x - d.x) * ux + (z - d.z) * uz;          // past the end of the segment
      for (const dir of [0, 1]) {
        const gid = e * 2 + dir, n = this.groupLanes[gid];
        if (!n || (cars && !this.groupCars[gid])) continue;
        const gx = dir ? -ux : ux, gz = dir ? -uz : uz;
        if ((hx || hz) && gx * hx + gz * hz < 0.34) continue;
        const sideG = dir ? -side : side;
        for (let l = 0; l < n; l++) {
          const lat = sideG - this.laneOffset(gid, l);
          const dist = Math.hypot(lat, along);
          if (dist < best) {
            best = dist; found = true;
            const L = this.edgeLen[e];
            out.group = gid; out.lane = l; out.edge = e; out.s = s;
            out.u = (dir ? L - s : s) - this.trimStart(gid);
            out.dist = dist; out.hx = gx; out.hz = gz;
            out.x = d.x - gz * this.laneOffset(gid, l); out.z = d.z + gx * this.laneOffset(gid, l);
            out.name = this.edgeName[e] >= 0 ? this.names[this.edgeName[e]] : '';
          }
        }
      }
    });
    tmp.k = 0;
    return found && best <= maxDist ? out : null;
  }

  // the edges with some point within r of (x, z)
  edgesNear(x, z, r, list = []) {
    list.length = 0;
    const seen = this._seen || (this._seen = new Uint32Array(this.nEdges)), tick = (this._tick = (this._tick || 0) + 1);
    this.index.query(x, z, r, (e, k) => {
      if (seen[e] === tick) return;
      const d = projSeg(x, z, this.ptX[k], this.ptZ[k], this.ptX[k + 1], this.ptZ[k + 1]);
      if (d.dist > r) return;
      seen[e] = tick; list.push(e);
    });
    return list;
  }

  // n points on the lanes the traffic uses, at least minGap apart; within r of (x, z) if given. Main roads get more
  // (weight per class), service roads and living streets few. rng: a () => [0, 1) function.
  spawnPoints(n, { x = null, z = null, r = Infinity, minGap = 40, rng = Math.random, weights = CLASS_WEIGHT, cars = true } = {}) {
    const edges = x === null ? [...Array(this.nEdges).keys()] : this.edgesNear(x, z, r, []);
    const cand = [], cum = [];
    let tot = 0;
    for (const e of edges) for (const d of [0, 1]) {
      const gid = e * 2 + d;
      if (!this.groupLanes[gid] || (cars && !this.groupCars[gid])) continue;
      const wgt = (weights[this.edgeCls[e]] || 0) * this.pieceLen(gid) * this.groupLanes[gid];
      if (wgt <= 0) continue;
      tot += wgt; cand.push(gid); cum.push(tot);
    }
    const out = [];
    if (!cand.length) return out;
    for (let tries = 0; out.length < n && tries < n * 30; tries++) {
      const pick = rng() * tot;
      let lo = 0, hi = cum.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < pick) lo = m + 1; else hi = m; }
      const gid = cand[lo], lane = Math.floor(rng() * this.groupLanes[gid]), u = rng() * this.pieceLen(gid);
      const p = this.lanePoint(gid, lane, u, {});
      if (x !== null && Math.hypot(p.x - x, p.z - z) > r) continue;
      if (out.some((o) => Math.hypot(o.x - p.x, o.z - p.z) < minGap)) continue;
      const e = gid >> 1;
      out.push({ x: p.x, y: p.y, z: p.z, hx: p.hx, hz: p.hz, group: gid, lane, u, edge: e,
        name: this.edgeName[e] >= 0 ? this.names[this.edgeName[e]] : '', cls: this.edgeCls[e] });
    }
    return out;
  }

  // ---- movements (turns) ---------------------------------------------------------------------------------------
  // The movements of a node: for each lane arriving and each street it may go on to. A lane only takes the turns
  // its place allows (the left lane turns left or goes straight on, the right one turns right or goes on, the
  // middle ones go on; any, if that leaves it nothing). No U-turns but at dead ends.
  //   { id, node, gIn, laneIn, gOut, laneOut, turn (+ right, − left, rad), kind (0 straight / right, 1 left, 2 U),
  //     len, pts (x, z per sample), acc, vmax, rank (lower goes first), conflicts: Set of movement ids }
  movements(node) {
    const nm = this._buildNode(node);
    if (!nm.linked) this._linkNear(node, nm);
    return nm;
  }
  // Junctions a few metres apart (a crossing next to a junction, the nodes of a small roundabout, a dual carriageway
  // crossing a street) are one junction for the traffic: the movements of the nodes near this one that cross or
  // come close to its own conflict with them too (but those that follow one another through the short piece between)
  _linkNear(node, nm) {
    nm.linked = true;
    if (!this._nodeGrid) {
      const grid = new Map();
      for (let n = 0; n < this.nNodes; n++) {
        const k = Math.floor(this.nodeX[n] / NEAR_JUNCTION) * 65536 + Math.floor(this.nodeZ[n] / NEAR_JUNCTION);
        let a = grid.get(k);
        if (!a) grid.set(k, (a = []));
        a.push(n);
      }
      this._nodeGrid = grid;
    }
    const x = this.nodeX[node], z = this.nodeZ[node];
    const ci = Math.floor(x / NEAR_JUNCTION), cj = Math.floor(z / NEAR_JUNCTION);
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      const a = this._nodeGrid.get(i * 65536 + j);
      if (!a) continue;
      for (const n of a) {
        if (n === node || Math.hypot(this.nodeX[n] - x, this.nodeZ[n] - z) > NEAR_JUNCTION) continue;
        const other = this._buildNode(n);
        for (const ia of nm.list) {
          const A = this._mov[ia];
          for (const ib of other.list) {
            const B = this._mov[ib];
            if (A.conflicts.has(ib) || A.gOut === B.gIn || B.gOut === A.gIn) continue;
            // (or where two cars going opposite ways would touch, one on each: they swing out of their paths on
            // the curves)
            if (!boxNear(A, B, 2.75) || !(polyClose(A.pts, B.pts, 1.9) || bodiesTouch(A.pts, B.pts))) continue;
            A.conflicts.add(ib); B.conflicts.add(ia);
          }
        }
      }
    }
  }
  _buildNode(node) {
    let nm = this._nodeMov.get(node);
    if (nm) return nm;
    nm = { list: [], byIn: new Map(), linked: false };
    this._nodeMov.set(node, nm);
    const l0 = this.nodeLeg0[node], l1 = this.nodeLeg0[node + 1];
    const ins = [], outs = [];
    for (let i = l0; i < l1; i++) {
      const e = this.legEdge[i], end = this.legEnd[i];
      // the group arriving at this node runs towards this end; the leaving one away from it
      const gIn = e * 2 + (end ? 0 : 1), gOut = e * 2 + (end ? 1 : 0);
      if (this.groupLanes[gIn]) ins.push({ g: gIn, leg: i });
      if (this.groupLanes[gOut]) outs.push({ g: gOut, leg: i });
    }
    const dead = l1 - l0 === 1;
    for (const a of ins) {
      // travel heading on arrival: the opposite of the leg's direction away from the node
      const ix = -this.legHx[a.leg], iz = -this.legHz[a.leg];
      const opts = [];
      let back = null;
      for (const b of outs) {
        const sameEdge = (a.g >> 1) === (b.g >> 1);
        if (sameEdge) { back = b; if (!dead) continue; }
        const ox = this.legHx[b.leg], oz = this.legHz[b.leg];
        const turn = Math.atan2(ix * oz - iz * ox, ix * ox + iz * oz);     // + right
        if (!sameEdge && this._hairpin(a.g, b.g, turn)) continue;          // a hairpin back along the way it came
        opts.push({ b, turn: sameEdge ? Math.PI : turn });
      }
      // no way on for cars (a pedestrian street ahead, one-way streets meeting head on): they turn round here
      if (back && !dead && !opts.some((o) => this.groupCars[o.b.g])) opts.push({ b: back, turn: Math.PI });
      const nIn = this.groupLanes[a.g];
      for (let li = 0; li < nIn; li++) {
        let ok = opts;
        if (nIn > 1) {
          ok = opts.filter((o) => (li === 0 ? o.turn < TURN_STRAIGHT : li === nIn - 1 ? o.turn > -TURN_STRAIGHT : Math.abs(o.turn) < TURN_STRAIGHT));
          if (!ok.length) ok = opts;
        }
        const ids = [];
        for (const o of ok) {
          const nOut = this.groupLanes[o.b.g];
          let lo;
          if (o.turn > TURN_STRAIGHT) lo = nOut - 1;
          else if (o.turn < -TURN_STRAIGHT) lo = 0;
          else lo = clamp(nOut - 1 - (nIn - 1 - li), 0, nOut - 1);
          ids.push(this._makeMovement(node, a.g, li, o.b.g, lo, o.turn, nm));
        }
        nm.byIn.set(a.g * 8 + li, ids);
      }
    }
    // conflicts: movements that merge into the same lane, or whose paths cross / come closer than a car's width
    const L = nm.list;
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      const A = this._mov[L[i]], B = this._mov[L[j]];
      if (A.gIn === B.gIn && A.laneIn === B.laneIn) continue;          // one after the other in the same lane
      let c = A.gOut === B.gOut && A.laneOut === B.laneOut;
      if (!c) c = polyClose(A.pts, B.pts, 1.9);
      if (c) { A.conflicts.add(B.id); B.conflicts.add(A.id); }
    }
    // how far behind its line a car waiting to go into each movement stands, clear of the cars going by on the
    // others (a lane bending across the mouth of another)
    for (const id of L) this._mov[id].hold = holdBack(this._mov[id], L, this._mov);
    return nm;
  }
  // a turn back too sharp to take (a U-turn over the median where a dual carriageway splits, a hairpin into a
  // street running back at an acute angle)
  _hairpin(gIn, gOut, turn) { return Math.abs(turn) > HAIRPIN; }
  // the movements a lane may take at its end node (ids)
  movesFrom(g, lane) {
    const nm = this.movements(this.groupEnd(g));
    return nm.byIn.get(g * 8 + lane) || EMPTY;
  }
  movement(id) { return this._mov[id]; }
  // can the traffic leave group g at its end? 0 yes, 1 no, 2 only turning round (a dead end for the traffic: the
  // street goes on into a tunnel, a dirt road, a pedestrian street)
  groupSink(g) {
    if (this._sink[g] < 0) {
      let out = 1;
      for (let l = 0; l < this.groupLanes[g] && out; l++) for (const id of this.movesFrom(g, l)) {
        const m = this._mov[id];
        if (!this.groupCars[m.gOut]) continue;
        if (m.kind !== 2) { out = 0; break; }
        out = 2;
      }
      this._sink[g] = out;
    }
    return this._sink[g];
  }

  _makeMovement(node, gIn, laneIn, gOut, laneOut, turn, nm) {
    const id = this._mov.length;
    const p0 = this.lanePoint(gIn, laneIn, this.pieceLen(gIn), {});
    const p3 = this.lanePoint(gOut, laneOut, 0, {});
    const d = Math.hypot(p3.x - p0.x, p3.z - p0.z);
    const th = Math.acos(clamp(p0.hx * p3.hx + p0.hz * p3.hz, -1, 1));
    let k = th < 1e-3 ? d / 3 : d * (4 / 3) * Math.tan(th / 4) / (2 * Math.sin(th / 2));
    if (th > 2.8) k = Math.max(d * 0.9, 2.5);                   // U-turn
    k = Math.min(k, d * 1.2 + 0.5);
    const c1x = p0.x + p0.hx * k, c1z = p0.z + p0.hz * k, c2x = p3.x - p3.hx * k, c2z = p3.z - p3.hz * k;
    const N = clamp(Math.ceil(d / 1.5) + Math.ceil(th * 4), 4, 24);
    const pts = new Float32Array((N + 1) * 3), acc = new Float32Array(N + 1);
    let minR = Infinity, px = 0, pz = 0, phx = p0.hx, phz = p0.hz;
    for (let i = 0; i <= N; i++) {
      const t = i / N, mt = 1 - t;
      const x = mt * mt * mt * p0.x + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * p3.x;
      const z = mt * mt * mt * p0.z + 3 * mt * mt * t * c1z + 3 * mt * t * t * c2z + t * t * t * p3.z;
      pts[i * 3] = x; pts[i * 3 + 1] = z;
      pts[i * 3 + 2] = p0.y + (p3.y - p0.y) * t;
      if (i) {
        const sl = Math.hypot(x - px, z - pz);
        acc[i] = acc[i - 1] + sl;
        if (sl > 1e-3) {
          const hx = (x - px) / sl, hz = (z - pz) / sl;
          const a = Math.acos(clamp(hx * phx + hz * phz, -1, 1));
          if (a > 1e-3) minR = Math.min(minR, sl / a);
          phx = hx; phz = hz;
        }
      }
      px = x; pz = z;
    }
    // heights: the terrain under the curve (smooth enough: the ends are on the lanes' own heights)
    if (this.heightAt) for (let i = 1; i < N; i++) pts[i * 3 + 2] = this.heightAt(pts[i * 3], pts[i * 3 + 1]);
    const eIn = gIn >> 1, eOut = gOut >> 1;
    const rbIn = this.edgeFlags[eIn] & FLAG.ROUNDABOUT, rbOut = this.edgeFlags[eOut] & FLAG.ROUNDABOUT;
    const kind = gIn >> 1 === gOut >> 1 ? 2 : turn < -TURN_STRAIGHT ? 1 : 0;
    // rank: going round a roundabout first; then by the class of the street arriving; a give way / stop sign
    // at its end puts it last
    let rank = rbIn ? 0 : 1 + CLASS_RANK[this.edgeCls[eIn]];
    if (this.groupYield[gIn]) rank += 20;
    if (!rbIn && rbOut) rank = Math.max(rank, 1);
    const m = { id, node, gIn, laneIn, gOut, laneOut, turn, kind, len: acc[N], pts, acc, n: N + 1,
      vmax: Math.max(3, Math.min(Math.sqrt(A_LAT * 1.25 * minR), Math.max(this.edgeSpeed[eIn], this.edgeSpeed[eOut]))),
      rank, conflicts: new Set(), deg: this.nodeLeg0[node + 1] - this.nodeLeg0[node], ring: !!(rbIn && rbOut) };
    this._mov.push(m);
    nm.list.push(id);
    return id;
  }
  // a point on a movement at arc length u: x, y, z, hx, hz; out.k is the sample hint
  movePoint(m, u, out = {}, hint = 0) {
    const A = m.acc, P = m.pts, n = m.n;
    if (u <= 0) u = 0;
    let k = hint > 0 && hint < n - 1 ? hint : 0;
    while (k < n - 2 && A[k + 1] < u) k++;
    while (k > 0 && A[k] > u) k--;
    const ls = A[k + 1] - A[k] || 1e-6, t = clamp((u - A[k]) / ls, 0, 1);
    const dx = P[k * 3 + 3] - P[k * 3], dz = P[k * 3 + 4] - P[k * 3 + 1], dl = Math.hypot(dx, dz) || 1;
    out.x = P[k * 3] + dx * t; out.z = P[k * 3 + 1] + dz * t; out.y = P[k * 3 + 2] + (P[k * 3 + 5] - P[k * 3 + 2]) * t;
    out.hx = dx / dl; out.hz = dz / dl; out.v = m.vmax; out.k = k;
    return out;
  }

  // ---- routes --------------------------------------------------------------------------------------------------
  // A way from (ax, az) to (bx, bz) along the streets, obeying one-way streets and the turns of each junction (A*).
  // metric 'time' (default: by speed limit) or 'length'; cars: only streets the traffic uses. Returns null if no
  // way joins them, else { groups: Int32Array, nodes: Int32Array, length (m), time (s), points: Float32Array
  // (x, z every ~3 m along the middle of the street), names: [street names in order], start, end }
  route(ax, az, bx, bz, { metric = 'time', cars = false, maxDist = 60, hx = 0, hz = 0 } = {}) {
    const A = this.nearestLane(ax, az, hx, hz, maxDist, {}, { cars });
    let B = this.nearestLane(bx, bz, 0, 0, maxDist, {}, { cars });
    if (!A || !B) return null;
    // the goal: the street of B in either way it runs (the way the route comes along it)
    const B2 = B.group ^ 1, b2 = this.groupLanes[B2] > 0 && (!cars || this.groupCars[B2]);
    const nG = this.nEdges * 2;
    const cost = (g) => (metric === 'length' ? this.edgeLen[g >> 1] : this.edgeLen[g >> 1] / this.edgeSpeed[g >> 1]);
    const vmax = metric === 'length' ? 1 : 100 / 3.6;
    const gScore = new Float64Array(nG).fill(Infinity), from = new Int32Array(nG).fill(-1);
    const heap = new MinHeap();
    const h = (g) => { const n = this.groupEnd(g); return Math.hypot(this.nodeX[n] - bx, this.nodeZ[n] - bz) / vmax; };
    // start: the rest of the start group
    const L0 = this.edgeLen[A.group >> 1], frac0 = 1 - clamp((A.u + this.trimStart(A.group)) / L0, 0, 1);
    gScore[A.group] = cost(A.group) * frac0;
    heap.push(A.group, gScore[A.group] + h(A.group));
    let goal = -1;
    while (heap.size) {
      const g = heap.pop();
      if (g === B.group && (g !== A.group || B.u >= A.u)) { goal = g; break; }
      if (b2 && g === B2 && (g !== A.group || this.pieceLen(g) - B.u >= A.u)) {
        goal = g;
        const L = this.edgeLen[g >> 1], uu = L - (B.u + this.trimStart(B.group)) - this.trimStart(g);
        B = { ...B, group: g, u: clamp(uu, 0, this.pieceLen(g)), lane: Math.min(B.lane, this.groupLanes[g] - 1), hx: -B.hx, hz: -B.hz };
        break;
      }
      const n = this.groupEnd(g), base = gScore[g];
      const l0 = this.nodeLeg0[n], l1 = this.nodeLeg0[n + 1], dead = l1 - l0 === 1;
      const ix = -this.legHx[this._legOf(n, g, 1)], iz = -this.legHz[this._legOf(n, g, 1)];
      for (let i = l0; i < l1; i++) {
        const e = this.legEdge[i], gOut = e * 2 + (this.legEnd[i] ? 1 : 0);
        if (!this.groupLanes[gOut] || (cars && !this.groupCars[gOut])) continue;
        if ((gOut >> 1) === (g >> 1) && !dead) continue;
        const turn = Math.atan2(ix * this.legHz[i] - iz * this.legHx[i], ix * this.legHx[i] + iz * this.legHz[i]);
        if ((gOut >> 1) !== (g >> 1) && this._hairpin(g, gOut, turn)) continue;
        const c = base + cost(gOut) + (metric === 'time' ? Math.abs(turn) * 2.5 : 0);
        if (c < gScore[gOut]) { gScore[gOut] = c; from[gOut] = g; heap.push(gOut, c + h(gOut)); }
      }
    }
    if (goal < 0) return null;
    const groups = [];
    for (let g = goal; g >= 0; g = g === A.group && groups.length ? -1 : from[g]) { groups.push(g); if (g === A.group) break; }
    groups.reverse();
    const nodes = groups.slice(0, -1).map((g) => this.groupEnd(g));
    // the middle of the street, from A to B
    const pts = [], seen = [], tmp = {};
    let length = 0;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i], e = g >> 1, L = this.edgeLen[e];
      let s0 = 0, s1 = L;
      if (i === 0) s0 = clamp(A.u + this.trimStart(g), 0, L);
      if (i === groups.length - 1) s1 = clamp(B.u + this.trimStart(g), 0, L);
      for (let s = s0; ; s += 3) {
        const ss = Math.min(s, s1);
        this._edgeAt(e, g & 1 ? L - ss : ss, tmp);
        const d = pts.length ? Math.hypot(tmp.x - pts[pts.length - 2], tmp.z - pts[pts.length - 1]) : 1;
        if (d > 0.05) { length += pts.length ? d : 0; pts.push(tmp.x, tmp.z); }      // (not the node twice)
        if (ss >= s1) break;
      }
      const nm = this.edgeName[e] >= 0 ? this.names[this.edgeName[e]] : '';
      if (nm && seen[seen.length - 1] !== nm) seen.push(nm);
    }
    let time = gScore[goal];
    if (metric !== 'time') { time = 0; for (const g of groups) time += this.edgeLen[g >> 1] / this.edgeSpeed[g >> 1]; }
    return { groups: Int32Array.from(groups), nodes: Int32Array.from(nodes), length, time, points: Float32Array.from(pts), names: seen, start: A, end: B };
  }
  _legOf(n, g, arriving) {
    const e = g >> 1;
    for (let i = this.nodeLeg0[n]; i < this.nodeLeg0[n + 1]; i++) {
      if (this.legEdge[i] !== e) continue;
      // arriving group dir 0 ends at b (end 1); dir 1 ends at a (end 0)
      const end = this.legEnd[i];
      if (arriving ? end === ((g & 1) ? 0 : 1) : end === ((g & 1) ? 1 : 0)) return i;
    }
    return this.nodeLeg0[n];
  }

  // ---- signals ---------------------------------------------------------------------------------------------------
  // Each vehicle head (tl_veh, tl_arm) faces the traffic it rules: that traffic runs against the head's heading.
  // It rules the group running that way whose kerb it stands at; the stop line is just before the head, at the
  // zebra (tools/mapbuild/signals.py puts the column 0.7 m before the crossing). A head in a junction area stops the
  // lanes at the end of their piece; one at the start of a piece (at the corner, or across the junction) stops the
  // way into the junction running the same way, at its end. Give way / stop signs (sign faces R1 / R2) mark the end
  // of the group they face.
  _signals(ppack) {
    const D = ppack.arrays.props, st = ppack.meta.stride, types = ppack.meta.types;
    const TLV = types.indexOf('tl_veh'), TLA = types.indexOf('tl_arm'), SIGN = types.indexOf('sign'), SIGNW = types.indexOf('sign_wall');
    const faces = ppack.meta.signFaces || null;
    const R1 = faces ? faces.indexOf('R1') : 0, R2 = faces ? faces.indexOf('R2') : 1;
    const tmp = {};
    for (let o = 0; o < D.length; o += st) {
      const t = D[o + 3] | 0;
      const isSig = t === TLV || t === TLA, isSign = (t === SIGN || t === SIGNW) && ((D[o + 4] | 0) === R1 || (D[o + 4] | 0) === R2);
      if (!isSig && !isSign) continue;
      const x = D[o], z = D[o + 1], h = D[o + 2];
      const dx = -Math.cos(h), dz = -Math.sin(h);        // the traffic it faces runs this way
      let best = null;
      this.index.query(x, z, 16, (e, k) => {
        const pr = projSeg(x, z, this.ptX[k], this.ptZ[k], this.ptX[k + 1], this.ptZ[k + 1]);
        if (pr.dist > 16) return;
        const tx = this.ptX[k + 1] - this.ptX[k], tz = this.ptZ[k + 1] - this.ptZ[k], tl = Math.hypot(tx, tz) || 1;
        for (const dir of [0, 1]) {
          const gid = e * 2 + dir;
          if (!this.groupLanes[gid]) continue;
          const gx = (dir ? -tx : tx) / tl, gz = (dir ? -tz : tz) / tl;
          if (gx * dx + gz * dz < 0.8) continue;
          const side = (x - pr.x) * -gz + (z - pr.z) * gx;     // + right of travel
          const half = this.edgeW[e] / 2;
          // at its kerb: the right one; a one-way street also has one on the left
          const okSide = side > -1.0 || (this.groupLanes[gid ^ 1] === 0 && side < 0);
          if (!okSide || Math.abs(side) > half + 7) continue;
          const score = Math.abs(Math.abs(side) - half);
          if (!best || score < best.score) {
            const s = this.ptS[k] + pr.t * (this.ptS[k + 1] - this.ptS[k]);
            best = { score, g: gid, s, e };
          }
        }
      });
      if (!best) continue;
      let g = best.g;
      const L = this.edgeLen[best.e];
      const st_ = (g & 1) ? L - best.s : best.s;               // along the group
      if (isSign) {
        // the node this sign stands before: the end of the group, if within 35 m
        if (L - st_ < 35) this.groupYield[g] = Math.max(this.groupYield[g], (D[o + 4] | 0) === R2 ? 2 : 1);
        continue;
      }
      let u = st_ - 0.35 - this.trimStart(g);
      let pl = this.pieceLen(g);
      let atEnd = false;
      if (u > pl) { u = pl; atEnd = true; }
      if (u < 2) {
        // in the junction at the start of its piece, or just past it (a head at the corner, or across the junction
        // from the traffic it faces): it rules the way into the junction running the same way, stopping it at the end
        // of its piece, not past the junction
        const n = this.groupEnd(g ^ 1);
        let gi = -1, bd = 0.8;
        for (let i = this.nodeLeg0[n]; i < this.nodeLeg0[n + 1]; i++) {
          const e2 = this.legEdge[i], g2 = e2 * 2 + (this.legEnd[i] === 1 ? 0 : 1);
          if (e2 === g >> 1 || !this.groupLanes[g2]) continue;
          const dot = -this.legHx[i] * dx - this.legHz[i] * dz;
          if (dot > bd) { bd = dot; gi = g2; }
        }
        if (gi >= 0) { g = gi; pl = this.pieceLen(g); u = pl; atEnd = true; } else u = Math.max(0, u);
      }
      const phase = D[o + 4];
      let stops = this.groupStops.get(g);
      if (!stops) this.groupStops.set(g, stops = []);
      const same = stops.find((q) => Math.abs(q.u - u) < 8);
      const sig = { x, z, heading: h, type: t === TLA ? 'tl_arm' : 'tl_veh', phase, group: g, u: same ? same.u : u, atEnd, stopX: 0, stopZ: 0 };
      this.lanePoint(g, 0, sig.u, tmp);
      sig.stopX = tmp.x; sig.stopZ = tmp.z;
      this.signals.push(sig);
      if (!same) stops.push({ u, phase, sig: this.signals.length - 1 });
    }
    for (const l of this.groupStops.values()) l.sort((a, b) => a.u - b.u);
  }
  stopsOf(g) { return this.groupStops.get(g) || EMPTY; }
}

// spawn / route-choice weight per class (traffic is mostly on the main streets)
export const CLASS_WEIGHT = [0, 2.2, 1.8, 1.6, 1.4, 1.15, 0.45, 0.06, 0.12, 0];
const CLASS_RANK = [0, 0, 1, 2, 3, 4, 5, 6, 7, 8];
const EMPTY = Object.freeze([]);

// the distance from end `end` of edge e of the farthest sharp bend (radius under ~6.5 m) within `within` m, or −1
function kinkNearEnd(g, e, end, within) {
  const k0 = g.edgePt0[e], k1 = g.edgePt0[e + 1] - 1, S = g.ptS, X = g.ptX, Z = g.ptZ;
  let far = -1;
  for (let k = k0 + 1; k < k1; k++) {
    const d = end ? S[k1] - S[k] : S[k] - S[k0];
    if (d > within) continue;
    const ax = X[k] - X[k - 1], az = Z[k] - Z[k - 1], bx = X[k + 1] - X[k], bz = Z[k + 1] - Z[k];
    const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    if (la < 1e-3 || lb < 1e-3) continue;
    const ang = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz));
    if (ang / Math.max(0.5, (la + lb) / 2) > 0.155) far = Math.max(far, d);
  }
  return far;
}

// a piece of the ring a street runs straight along: in from a way outside the ring and out to one, turning little.
// Two of them going opposite ways: the two carriageways of a dual carriageway
function medianLoop(g, path) {
  const legAt = (n, e, end) => { for (let i = g.nodeLeg0[n]; i < g.nodeLeg0[n + 1]; i++) if (g.legEdge[i] === e && g.legEnd[i] === end) return i; return -1; };
  const straight = (n, hx, hz, intoRing) => {
    for (let i = g.nodeLeg0[n]; i < g.nodeLeg0[n + 1]; i++) {
      if (path.includes(g.legEdge[i])) continue;
      // in: from the other way's heading arriving (its leg reversed) to the ring's; out: from the ring's to its leg
      const ax = intoRing ? -g.legHx[i] : hx, az = intoRing ? -g.legHz[i] : hz;
      const bx = intoRing ? hx : g.legHx[i], bz = intoRing ? hz : g.legHz[i];
      if (Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz)) < 0.5) return true;
    }
    return false;
  };
  const dirs = [];
  for (const e of path) {
    const la = legAt(g.edgeA[e], e, 0), lb = legAt(g.edgeB[e], e, 1);
    if (la < 0 || lb < 0) continue;
    if (straight(g.edgeA[e], g.legHx[la], g.legHz[la], true) && straight(g.edgeB[e], -g.legHx[lb], -g.legHz[lb], false)) {
      const hx = g.nodeX[g.edgeB[e]] - g.nodeX[g.edgeA[e]], hz = g.nodeZ[g.edgeB[e]] - g.nodeZ[g.edgeA[e]], l = Math.hypot(hx, hz) || 1;
      for (const d of dirs) if ((d[0] * hx + d[1] * hz) / l < -0.7) return true;
      dirs.push([hx / l, hz / l]);
    }
  }
  return false;
}
function detectRings(g) {
  let found = 0;
  g.stats.medianGaps = 0;
  const done = new Uint8Array(g.nEdges);
  for (let e0 = 0; e0 < g.nEdges; e0++) {
    const f0 = g.edgeFlags[e0];
    if (done[e0] || !(f0 & FLAG.ONEWAY) || (f0 & FLAG.ROUNDABOUT) || g.edgeLen[e0] > 90) continue;
    const path = [e0];
    let e = e0, turnSum = 0, len = g.edgeLen[e0], closed = false, corner = 0;
    for (let step = 0; step < 14 && len < 260; step++) {
      const n = g.edgeB[e];
      // arriving heading: the opposite of the leg of e at its end b
      let li = -1;
      for (let i = g.nodeLeg0[n]; i < g.nodeLeg0[n + 1]; i++) if (g.legEdge[i] === e && g.legEnd[i] === 1) li = i;
      if (li < 0) break;
      const ix = -g.legHx[li], iz = -g.legHz[li];
      // the bend along e itself: from its heading leaving node a to its heading arriving at b
      for (let i = g.nodeLeg0[g.edgeA[e]]; i < g.nodeLeg0[g.edgeA[e] + 1]; i++) if (g.legEdge[i] === e && g.legEnd[i] === 0) {
        const sx = g.legHx[i], sz = g.legHz[i];
        turnSum += Math.atan2(sx * iz - sz * ix, sx * ix + sz * iz);
      }
      let best = -1, bt = Infinity;
      for (let i = g.nodeLeg0[n]; i < g.nodeLeg0[n + 1]; i++) {
        const e2 = g.legEdge[i];
        if (g.legEnd[i] !== 0 || e2 === e || !(g.edgeFlags[e2] & FLAG.ONEWAY) || g.edgeLen[e2] > 90) continue;
        const ox = g.legHx[i], oz = g.legHz[i];
        const t = Math.atan2(ix * oz - iz * ox, ix * ox + iz * oz);
        if (t < bt) { bt = t; best = e2; }
      }
      if (best < 0 || bt > 0.35) break;
      turnSum += bt; corner = Math.max(corner, -bt);
      if (best === e0) { closed = true; break; }
      if (path.includes(best)) break;
      path.push(best); e = best; len += g.edgeLen[best];
    }
    if (!closed || Math.abs(turnSum + 2 * Math.PI) > 1.3 || path.length < 3) continue;
    // not the gap in the median of a dual carriageway: its two carriageways and the two crossings between them
    // close a small ring with sharp corners, and a street runs straight in and on along two of its pieces going
    // opposite ways
    if (len < 60 && corner > 0.8 && medianLoop(g, path)) { g.stats.medianGaps++; continue; }
    for (const p of path) { done[p] = 1; g.edgeFlags[p] |= FLAG.ROUNDABOUT; g.edgeSpeed[p] = Math.min(g.edgeSpeed[p], ROUNDABOUT_KMH / 3.6); }
    found++;
  }
  return found;
}

// ------------------------------------------------------------------------------------------------ helpers
function now() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

const _pr = { x: 0, z: 0, t: 0, dist: 0 };
function projSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  let t = l2 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  const tc = t < 0 ? 0 : t > 1 ? 1 : t;
  _pr.x = ax + dx * tc; _pr.z = az + dz * tc; _pr.t = tc;
  _pr.dist = Math.hypot(px - _pr.x, pz - _pr.z);
  return _pr;
}

// the part of a way between arc lengths s0 and s1, as a flat [x, z, …] array
function slice(w, s0, s1) {
  const out = [];
  const at = (s) => {
    let k = 0; while (k < w.acc.length - 2 && w.acc[k + 1] < s) k++;
    const t = clamp((s - w.acc[k]) / ((w.acc[k + 1] - w.acc[k]) || 1), 0, 1);
    return [w.xs[k] + (w.xs[k + 1] - w.xs[k]) * t, w.zs[k] + (w.zs[k + 1] - w.zs[k]) * t];
  };
  const a = at(s0); out.push(a[0], a[1]);
  for (let k = 1; k < w.xs.length - 1; k++) if (w.acc[k] > s0 + 0.05 && w.acc[k] < s1 - 0.05) out.push(w.xs[k], w.zs[k]);
  const b = at(s1); out.push(b[0], b[1]);
  return out;
}

// corners rounded: each inner vertex becomes a quadratic curve (control point at the vertex) whose ends are up to
// FILLET_R·tan(θ/2) away, never more than 45 % of the neighbouring segments
function fillet(p) {
  const n = p.length / 2;
  if (n < 3) return p;
  const out = [p[0], p[1]];
  for (let i = 1; i < n - 1; i++) {
    const x = p[i * 2], z = p[i * 2 + 1];
    const ax = x - p[i * 2 - 2], az = z - p[i * 2 - 1], bx = p[i * 2 + 2] - x, bz = p[i * 2 + 3] - z;
    const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    if (la < 1e-3 || lb < 1e-3) continue;
    const th = Math.acos(clamp((ax * bx + az * bz) / (la * lb), -1, 1));
    if (th < 0.05) { out.push(x, z); continue; }
    const t = Math.min(FILLET_R * Math.tan(Math.min(th, 2.6) / 2), la * 0.45, lb * 0.45);
    const sx = x - ax / la * t, sz = z - az / la * t, ex = x + bx / lb * t, ez = z + bz / lb * t;
    const m = clamp(Math.ceil(th / 0.2), 2, 10);
    for (let j = 0; j <= m; j++) {
      const u = j / m, mu = 1 - u;
      out.push(mu * mu * sx + 2 * mu * u * x + u * u * ex, mu * mu * sz + 2 * mu * u * z + u * u * ez);
    }
  }
  out.push(p[n * 2 - 2], p[n * 2 - 1]);
  return out;
}

// points no more than `step` apart (vertices kept)
function resample(p, step) {
  const out = [p[0], p[1]];
  for (let i = 1; i < p.length / 2; i++) {
    const ax = p[i * 2 - 2], az = p[i * 2 - 1], bx = p[i * 2], bz = p[i * 2 + 1];
    const l = Math.hypot(bx - ax, bz - az);
    if (l < 0.05) continue;
    const m = Math.ceil(l / step);
    for (let j = 1; j <= m; j++) out.push(ax + (bx - ax) * j / m, az + (bz - az) * j / m);
  }
  if (out.length < 4) out.push(p[p.length - 2] + 0.01, p[p.length - 1]);
  return out;
}

// where segments ab and cd cross (strictly inside both), or null
function segX(ax, az, bx, bz, cx, cz, dx, dz) {
  const rx = bx - ax, rz = bz - az, sx = dx - cx, sz = dz - cz;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((cx - ax) * sz - (cz - az) * sx) / den, u = ((cx - ax) * rz - (cz - az) * rx) / den;
  if (t <= 1e-4 || t >= 1 - 1e-4 || u <= 1e-4 || u >= 1 - 1e-4) return null;
  return { x: ax + rx * t, z: az + rz * t };
}

// do two sampled paths (x, z, y triplets) cross or come closer than d?
// do the bounding boxes of two movements' paths come within d?
function boxNear(A, B, d) {
  if (!A.box) A.box = ptsBox(A.pts);
  if (!B.box) B.box = ptsBox(B.pts);
  const a = A.box, b = B.box;
  return a[0] - d <= b[2] && b[0] - d <= a[2] && a[1] - d <= b[3] && b[1] - d <= a[3];
}
function ptsBox(P) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < P.length; i += 3) { x0 = Math.min(x0, P[i]); x1 = Math.max(x1, P[i]); z0 = Math.min(z0, P[i + 1]); z1 = Math.max(z1, P[i + 1]); }
  return [x0, z0, x1, z1];
}
// do two paths cross, or come close enough for two cars on them to touch? d where they run side by side (two
// cars' half widths), more where they meet at an angle (a corner of one reaches out towards the other path), less
// where they run in opposite directions (two cars passing each other in their own lanes, at the split of a dual
// carriageway, are no conflict)
function polyClose(A, B, d, dOpp = 1.45) {
  const na = A.length / 3, nb = B.length / 3, dMax = d + 1.3, m2 = dMax * dMax;
  for (let i = 0; i < na - 1; i++) {
    const ax = A[i * 3], az = A[i * 3 + 1], bx = A[i * 3 + 3], bz = A[i * 3 + 4];
    for (let j = 0; j < nb - 1; j++) {
      const cx = B[j * 3], cz = B[j * 3 + 1], dx = B[j * 3 + 3], dz = B[j * 3 + 4];
      const q = segSegDist2(ax, az, bx, bz, cx, cz, dx, dz);
      if (q >= m2) continue;
      const ux = bx - ax, uz = bz - az, vx = dx - cx, vz = dz - cz;
      const n = Math.hypot(ux, uz) * Math.hypot(vx, vz);
      if (!(n > 0)) { if (q < d * d) return true; continue; }
      const cos = (ux * vx + uz * vz) / n, sin = Math.abs(ux * vz - uz * vx) / n;
      const thr = cos < -0.5 ? dOpp + 1.0 * sin : d + 1.3 * sin;
      if (q < thr * thr) return true;
    }
  }
  return false;
}
// a car waiting with its front at the start of movement A (or up to HOLD_MAX behind it): the first place where no car
// on the other movements of the node (not from its lane) touches it
const HOLD_MAX = 3.0;
function holdBack(A, list, mov) {
  const P = A.pts;
  let hx = P[3] - P[0], hz = P[4] - P[1];
  const l = Math.hypot(hx, hz) || 1; hx /= l; hz /= l;
  for (let r = 0; r <= HOLD_MAX; r += 0.5) {
    const cx = P[0] - hx * (r + BODY_HL), cz = P[1] - hz * (r + BODY_HL);
    let hit = false;
    for (const id of list) {
      const B = mov[id];
      if (B === A || (B.gIn === A.gIn && B.laneIn === A.laneIn)) continue;
      if (!boxNear(A, B, 8)) continue;
      const Q = B.pts, nb = Q.length / 3;
      for (let j = 0; j < nb && !hit; j++) {
        const bx = Q[j * 3], bz = Q[j * 3 + 1], dx = bx - cx, dz = bz - cz;
        if (dx * dx + dz * dz > 36) continue;
        const j0 = Math.max(0, j - 1), j1 = Math.min(nb - 1, j + 1);
        let bhx = Q[j1 * 3] - Q[j0 * 3], bhz = Q[j1 * 3 + 1] - Q[j0 * 3 + 1];
        const bl = Math.hypot(bhx, bhz) || 1; bhx /= bl; bhz /= bl;
        hit = boxesTouch(cx, cz, hx, hz, bx, bz, bhx, bhz, 2.3, 0.98);
      }
      if (hit) break;
    }
    if (!hit) return r;
  }
  return HOLD_MAX;
}
// two boxes of the same size (half length hl, half width hw) at centres a, b with headings (unit)
function boxesTouch(ax, az, ahx, ahz, bx, bz, bhx, bhz, hl, hw) {
  const dx = bx - ax, dz = bz - az;
  const c1 = Math.abs(ahx * bhx + ahz * bhz), c2 = Math.abs(ahx * bhz - ahz * bhx);
  if (Math.abs(dx * ahx + dz * ahz) > hl + hl * c1 + hw * c2) return false;
  if (Math.abs(-dx * ahz + dz * ahx) > hw + hl * c2 + hw * c1) return false;
  if (Math.abs(dx * bhx + dz * bhz) > hl + hl * c1 + hw * c2) return false;
  if (Math.abs(-dx * bhz + dz * bhx) > hw + hl * c2 + hw * c1) return false;
  return true;
}
// could a car on path A and one on path B coming the other way touch? (any two samples, each car's box along its
// path there; the same way, the usual distance between the paths is enough: they follow or merge)
const BODY_HL = 2.45, BODY_HW = 1.0;
function bodiesTouch(A, B) {
  const na = A.length / 3, nb = B.length / 3, r2 = (2 * Math.hypot(BODY_HL, BODY_HW)) ** 2;
  for (let i = 0; i < na; i++) {
    const ax = A[i * 3], az = A[i * 3 + 1], i0 = Math.max(0, i - 1), i1 = Math.min(na - 1, i + 1);
    let ahx = A[i1 * 3] - A[i0 * 3], ahz = A[i1 * 3 + 1] - A[i0 * 3 + 1];
    const al = Math.hypot(ahx, ahz) || 1; ahx /= al; ahz /= al;
    for (let j = 0; j < nb; j++) {
      const bx = B[j * 3], bz = B[j * 3 + 1], dx = bx - ax, dz = bz - az;
      if (dx * dx + dz * dz > r2) continue;
      const j0 = Math.max(0, j - 1), j1 = Math.min(nb - 1, j + 1);
      let bhx = B[j1 * 3] - B[j0 * 3], bhz = B[j1 * 3 + 1] - B[j0 * 3 + 1];
      const bl = Math.hypot(bhx, bhz) || 1; bhx /= bl; bhz /= bl;
      const dot = ahx * bhx + ahz * bhz;
      if (dot > -0.5) continue;
      const c1 = Math.abs(dot), c2 = Math.abs(ahx * bhz - ahz * bhx);
      if (Math.abs(dx * ahx + dz * ahz) > BODY_HL + BODY_HL * c1 + BODY_HW * c2) continue;
      if (Math.abs(-dx * ahz + dz * ahx) > BODY_HW + BODY_HL * c2 + BODY_HW * c1) continue;
      if (Math.abs(dx * bhx + dz * bhz) > BODY_HL + BODY_HL * c1 + BODY_HW * c2) continue;
      if (Math.abs(-dx * bhz + dz * bhx) > BODY_HW + BODY_HL * c2 + BODY_HW * c1) continue;
      return true;
    }
  }
  return false;
}
function segSegDist2(ax, az, bx, bz, cx, cz, dx, dz) {
  // crossing?
  const d1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax), d2 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  const d3 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx), d4 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
  return Math.min(pd2(ax, az, cx, cz, dx, dz), pd2(bx, bz, cx, cz, dx, dz), pd2(cx, cz, ax, az, bx, bz), pd2(dx, dz, ax, az, bx, bz));
}
function pd2(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const t = l2 ? clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1) : 0;
  const x = ax + dx * t - px, z = az + dz * t - pz;
  return x * x + z * z;
}

class UnionFind {
  constructor(n) { this.p = new Int32Array(n); for (let i = 0; i < n; i++) this.p[i] = i; }
  find(i) { const p = this.p; while (p[i] !== i) { p[i] = p[p[i]]; i = p[i]; } return i; }
  union(a, b) { a = this.find(a); b = this.find(b); if (a !== b) this.p[Math.max(a, b)] = Math.min(a, b); }
}

// segments in a uniform grid (CSR once finished): items are (a, b) integer pairs
// the lanes of each edge clear of the parked cars beside it (cars.bin.gz: x, z, heading, type …). Where they do not
// fit, first one lane fewer (the lane count guessed from the width counts the parking strips as lanes), then a
// side with one or two cars only is let go (a lone car standing out, a van across a lay-by); a main road keeps its
// lanes. A two-way street (up to NARROW_MAX long) too narrow for two lanes beside its parked cars gets one, for both
// ways in turn (graph.edgeNarrow: the traffic lets one way through at a time, as the drivers there do). Returns the
// edges moved and the narrow ones
const PARK_DIMS = [[3.70, 1.70], [4.28, 1.79], [4.65, 1.81], [4.42, 1.84], [4.40, 1.85]];   // as world/cars.js
const PARK_CLEAR = 0.3;       // m between a lane's side and a parked car
const NARROW_MAX = 120;       // m: the longest street taken in turns, one way at a time
const STATIC_CLEAR = 0.35;    // m between a lane's side and a wall, hedge, rail, front, tree or pole
const STATIC_STEP = 3;        // m between the cross-sections of an edge looked at
// the static obstacles standing in each edge's carriageway (opts.statics, world/collision.js): cross-sections every
// STATIC_STEP m between the junction areas, each obstacle there (walls, fences, rails, hedges, barriers, building
// fronts, trees, poles, containers and shelters; not the parked cars, not bollards, not what is above or below the
// street) counted on the side of the middle of the lanes it stands on. Rs / Ls: the nearest to that middle on each
// side (m to the right of a→b), +-1e9 where nothing stands
function staticSides(g, statics) {
  const nE = g.edgeLen.length, Rs = new Float32Array(nE).fill(1e9), Ls = new Float32Array(nE).fill(-1e9);
  if (!statics || !statics.query) return { Rs, Ls };
  const S = statics.seg, C = statics.cir, B = statics.box, SN = statics.SEGN, CN = statics.CIRN, BN = statics.BOXN;
  const pf = statics.parkedFirst ?? Infinity, H = STATIC_STEP / 2, w = {};
  for (let e = 0; e < nE; e++) {
    if (!g.groupCars[e * 2] && !g.groupCars[e * 2 + 1]) continue;
    const L = g.edgeLen[e], s0 = g.trim[e * 2] + 1, s1 = L - g.trim[e * 2 + 1] - 1, half = g.edgeW[e] / 2 + 0.5;
    if (s1 - s0 < 2) continue;
    const nf = g.groupLanes[e * 2], nb = g.groupLanes[e * 2 + 1];
    const mid = nf && nb ? (nf - nb) * g.edgeLaneW[e] / 2 : 0;       // the middle of the lanes (before any shift)
    const bridge = g.edgeFlags[e] & FLAG.BRIDGE;
    let r = Rs[e], l = Ls[e];
    const side = (a, b) => { if (b < -half || a > half) return; if ((a + b) / 2 > mid) { if (a < r) r = a; } else if (b > l) l = b; };
    for (let s = s0; s <= s1; s += STATIC_STEP) {
      g._edgeAt(e, s, w);
      const cx = w.x, cz = w.z, hx = w.hx, hz = w.hz;
      let y = g.heightAt ? g.heightAt(cx, cz) : 0;
      if (bridge && g.decks) { const d = g.decks.heightAt(cx, cz); if (d > y) y = d; }
      const y0 = y + 0.3, y1 = y + 1.6;
      const q = statics.query(cx, cz, half + 1);
      for (const k of q.seg) {
        const o = k * SN;
        if (!(S[o + 7] > y0 && S[o + 6] < y1)) continue;
        // the part of the segment within the cross-section's slab (|along| < H)
        const a0 = (S[o] - cx) * hx + (S[o + 1] - cz) * hz, a1 = (S[o + 2] - cx) * hx + (S[o + 3] - cz) * hz;
        const t0 = (S[o] - cx) * -hz + (S[o + 1] - cz) * hx, t1 = (S[o + 2] - cx) * -hz + (S[o + 3] - cz) * hx;
        let u0 = 0, u1 = 1;
        if (Math.abs(a1 - a0) > 1e-6) { let ua = (-H - a0) / (a1 - a0), ub = (H - a0) / (a1 - a0); if (ua > ub) { const x = ua; ua = ub; ub = x; } u0 = Math.max(0, ua); u1 = Math.min(1, ub); }
        else if (Math.abs(a0) > H) continue;
        if (u0 > u1) continue;
        const la = t0 + (t1 - t0) * u0, lb = t0 + (t1 - t0) * u1;
        side(Math.min(la, lb), Math.max(la, lb));
      }
      for (const k of q.cir) {
        const o = k * CN;
        if (C[o + 3] === 2 || !(C[o + 5] > y0 && C[o + 4] < y1)) continue;     // (bollards: CIR.SMALL)
        const al = (C[o] - cx) * hx + (C[o + 1] - cz) * hz;
        if (Math.abs(al) > H + C[o + 2]) continue;
        const t = (C[o] - cx) * -hz + (C[o + 1] - cz) * hx;
        side(t - C[o + 2], t + C[o + 2]);
      }
      for (const k of q.box) {
        if (k >= pf) continue;
        const o = k * BN;
        if (!(B[o + 8] > y0 && B[o + 7] < y1)) continue;
        const al = (B[o] - cx) * hx + (B[o + 1] - cz) * hz, t = (B[o] - cx) * -hz + (B[o + 1] - cz) * hx;
        const ca = B[o + 2] * hx + B[o + 3] * hz, sa = Math.sqrt(Math.max(0, 1 - ca * ca));
        const ea = Math.abs(ca) * B[o + 4] + sa * B[o + 5], et = sa * B[o + 4] + Math.abs(ca) * B[o + 5];
        if (Math.abs(al) > H + ea) continue;
        side(t - et, t + et);
      }
    }
    Rs[e] = r; Ls[e] = l;
  }
  return { Rs, Ls };
}
function parkedLanes(g, cpack, statics = null) {
  const D = cpack ? cpack.arrays.cars : new Float32Array(0), st = cpack ? cpack.meta.stride : 7, n = D.length / st, nE = g.edgeLen.length;
  // inner sides of the rows of parked cars, to the right (R) and to the left (L) of a→b, and how many on each side
  const R = new Float32Array(nE).fill(1e9), L = new Float32Array(nE).fill(-1e9);
  const nR = new Uint16Array(nE), nL = new Uint16Array(nE);
  const pE = new Int32Array(n).fill(-1), pLat = new Float32Array(n), pExt = new Float32Array(n);
  const b = { x: 0, z: 0, e: -1, d: 1e9, lat: 0, s: 0, hx: 0, hz: 0 };
  const near = (e, k) => {
    const ax = g.ptX[k], az = g.ptZ[k], dx = g.ptX[k + 1] - ax, dz = g.ptZ[k + 1] - az, l2 = dx * dx + dz * dz;
    if (l2 < 1e-6) return;
    const t = clamp(((b.x - ax) * dx + (b.z - az) * dz) / l2, 0, 1);
    const px = ax + dx * t, pz = az + dz * t, d = Math.hypot(b.x - px, b.z - pz);
    if (d >= b.d || d > g.edgeW[e] / 2 + 0.6) return;
    const sl = Math.sqrt(l2);
    b.d = d; b.e = e; b.hx = dx / sl; b.hz = dz / sl;
    b.lat = (b.x - px) * -b.hz + (b.z - pz) * b.hx;
    b.s = g.ptS[k] + t * sl;
  };
  for (let i = 0; i < n; i++) {
    const o = i * st, h = D[o + 2], dim = PARK_DIMS[D[o + 3] | 0] || PARK_DIMS[1];
    const len = st > 5 && D[o + 5] > 2 ? D[o + 5] : dim[0];
    b.x = D[o]; b.z = D[o + 1]; b.e = -1; b.d = 1e9;
    g.index.query(b.x, b.z, 8, near);
    const e = b.e;
    if (e < 0 || g.edgeFlags[e] & FLAG.ROUNDABOUT) continue;
    if (b.s < 2 || b.s > g.edgeLen[e] - 2) continue;         // by a node: the junction's (or the other street's)
    const c = Math.abs(Math.cos(h) * b.hx + Math.sin(h) * b.hz), sn = Math.sqrt(Math.max(0, 1 - c * c));
    const ext = c * dim[1] / 2 + sn * len / 2;                // its half extent across the street
    if (b.lat > 0) { R[e] = Math.min(R[e], b.lat - ext); nR[e]++; } else { L[e] = Math.max(L[e], b.lat + ext); nL[e]++; }
    pE[i] = e; pLat[i] = b.lat; pExt[i] = ext;
  }
  const { Rs, Ls } = staticSides(g, statics);
  let moved = 0, narrow = 0;
  for (let e = 0; e < nE; e++) {
    const sR = Rs[e] < 1e8, sL = Ls[e] > -1e8;
    if (!nR[e] && !nL[e] && !sR && !sL) continue;
    let nf = g.groupLanes[e * 2], nb = g.groupLanes[e * 2 + 1], nl = nf + nb;
    if (!nl) continue;
    const main = g.edgeCls[e] <= 5, two = nf > 0 && nb > 0;
    const band = (lw) => (nf && nb ? [-nb * lw, nf * lw] : [-nl * lw / 2, nl * lw / 2]);
    const lwMin = main ? 2.6 : two ? 2.0 : 2.1, half = g.edgeW[e] / 2 - 0.3;
    // the lanes in [flo, fhi]: moved (sh), narrower if they must (lw); null if they do not fit. The static
    // obstacles count while useS; a side of parked cars, if useR / useL
    let useS = sR || sL;
    const fit = (useR, useL) => {
      let lw = g.edgeLaneW[e], [lo, hi] = band(lw);
      const fhi = Math.min(useR ? R[e] - PARK_CLEAR : Math.max(hi, half), useS && sR ? Rs[e] - STATIC_CLEAR : 1e9);
      const flo = Math.max(useL ? L[e] + PARK_CLEAR : Math.min(lo, -half), useS && sL ? Ls[e] + STATIC_CLEAR : -1e9);
      if (fhi - flo >= hi - lo) return { lw, sh: hi > fhi ? fhi - hi : lo < flo ? flo - lo : 0 };
      lw = (fhi - flo) / nl;
      if (lw < lwMin) return null;
      [lo, hi] = band(lw);
      return { lw, sh: (flo + fhi) / 2 - (lo + hi) / 2 };
    };
    // with the static obstacles first; where they leave no room for the lanes (a hedge the OSM axis runs along, a
    // lane between walls), the edge is laid out as without them: they never take a street in turns nor let a row
    // of parked cars go
    let f = null;
    for (let pass = useS ? 0 : 1; pass < 2 && !f; pass++) {
      if (pass === 1) { useS = false; if (!nR[e] && !nL[e]) break; }
      f = fit(nR[e] > 0, nL[e] > 0);
      while (!f && nl > (two ? 2 : 1)) {
        if (nf >= nb && nf > 1 || !nb) nf--; else nb--;
        nl = nf + nb;
        f = fit(nR[e] > 0, nL[e] > 0);
        if (f) { g.groupLanes[e * 2] = nf; g.groupLanes[e * 2 + 1] = nb; }
      }
      if (!f) { nf = g.groupLanes[e * 2]; nb = g.groupLanes[e * 2 + 1]; nl = nf + nb; }
      if (useS) continue;
      if (!f && nR[e] && nR[e] <= 2 && nR[e] < nL[e]) f = fit(false, true);
      if (!f && nL[e] && nL[e] <= 2 && nL[e] <= nR[e]) f = fit(true, false);
      if (!f && (nR[e] + nL[e]) <= 1) f = fit(false, false);
    }
    if (!f && !nR[e] && !nL[e]) continue;
    // the tightest bend of the edge (radius, m): the lanes of a hairpin are not moved (their offset curves fold there)
    let rMin = 1e9;
    for (let k = g.edgePt0[e]; k < g.edgePt0[e + 1]; k++) rMin = Math.min(rMin, g.ptV[k] * g.ptV[k] / A_LAT);
    if (rMin < 9) continue;
    if (f) {
      g.edgeLaneW[e] = f.lw;
      if (Math.abs(f.sh) > 0.02) { g.edgeShift[e] = f.sh; moved++; }
      continue;
    }
    if (main) continue;       // a main road keeps its lanes (cars standing in them are more likely misplaced)
    let useR = nR[e] > 0, useL = nL[e] > 0;          // (a side with one or two cars facing a row: let go)
    if (useR && useL) { if (nR[e] <= 2 && nR[e] < nL[e]) useR = false; else if (nL[e] <= 2 && nL[e] <= nR[e]) useL = false; }
    const flo = useL ? L[e] + PARK_CLEAR : -half, fhi = useR ? R[e] - PARK_CLEAR : half;
    if (two) {
      // a long way (a country lane, a whole street) with a few cars standing in it keeps its two lanes: taking it in
      // turns along hundreds of metres would hold the other way for minutes (those cars: graph.parkedInLanes)
      if (g.edgeLen[e] > NARROW_MAX) continue;
      // too narrow for two: one lane in the middle of the free part, for both ways in turn (traffic.js)
      g.groupLanes[e * 2] = g.groupLanes[e * 2 + 1] = 1;
      g.edgeNarrow[e] = 1; g.edgeLaneW[e] = clamp(fhi - flo, 2.1, 3.0); g.edgeShift[e] = (flo + fhi) / 2;
      narrow++;
    } else {
      g.edgeLaneW[e] = Math.max(2.0, (fhi - flo) / nl); g.edgeShift[e] = (flo + fhi) / 2;
      moved++;
    }
  }
  // the parked cars still standing in a lane of the traffic (most are cars that were driving or queuing when the
  // LiDAR and the ortho were flown): graph.parkedInLanes, for the map or a game to leave them out
  const inLanes = [];
  for (let i = 0; i < n; i++) {
    const e = pE[i];
    if (e < 0) continue;
    for (const d of [0, 1]) {
      const gid = e * 2 + d;
      if (!g.groupCars[gid]) continue;
      for (let l = 0; l < g.groupLanes[gid]; l++) {
        const c = d ? -g.laneOffset(gid, l) : g.laneOffset(gid, l);
        if (Math.abs(pLat[i] - c) < g.edgeLaneW[e] / 2 + pExt[i] - 0.35) { inLanes.push(i); break; }
      }
      if (inLanes[inLanes.length - 1] === i) break;
    }
  }
  g.parkedInLanes = Int32Array.from(inLanes);
  return [moved, narrow];
}

class SegIndex {
  constructor(cell) { this.cell = cell; this.tmp = []; }
  add(x0, z0, x1, z1, a, b) { this.tmp.push(Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1), a, b); }
  finish() {
    const T = this.tmp, C = this.cell, n = T.length / 6;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) { x0 = Math.min(x0, T[i * 6]); z0 = Math.min(z0, T[i * 6 + 1]); x1 = Math.max(x1, T[i * 6 + 2]); z1 = Math.max(z1, T[i * 6 + 3]); }
    if (!n) { x0 = z0 = 0; x1 = z1 = 1; }
    this.x0 = x0 - C; this.z0 = z0 - C;
    this.nx = Math.ceil((x1 - this.x0) / C) + 2; this.nz = Math.ceil((z1 - this.z0) / C) + 2;
    const cnt = new Uint32Array(this.nx * this.nz + 1);
    const each = (i, f) => {
      const a0 = Math.floor((T[i * 6] - this.x0) / C), a1 = Math.floor((T[i * 6 + 2] - this.x0) / C);
      const b0 = Math.floor((T[i * 6 + 1] - this.z0) / C), b1 = Math.floor((T[i * 6 + 3] - this.z0) / C);
      for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) f(b * this.nx + a);
    };
    for (let i = 0; i < n; i++) each(i, (c) => cnt[c + 1]++);
    for (let c = 0; c < this.nx * this.nz; c++) cnt[c + 1] += cnt[c];
    this.first = cnt;
    this.items = new Int32Array(cnt[this.nx * this.nz] * 2);
    const fill = cnt.slice(0, -1);
    for (let i = 0; i < n; i++) each(i, (c) => { const o = fill[c]++; this.items[o * 2] = T[i * 6 + 4]; this.items[o * 2 + 1] = T[i * 6 + 5]; });
    this.tmp = null;
  }
  query(x, z, r, f) {
    const C = this.cell;
    const a0 = Math.max(0, Math.floor((x - r - this.x0) / C)), a1 = Math.min(this.nx - 1, Math.floor((x + r - this.x0) / C));
    const b0 = Math.max(0, Math.floor((z - r - this.z0) / C)), b1 = Math.min(this.nz - 1, Math.floor((z + r - this.z0) / C));
    if (!this.first) { // not finished yet: linear (only used while building)
      const T = this.tmp;
      for (let i = 0; i < T.length; i += 6) if (T[i] <= x + r && T[i + 2] >= x - r && T[i + 1] <= z + r && T[i + 3] >= z - r) f(T[i + 4], T[i + 5]);
      return;
    }
    for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) {
      const c = b * this.nx + a;
      for (let o = this.first[c]; o < this.first[c + 1]; o++) f(this.items[o * 2], this.items[o * 2 + 1]);
    }
  }
}

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, pri) {
    const K = this.k, P = this.v; let i = K.length; K.push(key); P.push(pri);
    while (i > 0) { const p = (i - 1) >> 1; if (P[p] <= P[i]) break; [K[p], K[i]] = [K[i], K[p]]; [P[p], P[i]] = [P[i], P[p]]; i = p; }
  }
  pop() {
    const K = this.k, P = this.v, top = K[0], lk = K.pop(), lp = P.pop();
    if (K.length) {
      K[0] = lk; P[0] = lp; let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1; let m = i;
        if (l < K.length && P[l] < P[m]) m = l;
        if (r < K.length && P[r] < P[m]) m = r;
        if (m === i) break;
        [K[m], K[i]] = [K[i], K[m]]; [P[m], P[i]] = [P[i], P[m]]; i = m;
      }
    }
    return top;
  }
}
