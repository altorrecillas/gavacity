// Open the roads where a bridge crosses them.
//
// The map has no bridge decks yet: a road that in reality goes over another one (a motorway viaduct over an
// avenue, an avenue over the dual carriageway) is drawn on the ground, level with the road it crosses. Its
// surveyed guard rails, fences, parapets and median hedges then land ACROSS the other road and close it: nobody
// can walk or drive along Avinguda del Mar under the C-32, nor over the C-31 into Gavà Mar.
//
// openCrossings() finds every place where a road flagged as bridge or tunnel (or on another layer) crosses a
// road of a different level and cuts, in the wall pack, whatever runs across either carriageway there. Walls that
// run ALONG the road being opened (its own fences, the abutments at its sides) stay. Call it right after the
// packs load, before extractStatics() and before Streets is built, so that what you see and what you hit agree.
//
//   const cut = openCrossings(wpack, vpack);      // -> { crossings, zones, cut } (metres of wall removed in `metres`)
//
// It rewrites wallPack.arrays.{pts, walls, pm}; the vector pack is only read.

const EXTRA_ALONG = 7;       // m beyond half the crossing road's width, along the opened road (its barriers stand off the carriageway)
const EXTRA_SIDE = 6;        // m beyond half the opened road's width, to each side (sidewalks, shoulders, unreliable widths)
const JOIN_GAP = 30;         // m: two crossings on the same road closer than this are one opening (median of a dual carriageway)
const MIN_ANGLE_COS = 0.94;  // roads meeting at less than ~20° do not cross: they merge (slip roads)
const ACROSS_COS = 0.82;     // a wall is "across" the opened road when it makes more than ~35° with it
const MIN_PIECE = 0.3;       // m: shorter leftovers are dropped
const CELL = 48;

export function openCrossings(wallPack, vectorPack) {
  const res = { crossings: 0, zones: 0, cut: 0, metres: 0, where: [] };
  if (!wallPack || !wallPack.arrays || !vectorPack || !vectorPack.arrays || !vectorPack.arrays.roads) return res;
  const VP = vectorPack.arrays.pts, R = vectorPack.arrays.roads, nR = R.length / 10;
  const lifted = (i) => (R[i * 10 + 6] & 6) !== 0 || R[i * 10 + 8] !== 0;
  const width = (i) => Math.max(2.5, R[i * 10 + 3] / 100);

  // ---- 1. every road segment in a grid, to find what each lifted road crosses
  const grid = new Map();
  const cellsOf = (x0, z0, x1, z1, fn) => {
    const i0 = Math.floor(Math.min(x0, x1) / CELL), i1 = Math.floor(Math.max(x0, x1) / CELL), j0 = Math.floor(Math.min(z0, z1) / CELL), j1 = Math.floor(Math.max(z0, z1) / CELL);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) fn(i * 65536 + j);
  };
  const lift = [];
  for (let r = 0; r < nR; r++) {
    const s = R[r * 10], n = R[r * 10 + 1];
    if (n < 2) continue;
    if (lifted(r)) lift.push(r);
    for (let k = 0; k < n - 1; k++) {
      const o = (s + k) * 2;
      cellsOf(VP[o], VP[o + 1], VP[o + 2], VP[o + 3], (key) => { let l = grid.get(key); if (!l) grid.set(key, l = []); l.push(r, k); });
    }
  }
  if (!lift.length) return res;

  // ---- 2. crossings: a lifted road against a road of another level, well inside both segments
  const along = new Map();               // road -> [{ s, ext }]: where along it (arc length) something crosses, and how far to open
  const arc = (r, k, t) => {
    const s = R[r * 10]; let d = 0;
    for (let q = 0; q < k; q++) { const o = (s + q) * 2; d += Math.hypot(VP[o + 2] - VP[o], VP[o + 3] - VP[o + 1]); }
    const o = (s + k) * 2; return d + t * Math.hypot(VP[o + 2] - VP[o], VP[o + 3] - VP[o + 1]);
  };
  const seen = new Set();
  for (const a of lift) {
    const sa = R[a * 10], na = R[a * 10 + 1], la = R[a * 10 + 8];
    for (let k = 0; k < na - 1; k++) {
      const o = (sa + k) * 2, ax = VP[o], az = VP[o + 1], rx = VP[o + 2] - ax, rz = VP[o + 3] - az, l1 = Math.hypot(rx, rz);
      if (l1 < 1e-4) continue;
      cellsOf(ax, az, ax + rx, az + rz, (key) => {
        const l = grid.get(key); if (!l) return;
        for (let q = 0; q < l.length; q += 2) {
          const b = l[q], kb = l[q + 1];
          if (b === a) continue;
          if (lifted(b) && R[b * 10 + 8] === la) continue;                    // two pieces of the same deck
          const id = a < b || !lifted(b) ? a + ':' + k + ':' + b + ':' + kb : b + ':' + kb + ':' + a + ':' + k;
          if (seen.has(id)) continue;
          const p = (R[b * 10] + kb) * 2, bx = VP[p], bz = VP[p + 1], sx = VP[p + 2] - bx, sz = VP[p + 3] - bz, l2 = Math.hypot(sx, sz);
          if (l2 < 1e-4) continue;
          const den = rx * sz - rz * sx;
          if (Math.abs(den) < 1e-9) continue;
          if (Math.abs(rx * sx + rz * sz) > MIN_ANGLE_COS * l1 * l2) continue;  // they merge, they do not cross
          const t = ((bx - ax) * sz - (bz - az) * sx) / den, u = ((bx - ax) * rz - (bz - az) * rx) / den;
          // touching ends are joints between pieces of one road, not crossings (0,5 m of slack)
          if (t * l1 < 0.5 || (1 - t) * l1 < 0.5 || u * l2 < 0.5 || (1 - u) * l2 < 0.5) {
            const endA = (k === 0 && t * l1 < 0.5) || (k === na - 2 && (1 - t) * l1 < 0.5), nb = R[b * 10 + 1];
            const endB = (kb === 0 && u * l2 < 0.5) || (kb === nb - 2 && (1 - u) * l2 < 0.5);
            if (t < 0 || t > 1 || u < 0 || u > 1 || endA || endB) continue;
          }
          seen.add(id);
          res.crossings++;
          if (res.where.length < 400) res.where.push([ax + rx * t, az + rz * t]);
          const add = (r, s, ext) => { let L = along.get(r); if (!L) along.set(r, L = []); L.push({ s, ext }); };
          add(b, arc(b, kb, u), width(a) / 2 + EXTRA_ALONG);
          add(a, arc(a, k, t), width(b) / 2 + EXTRA_ALONG);
        }
      });
    }
  }
  if (!along.size) return res;

  // ---- 3. zones: oriented rectangles along each crossed road, joined when close
  const zones = [];                        // cx, cz, dx, dz, halfLength, halfWidth
  for (const [r, L] of along) {
    L.sort((p, q) => p.s - q.s);
    const iv = [];
    for (const c of L) {
      const a0 = c.s - c.ext, a1 = c.s + c.ext, last = iv[iv.length - 1];
      if (last && a0 - last[1] < JOIN_GAP) last[1] = Math.max(last[1], a1); else iv.push([a0, a1]);
    }
    const s = R[r * 10], n = R[r * 10 + 1], hw = width(r) / 2 + EXTRA_SIDE;
    let d = 0;
    for (let k = 0; k < n - 1; k++) {
      const o = (s + k) * 2, dx = VP[o + 2] - VP[o], dz = VP[o + 3] - VP[o + 1], len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      const lo = k === 0 ? -1e9 : d, hi = k === n - 2 ? 1e9 : d + len;       // the end pieces carry what spills past the ends
      for (const [a0, a1] of iv) {
        const b0 = Math.max(a0, lo), b1 = Math.min(a1, hi);
        if (b1 - b0 < 0.05) continue;
        const m = (b0 + b1) / 2 - d, ux = dx / len, uz = dz / len;
        zones.push(VP[o] + ux * m, VP[o + 1] + uz * m, ux, uz, (b1 - b0) / 2, hw);
      }
      d += len;
    }
  }
  res.zones = zones.length / 6;
  const zgrid = new Map();
  for (let z = 0; z < zones.length; z += 6) {
    const ex = Math.abs(zones[z + 2]) * zones[z + 4] + Math.abs(zones[z + 3]) * zones[z + 5], ez = Math.abs(zones[z + 3]) * zones[z + 4] + Math.abs(zones[z + 2]) * zones[z + 5];
    cellsOf(zones[z] - ex, zones[z + 1] - ez, zones[z] + ex, zones[z + 1] + ez, (key) => { let l = zgrid.get(key); if (!l) zgrid.set(key, l = []); l.push(z); });
  }

  // ---- 4. cut the walls: every segment loses the parts that lie across an opened road
  const P = wallPack.arrays.pts, W = wallPack.arrays.walls, PM = wallPack.arrays.pm || null;
  const oP = [], oW = [], oM = [];
  const cand = new Set(), cuts = [];
  for (let i = 0; i < W.length / 4; i++) {
    const s = W[i * 4], n = W[i * 4 + 1], kind = W[i * 4 + 2], fl = W[i * 4 + 3];
    let run = 0, start = oP.length / 4;
    const point = (x, z, h, aux, pm) => { oP.push(x, z, h, aux); if (PM) oM.push(pm); run++; };
    const close = () => { if (run >= 2) oW.push(start, run, kind, fl); else { oP.length = start * 4; if (PM) oM.length = start; } run = 0; start = oP.length / 4; };
    for (let k = 0; k < n - 1; k++) {
      const a = (s + k) * 4, b = a + 4, ax = P[a], az = P[a + 1], dx = P[b] - ax, dz = P[b + 1] - az, len = Math.hypot(dx, dz);
      const pm = PM ? PM[s + k] : 0;
      cuts.length = 0;
      if (len > 1e-4) {
        cand.clear();
        cellsOf(ax, az, P[b], P[b + 1], (key) => { const l = zgrid.get(key); if (l) for (const z of l) cand.add(z); });
        for (const z of cand) {
          const ux = zones[z + 2], uz = zones[z + 3];
          if (Math.abs(dx * ux + dz * uz) > ACROSS_COS * len) continue;         // runs along the road: it stays
          // the segment in the zone's own axes (along, side), clipped to the rectangle
          const px = ax - zones[z], pz = az - zones[z + 1];
          const a0 = px * ux + pz * uz, a1 = dx * ux + dz * uz, s0 = -px * uz + pz * ux, s1 = -dx * uz + dz * ux;
          let t0 = 0, t1 = 1;
          const slab = (p, d, h) => {
            if (Math.abs(d) < 1e-9) { if (Math.abs(p) > h) t1 = -1; return; }
            let u0 = (-h - p) / d, u1 = (h - p) / d; if (u0 > u1) { const q = u0; u0 = u1; u1 = q; }
            if (u0 > t0) t0 = u0; if (u1 < t1) t1 = u1;
          };
          slab(a0, a1, zones[z + 4]); slab(s0, s1, zones[z + 5]);
          if (t1 - t0 > 1e-6) cuts.push([t0, t1]);
        }
      }
      if (!cuts.length) {                                                       // untouched
        if (!run) point(ax, az, P[a + 2], P[a + 3], pm);
        point(P[b], P[b + 1], P[b + 2], P[b + 3], PM ? PM[s + k + 1] : 0);
        if (PM) oM[oM.length - 2] = pm;
        continue;
      }
      cuts.sort((p, q) => p[0] - q[0]);
      res.cut++;
      const at = (t) => [ax + dx * t, az + dz * t, P[a + 2] + (P[b + 2] - P[a + 2]) * t, P[a + 3] + (P[b + 3] - P[a + 3]) * t];
      let from = 0;
      const keep = (t0, t1) => {                                                // a piece of this segment that stays
        if ((t1 - t0) * len < MIN_PIECE) { if (t0 > 0) close(); return; }
        if (t0 > 0 || !run) { close(); const q = at(t0); point(q[0], q[1], q[2], q[3], pm); } else if (PM) oM[oM.length - 1] = pm;
        const q = t1 >= 1 ? [P[b], P[b + 1], P[b + 2], P[b + 3]] : at(t1);
        point(q[0], q[1], q[2], q[3], pm);
        if (t1 < 1) close();
      };
      for (const [c0, c1] of cuts) {
        if (c0 > from) keep(from, c0); else if (from === 0) close();
        res.metres += Math.max(0, c1 - Math.max(c0, from)) * len;
        if (c1 > from) from = c1;
      }
      if (from < 1) keep(from, 1); else close();
    }
    close();
  }
  if (!res.cut) return res;
  wallPack.arrays.pts = new Float32Array(oP);
  wallPack.arrays.walls = new Int32Array(oW);
  if (PM) wallPack.arrays.pm = new Uint32Array(oM);
  return res;
}
