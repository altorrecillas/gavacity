// What is solid in the map, for anything that moves through it (the walking / flying camera here, vehicles and
// characters in the games built on this map). Taken from the map packs before the engine consumes them:
//   segments  building walls (every ring of every footprint piece, with its base and top), walls, fences, railings,
//             guardrails, hedges
//   circles   tree trunks, lamp posts, traffic lights; and the small furniture (bollards, bins, sign posts)
//   boxes     parked cars, containers, bus shelters; benches
// Everything carries its vertical extent (absolute y0..y1), so a query can ask for what overlaps a height range:
// a car passes under an overhang, a person steps over a 30 cm kerb wall, the flying camera clears a fence.
// A global 8 m grid (CSR index) answers «what is near this point» without walking the map; a second grid over the
// building pieces answers «am I over / inside a building, and how high is it».
//
// Map plane: x east, z south, y up. A heading h points at (cos h, sin h).
//
//   const statics = extractStatics({ bpack, wpack, cpack, ppack, tpack, vpack, spack }, heightAt);   // before
//       Buildings.init() / Streets.init(): they take the pack arrays
//   statics.move(from, to, radius, yLo, yHi)      slide a circle (a person, the camera) through the map
//   statics.blocked(ax, az, bx, bz, yLo, yHi)     line of sight
//   statics.sweep(ax, az, bx, bz, yLo, yHi)       first hit along a segment, 0..1 (1 = clear)
//   statics.roofAt(x, z, y)                       top of the building under / around the point
//   contacts(statics, x, z, fx, fz, hl, hw, yLo, yHi)   an oriented box (a vehicle) against the map
//   statics.setParkedSolid(list, solid)           parked cars (indices into cars.bin) that stop nothing while hidden
//       (world/cars.js setHidden: a game with traffic hides the ones in a lane, roadGraph.parkedInLanes)
// world/ground.js gives the height and kind of the ground (road, sidewalk, platform, open ground).

const CELL = 8, PCELL = 16;
const SEGN = 8, CIRN = 6, BOXN = 9;
export const SEG = { BUILDING: 0, WALL: 1, FENCE: 2, RAIL: 3, HEDGE: 4, BARRIER: 5 };
export const CIR = { TREE: 0, POLE: 1, SMALL: 2 };                 // SMALL: bollards, bins, sign posts (a car may run them over)
export const BOX = { CAR: 0, CONTAINER: 1, SHELTER: 2, SMALL: 3 }; // SMALL: benches
const WALL_KIND = [SEG.WALL, SEG.WALL, SEG.WALL, SEG.FENCE, SEG.RAIL, SEG.RAIL, SEG.HEDGE, SEG.WALL];   // wall, tapia, retaining, fence, railing, guardrail, hedge, jersey
export const TRUNK = [0.26, 0.22, 0.30, 0.24, 0.24, 0.16, 0.22, 0, 0.28];    // per species; 0 = nothing that stops anyone (shrub)
const CAR_W = [1.70, 1.79, 1.81, 1.84, 1.85];
// furniture: [radius, height] for posts, [length, width, height] for boxes
export const POLE = { lamp_pole: [0.11, 8], lamp_rambla: [0.10, 5], tl_veh: [0.09, 3.4], tl_arm: [0.12, 6], bus_totem: [0.2, 2.6] };
export const SMALL = { bollard: [0.09, 0.9], bin: [0.24, 1.0], tl_ped: [0.07, 2.6], tl_box: [0.2, 1.3], sign: [0.05, 2.6], bus_pole: [0.05, 2.6], name_post: [0.05, 2.8] };
const PBOX = { container: [1.3, 1.05, 1.45, BOX.CONTAINER], bench: [1.7, 0.55, 0.8, BOX.SMALL] };
const SHELTER = [4.2, 1.5, 2.6, BOX.SHELTER];

export function extractStatics({ bpack, wpack, cpack, ppack, tpack, vpack, spack }, heightAt = () => 0) {
  const seg = [], cir = [], box = [];
  // ---- buildings: every ring of every piece; pieces are kept for the inside / roof test
  const pieces = [], polyV = [];                 // pieces: ring vertex start, vertex count per ring…, base, top
  {
    const a = bpack.arrays, pf = a.pf, pi = a.pi, rings = a.rings, verts = a.verts, n = pf.length / 10;
    for (let i = 0; i < n; i++) {
      const ax = pf[i * 10], az = pf[i * 10 + 1], top = pf[i * 10 + 3], ridge = pf[i * 10 + 7], gref = pf[i * 10 + 8];
      if (top - pf[i * 10 + 2] < 0.6) continue;
      // a piece that starts near the ground is solid down into it (on a slope its base sits above the low side);
      // one that starts higher (an upper volume, an overhang) can be passed under
      const base = pf[i * 10 + 2] <= gref + 2.2 ? Math.min(pf[i * 10 + 2], gref) - 4 : pf[i * 10 + 2];
      const r0 = pi[i * 4], rc = pi[i * 4 + 1];
      const roof = top + Math.max(0, ridge);
      const piece = { v0: polyV.length / 2, rings: [], base, top: roof, x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
      for (let r = r0; r < r0 + rc; r++) {
        const vs = rings[r * 3], cnt = rings[r * 3 + 1], sc = rings[r * 3 + 2] ? 0.1 : 0.01;
        if (cnt < 3) continue;
        piece.rings.push(cnt);
        for (let k = 0; k < cnt; k++) {
          const x0 = ax + verts[(vs + k) * 2] * sc, z0 = az + verts[(vs + k) * 2 + 1] * sc;
          polyV.push(x0, z0);
          if (r === r0) { piece.x0 = Math.min(piece.x0, x0); piece.x1 = Math.max(piece.x1, x0); piece.z0 = Math.min(piece.z0, z0); piece.z1 = Math.max(piece.z1, z0); }
          const k2 = (k + 1) % cnt;
          const x1 = ax + verts[(vs + k2) * 2] * sc, z1 = az + verts[(vs + k2) * 2 + 1] * sc;
          if (Math.abs(x1 - x0) + Math.abs(z1 - z0) < 0.05) continue;
          seg.push(x0, z0, x1, z1, SEG.BUILDING, top - base, base, roof);        // solid up to the ridge, like roofAt()
        }
      }
      if (piece.rings.length) pieces.push(piece);
    }
  }
  // ---- walls and fences: the foot is the lower ground of the two sides (a retaining wall stands on its low side)
  if (wpack && wpack.arrays) {
    const P = wpack.arrays.pts, W = wpack.arrays.walls;
    for (let i = 0; i < W.length / 4; i++) {
      const s = W[i * 4], n = W[i * 4 + 1], kind = W[i * 4 + 2];
      for (let k = 0; k < n - 1; k++) {
        const o = (s + k) * 4, p = o + 4;
        const h = Math.max(P[o + 2], P[p + 2]);
        if (h < 0.2) continue;
        const mx = (P[o] + P[p]) / 2, mz = (P[o + 1] + P[p + 1]) / 2, dx = P[p] - P[o], dz = P[p + 1] - P[o + 1], l = Math.hypot(dx, dz) || 1;
        const nx = -dz / l * 0.7, nz = dx / l * 0.7;
        const y0 = Math.min(heightAt(mx + nx, mz + nz), heightAt(mx - nx, mz - nz));
        seg.push(P[o], P[o + 1], P[p], P[p + 1], WALL_KIND[kind] ?? SEG.WALL, h, y0, y0 + h);
      }
    }
  }
  // ---- trees: the trunk, up to where the crown starts
  {
    const D = tpack.arrays.trees, st = tpack.meta.stride;
    for (let o = 0; o < D.length; o += st) {
      const r = TRUNK[D[o + 4] | 0];
      if (!(r > 0) || D[o + 3] < 2.5) continue;
      const y = heightAt(D[o], D[o + 1]);
      cir.push(D[o], D[o + 1], r, CIR.TREE, y, y + Math.max(2, D[o + 3] * 0.45));
    }
  }
  // ---- street furniture
  {
    const D = ppack.arrays.props, st = ppack.meta.stride, types = ppack.meta.types;
    for (let o = 0; o < D.length; o += st) {
      const t = types[D[o + 3] | 0], x = D[o], z = D[o + 1];
      const pole = POLE[t], small = SMALL[t], bx = PBOX[t] || (t && t.startsWith('bus_shelter') ? SHELTER : null);
      if (!pole && !small && !bx) continue;
      const y = heightAt(x, z) + (D[o + 5] || 0);
      if (pole) cir.push(x, z, pole[0], CIR.POLE, y, y + pole[1]);
      else if (small) cir.push(x, z, small[0], CIR.SMALL, y, y + small[1]);
      else box.push(x, z, Math.cos(D[o + 2]), Math.sin(D[o + 2]), bx[0] / 2, bx[1] / 2, bx[3], y, y + bx[2]);
    }
  }
  // ---- parked cars (the last boxes, in pack order: setParkedSolid)
  const parkedFirst = box.length / BOXN;
  {
    const D = cpack.arrays.cars, st = cpack.meta.stride;
    for (let o = 0; o < D.length; o += st) {
      const y = heightAt(D[o], D[o + 1]);
      box.push(D[o], D[o + 1], Math.cos(D[o + 2]), Math.sin(D[o + 2]), (D[o + 5] || 4.3) / 2, (CAR_W[D[o + 3] | 0] || 1.8) / 2, BOX.CAR, y, y + (D[o + 6] || 1.5));
    }
  }
  const statics = new Statics(new Float32Array(seg), new Float32Array(cir), new Float32Array(box));
  statics.parkedFirst = parkedFirst; statics.parkedN = statics.nBox - parkedFirst;
  statics._pieces(pieces, new Float32Array(polyV));
  // the road network and the sidewalks, copied: the engine frees its packs once the street geometry is built
  if (vpack && vpack.arrays) statics.roads = { pts: vpack.arrays.pts.slice(), roads: vpack.arrays.roads.slice(), names: vpack.meta.names, classes: vpack.meta.roadClasses };
  if (spack && spack.arrays) statics.sidewalks = { tris: spack.arrays.tris.slice(), kind: spack.arrays.kind ? spack.arrays.kind.slice() : null,
    first: spack.arrays.chunkFirst.slice(), count: spack.arrays.chunkCount.slice(), chunk: spack.meta.chunk };
  return statics;
}

export class Statics {
  constructor(seg, cir, box) {
    this.seg = seg; this.cir = cir; this.box = box;
    this.nSeg = seg.length / SEGN; this.nCir = cir.length / CIRN; this.nBox = box.length / BOXN;
    this.SEGN = SEGN; this.CIRN = CIRN; this.BOXN = BOXN;
    this.extra = [];              // added at run time (a game's track barriers): { x0, z0, x1, z1, kind, y0, y1 }
    this._build();
    this._stamp = new Uint32Array(this.nSeg + this.nCir + this.nBox); this._tick = 0;
    this.out = { seg: [], cir: [], box: [] };
    this.nPiece = 0;
  }

  _build() {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    const S = this.seg, C = this.cir, B = this.box;
    for (let i = 0; i < S.length; i += SEGN) { x0 = Math.min(x0, S[i], S[i + 2]); x1 = Math.max(x1, S[i], S[i + 2]); z0 = Math.min(z0, S[i + 1], S[i + 3]); z1 = Math.max(z1, S[i + 1], S[i + 3]); }
    for (let i = 0; i < C.length; i += CIRN) { x0 = Math.min(x0, C[i]); x1 = Math.max(x1, C[i]); z0 = Math.min(z0, C[i + 1]); z1 = Math.max(z1, C[i + 1]); }
    for (let i = 0; i < B.length; i += BOXN) { x0 = Math.min(x0, B[i]); x1 = Math.max(x1, B[i]); z0 = Math.min(z0, B[i + 1]); z1 = Math.max(z1, B[i + 1]); }
    if (!(x1 >= x0)) { x0 = z0 = 0; x1 = z1 = 1; }
    this.x0 = x0 - CELL; this.z0 = z0 - CELL;
    this.nx = Math.ceil((x1 - this.x0) / CELL) + 2; this.nz = Math.ceil((z1 - this.z0) / CELL) + 2;
    const cells = this.nx * this.nz, cnt = new Uint32Array(cells + 1);
    // two passes: count, then place. An item goes in every cell its box touches.
    const each = (fn) => {
      for (let i = 0; i < this.nSeg; i++) { const o = i * SEGN; this._cellsOf(Math.min(S[o], S[o + 2]), Math.min(S[o + 1], S[o + 3]), Math.max(S[o], S[o + 2]), Math.max(S[o + 1], S[o + 3]), fn, i); }
      for (let i = 0; i < this.nCir; i++) { const o = i * CIRN, r = C[o + 2]; this._cellsOf(C[o] - r, C[o + 1] - r, C[o] + r, C[o + 1] + r, fn, this.nSeg + i); }
      for (let i = 0; i < this.nBox; i++) { const o = i * BOXN, r = Math.hypot(B[o + 4], B[o + 5]); this._cellsOf(B[o] - r, B[o + 1] - r, B[o] + r, B[o + 1] + r, fn, this.nSeg + this.nCir + i); }
    };
    each((c) => { cnt[c + 1]++; });
    for (let i = 0; i < cells; i++) cnt[i + 1] += cnt[i];
    const items = new Uint32Array(cnt[cells]), fill = cnt.slice(0, cells);
    each((c, id) => { items[fill[c]++] = id; });
    this.start = cnt; this.items = items;
  }
  _cellsOf(ax, az, bx, bz, fn, id) {
    const i0 = Math.max(0, Math.floor((ax - this.x0) / CELL)), i1 = Math.min(this.nx - 1, Math.floor((bx - this.x0) / CELL));
    const j0 = Math.max(0, Math.floor((az - this.z0) / CELL)), j1 = Math.min(this.nz - 1, Math.floor((bz - this.z0) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(j * this.nx + i, id);
  }
  // building pieces in their own, coarser grid: [v0, nRings, base, top] + ring sizes, for roofAt()
  _pieces(pieces, polyV) {
    this.polyV = polyV; this.nPiece = pieces.length;
    const P = this.piece = new Float32Array(pieces.length * 4), R = [];
    this.pieceRing = new Uint32Array(pieces.length + 1);
    this.pnx = Math.ceil(this.nx * CELL / PCELL) + 1; this.pnz = Math.ceil(this.nz * CELL / PCELL) + 1;
    const cells = this.pnx * this.pnz, cnt = new Uint32Array(cells + 1);
    const span = (p) => [Math.max(0, Math.floor((p.x0 - this.x0) / PCELL)), Math.min(this.pnx - 1, Math.floor((p.x1 - this.x0) / PCELL)), Math.max(0, Math.floor((p.z0 - this.z0) / PCELL)), Math.min(this.pnz - 1, Math.floor((p.z1 - this.z0) / PCELL))];
    pieces.forEach((p, i) => {
      P[i * 4] = p.v0; P[i * 4 + 1] = p.rings.length; P[i * 4 + 2] = p.base; P[i * 4 + 3] = p.top;
      this.pieceRing[i] = R.length; for (const c of p.rings) R.push(c);
      const [i0, i1, j0, j1] = span(p);
      for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) cnt[j * this.pnx + k + 1]++;
    });
    this.pieceRing[pieces.length] = R.length; this.ringN = new Uint32Array(R);
    for (let i = 0; i < cells; i++) cnt[i + 1] += cnt[i];
    const items = new Uint32Array(cnt[cells]), fill = cnt.slice(0, cells);
    pieces.forEach((p, i) => { const [i0, i1, j0, j1] = span(p); for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) items[fill[j * this.pnx + k]++] = i; });
    this.pstart = cnt; this.pitems = items;
  }

  // parked cars (indices into the cars pack) that stop nothing (solid = false) or again stop what they did: their
  // boxes keep their place, with the top under the bottom (no height range overlaps them)
  setParkedSolid(list, solid) {
    if (!list || this.parkedFirst === undefined) return;
    const B = this.box, N = this.BOXN;
    if (!this._parkedTop) this._parkedTop = new Float32Array(this.parkedN).fill(NaN);
    for (const i of list) {
      if (!(i >= 0 && i < this.parkedN)) continue;
      const o = (this.parkedFirst + i) * N + 8;
      if (!solid && this._parkedTop[i] !== this._parkedTop[i]) { this._parkedTop[i] = B[o]; B[o] = -1e9; }
      else if (solid && this._parkedTop[i] === this._parkedTop[i]) { B[o] = this._parkedTop[i]; this._parkedTop[i] = NaN; }
    }
  }
  // what lies in the square of side 2r around (x, z): indices in this.out.seg / cir / box (reused between calls)
  query(x, z, r) {
    const out = this.out; out.seg.length = 0; out.cir.length = 0; out.box.length = 0;
    const tick = ++this._tick, st = this._stamp;
    const i0 = Math.max(0, Math.floor((x - r - this.x0) / CELL)), i1 = Math.min(this.nx - 1, Math.floor((x + r - this.x0) / CELL));
    const j0 = Math.max(0, Math.floor((z - r - this.z0) / CELL)), j1 = Math.min(this.nz - 1, Math.floor((z + r - this.z0) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = j * this.nx + i;
      for (let k = this.start[c]; k < this.start[c + 1]; k++) {
        const id = this.items[k];
        if (st[id] === tick) continue;
        st[id] = tick;
        if (id < this.nSeg) out.seg.push(id);
        else if (id < this.nSeg + this.nCir) out.cir.push(id - this.nSeg);
        else out.box.push(id - this.nSeg - this.nCir);
      }
    }
    return out;
  }

  // the top of the highest building piece whose footprint holds (x, z) and whose base is not above y; -Infinity
  // when the point is over open ground (courtyards count as open: holes are honoured)
  roofAt(x, z, y = Infinity) {
    if (!this.nPiece) return -Infinity;
    const ci = Math.floor((x - this.x0) / PCELL), cj = Math.floor((z - this.z0) / PCELL);
    if (ci < 0 || cj < 0 || ci >= this.pnx || cj >= this.pnz) return -Infinity;
    const c = cj * this.pnx + ci, P = this.piece, V = this.polyV;
    let best = -Infinity;
    for (let k = this.pstart[c]; k < this.pstart[c + 1]; k++) {
      const i = this.pitems[k], top = P[i * 4 + 3];
      if (top <= best || P[i * 4 + 2] > y) continue;
      let v = P[i * 4], inside = false;
      for (let r = this.pieceRing[i]; r < this.pieceRing[i + 1]; r++) {       // even-odd over the outer ring and the holes
        const n = this.ringN[r];
        for (let a = 0, b = n - 1; a < n; b = a++) {
          const ax = V[(v + a) * 2], az = V[(v + a) * 2 + 1], bx = V[(v + b) * 2], bz = V[(v + b) * 2 + 1];
          if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside;
        }
        v += n;
      }
      if (inside) best = top;
    }
    return best;
  }

  // first hit of the segment a→b with anything overlapping the heights yLo..yHi: 0..1 along it, 1 = clear.
  // small = false leaves out bollards, bins, sign posts and benches; omit = bit mask of circle kinds to see through
  // (1 << CIR.TREE | 1 << CIR.POLE: trees and lamp posts stop nothing for this query; same in contacts() below).
  sweep(ax, az, bx, bz, yLo = -Infinity, yHi = Infinity, small = true, omit = 0) {
    const dx = bx - ax, dz = bz - az;
    const q = this.query((ax + bx) / 2, (az + bz) / 2, Math.max(Math.abs(dx), Math.abs(dz)) / 2 + 1);
    const S = this.seg, C = this.cir, B = this.box;
    let best = 1;
    const hitSeg = (cx, cz, ex, ez) => {
      const sx = ex - cx, sz = ez - cz, den = dx * sz - dz * sx;
      if (Math.abs(den) < 1e-12) return;
      const t = ((cx - ax) * sz - (cz - az) * sx) / den, u = ((cx - ax) * dz - (cz - az) * dx) / den;
      if (t >= 0 && t < best && u >= 0 && u <= 1) best = t;
    };
    for (const i of q.seg) { const o = i * SEGN; if (S[o + 6] < yHi && S[o + 7] > yLo) hitSeg(S[o], S[o + 1], S[o + 2], S[o + 3]); }
    const l2 = dx * dx + dz * dz || 1e-12;
    for (const i of q.cir) {
      const o = i * CIRN;
      if (C[o + 4] >= yHi || C[o + 5] <= yLo || (!small && C[o + 3] === CIR.SMALL) || (omit >> C[o + 3]) & 1) continue;
      const fx = ax - C[o], fz = az - C[o + 1], r = C[o + 2];
      const b = fx * dx + fz * dz, c = fx * fx + fz * fz - r * r, disc = b * b - l2 * c;
      if (disc < 0) continue;
      const t = (-b - Math.sqrt(disc)) / l2;
      if (t >= 0 && t < best) best = t;
    }
    for (const i of q.box) {
      const o = i * BOXN;
      if (B[o + 7] >= yHi || B[o + 8] <= yLo || (!small && B[o + 6] === BOX.SMALL)) continue;
      const fx = B[o + 2], fz = B[o + 3], hl = B[o + 4], hw = B[o + 5];
      const px = [hl, hl, -hl, -hl], pz = [hw, -hw, -hw, hw];
      for (let k = 0; k < 4; k++) {
        const k2 = (k + 1) & 3;
        hitSeg(B[o] + px[k] * fx - pz[k] * fz, B[o + 1] + px[k] * fz + pz[k] * fx, B[o] + px[k2] * fx - pz[k2] * fz, B[o + 1] + px[k2] * fz + pz[k2] * fx);
      }
    }
    for (const e of this.extra) if ((e.y0 ?? -Infinity) < yHi && (e.y1 ?? Infinity) > yLo) hitSeg(e.x0, e.z0, e.x1, e.z1);
    return best;
  }
  // is there something solid between two points? (line of sight: a chase camera, an AI)
  blocked(ax, az, bx, bz, yLo = -Infinity, yHi = Infinity, omit = 0) { return this.sweep(ax, az, bx, bz, yLo, yHi, false, omit) < 1; }

  // push a circle of radius r at `p` ({x, z}, changed in place) out of whatever it overlaps in yLo..yHi.
  // Returns true when it touched something.
  pushOut(p, r, yLo = -Infinity, yHi = Infinity, small = true) {
    const S = this.seg, C = this.cir, B = this.box;
    let touched = false;
    for (let it = 0; it < 4; it++) {
      const q = this.query(p.x, p.z, r + 0.05);
      let moved = false;
      const fromSeg = (ax, az, bx, bz) => {
        const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez || 1e-12;
        const t = Math.max(0, Math.min(1, ((p.x - ax) * ex + (p.z - az) * ez) / l2));
        let nx = p.x - ax - ex * t, nz = p.z - az - ez * t;
        const d2 = nx * nx + nz * nz;
        if (d2 >= r * r) return;
        let d = Math.sqrt(d2);
        if (d < 1e-6) { const l = Math.sqrt(l2); nx = -ez / l; nz = ex / l; d = 0; } else { nx /= d; nz /= d; }
        p.x += nx * (r - d); p.z += nz * (r - d); moved = true;
      };
      for (const i of q.seg) { const o = i * SEGN; if (S[o + 6] < yHi && S[o + 7] > yLo) fromSeg(S[o], S[o + 1], S[o + 2], S[o + 3]); }
      for (const i of q.cir) {
        const o = i * CIRN;
        if (C[o + 4] >= yHi || C[o + 5] <= yLo || (!small && C[o + 3] === CIR.SMALL)) continue;
        let nx = p.x - C[o], nz = p.z - C[o + 1];
        const rr = r + C[o + 2], d2 = nx * nx + nz * nz;
        if (d2 >= rr * rr) continue;
        let d = Math.sqrt(d2);
        if (d < 1e-6) { nx = 1; nz = 0; d = 0; } else { nx /= d; nz /= d; }
        p.x += nx * (rr - d); p.z += nz * (rr - d); moved = true;
      }
      for (const i of q.box) {
        const o = i * BOXN;
        if (B[o + 7] >= yHi || B[o + 8] <= yLo || (!small && B[o + 6] === BOX.SMALL)) continue;
        const fx = B[o + 2], fz = B[o + 3], hl = B[o + 4], hw = B[o + 5];
        const u = (p.x - B[o]) * fx + (p.z - B[o + 1]) * fz, v = -(p.x - B[o]) * fz + (p.z - B[o + 1]) * fx;
        const qu = Math.max(-hl, Math.min(hl, u)), qv = Math.max(-hw, Math.min(hw, v));
        let du = u - qu, dv = v - qv, depth;
        const d2 = du * du + dv * dv;
        if (d2 >= r * r) continue;
        if (d2 > 1e-10) { const d = Math.sqrt(d2); du /= d; dv /= d; depth = r - d; }
        else {                                    // the centre is inside the box: out through the nearest face
          const eu = hl - Math.abs(u), ev = hw - Math.abs(v);
          if (eu < ev) { du = u > 0 ? 1 : -1; dv = 0; depth = eu + r; } else { du = 0; dv = v > 0 ? 1 : -1; depth = ev + r; }
        }
        p.x += (du * fx - dv * fz) * depth; p.z += (du * fz + dv * fx) * depth; moved = true;
      }
      for (const e of this.extra) if ((e.y0 ?? -Infinity) < yHi && (e.y1 ?? Infinity) > yLo) fromSeg(e.x0, e.z0, e.x1, e.z1);
      if (!moved) break;
      touched = true;
    }
    return touched;
  }

  // move a circle from (fx, fz) towards `to` ({x, z}, changed in place to where it ends up): it stops at walls and
  // slides along them. Long moves (a fast flying camera) stop at the first thing in the way.
  move(fromX, fromZ, to, r, yLo = -Infinity, yHi = Infinity, small = true) {
    let dx = to.x - fromX, dz = to.z - fromZ, len = Math.hypot(dx, dz);
    if (len < 1e-9) return this.pushOut(to, r, yLo, yHi, small);
    let hit = false;
    if (len > 3) {
      const ex = dx / len * (len + r), ez = dz / len * (len + r);
      const t = this.sweep(fromX, fromZ, fromX + ex, fromZ + ez, yLo, yHi, small);
      if (t < 1) { const d = Math.max(0, t * (len + r) - r - 0.02); to.x = fromX + dx / len * d; to.z = fromZ + dz / len * d; hit = true; len = d; dx = to.x - fromX; dz = to.z - fromZ; }
      if (len > 3) return this.pushOut(to, r, yLo, yHi, small) || hit;
    }
    // short steps (never more than the radius at once), each pushed out of the walls: that is the slide
    const n = Math.max(1, Math.ceil(len / Math.min(0.2, r * 0.6)));
    _p.x = fromX; _p.z = fromZ;
    for (let i = 0; i < n; i++) {
      const sx = _p.x, sz = _p.z;
      _p.x += dx / n; _p.z += dz / n;
      if (!this.pushOut(_p, r, yLo, yHi, small)) continue;
      hit = true;
      // in a corner, being pushed out of one wall can push across another: never accept a step that crosses anything
      if (this.sweep(sx, sz, _p.x, _p.z, yLo, yHi, small) < 1) { _p.x = sx; _p.z = sz; break; }
    }
    to.x = _p.x; to.z = _p.z;
    return hit;
  }
}
const _p = { x: 0, z: 0 };

export function segSeg(ax, az, bx, bz, cx, cz, dx, dz) {
  const r1 = bx - ax, r2 = bz - az, s1 = dx - cx, s2 = dz - cz;
  const den = r1 * s2 - r2 * s1;
  if (Math.abs(den) < 1e-9) return false;
  const t = ((cx - ax) * s2 - (cz - az) * s1) / den, u = ((cx - ax) * r2 - (cz - az) * r1) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

// ---- contacts of an oriented box (a vehicle) with the map ---------------------------------------------------
// The box: centre (x, z), long axis (fx, fz) unit, half sizes hl (length) and hw (width). Each contact: a normal
// (nx, nz) that pushes the box out, a depth, a point (px, pz) and the kind of thing hit.
const MAXC = 32;
const _c = { n: 0, nx: new Float32Array(MAXC), nz: new Float32Array(MAXC), d: new Float32Array(MAXC), px: new Float32Array(MAXC), pz: new Float32Array(MAXC), kind: new Int8Array(MAXC) };
function push(nx, nz, d, px, pz, kind) {
  if (_c.n >= MAXC) return;
  const i = _c.n++;
  _c.nx[i] = nx; _c.nz[i] = nz; _c.d[i] = d; _c.px[i] = px; _c.pz[i] = pz; _c.kind[i] = kind;
}

// a segment against the box: clipped to the box (in its frame); the part inside is pushed out on the side the box
// centre is on
function segBox(ax, az, bx, bz, x, z, fx, fz, hl, hw, kind) {
  const au = (ax - x) * fx + (az - z) * fz, av = -(ax - x) * fz + (az - z) * fx;
  const bu = (bx - x) * fx + (bz - z) * fz, bv = -(bx - x) * fz + (bz - z) * fx;
  let t0 = 0, t1 = 1;
  const du = bu - au, dv = bv - av;
  const clip = (p, q) => {              // Liang-Barsky
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
    return true;
  };
  if (!clip(-du, au + hl) || !clip(du, hl - au) || !clip(-dv, av + hw) || !clip(dv, hw - av)) return;
  if (t1 - t0 < 1e-6) return;
  const len = Math.hypot(du, dv);
  if (len < 1e-6) return;
  let nu = -dv / len, nv = du / len;
  if (-(au * nu + av * nv) < 0) { nu = -nu; nv = -nv; }         // normal towards the box centre
  const cu = nu > 0 ? -hl : hl, cv = nv > 0 ? -hw : hw;           // the box corner deepest into the wall
  const depth = -((cu - au) * nu + (cv - av) * nv);
  if (depth <= 0) return;
  const tm = (t0 + t1) / 2, pu = au + du * tm, pv = av + dv * tm;
  push(nu * fx - nv * fz, nu * fz + nv * fx, Math.min(depth, 1.5), x + pu * fx - pv * fz, z + pu * fz + pv * fx, kind);
}

function cirBox(cx, cz, r, x, z, fx, fz, hl, hw, kind) {
  const u = (cx - x) * fx + (cz - z) * fz, v = -(cx - x) * fz + (cz - z) * fx;
  const qu = Math.max(-hl, Math.min(hl, u)), qv = Math.max(-hw, Math.min(hw, v));
  const du = u - qu, dv = v - qv, d2 = du * du + dv * dv;
  let nu, nv, depth;
  if (d2 > r * r) return;
  if (d2 > 1e-8) { const d = Math.sqrt(d2); nu = -du / d; nv = -dv / d; depth = r - d; }
  else {                                         // the post centre is inside: out through the nearest face
    const eu = hl - Math.abs(u), ev = hw - Math.abs(v);
    if (eu < ev) { nu = u > 0 ? -1 : 1; nv = 0; depth = eu + r; } else { nu = 0; nv = v > 0 ? -1 : 1; depth = ev + r; }
  }
  push(nu * fx - nv * fz, nu * fz + nv * fx, Math.min(depth, 1.2), x + qu * fx - qv * fz, z + qu * fz + qv * fx, kind);
}

// box against box (separating axes); the normal points from B to A
export function boxBox(ax, az, afx, afz, ahl, ahw, bx, bz, bfx, bfz, bhl, bhw, out) {
  const dx = ax - bx, dz = az - bz;
  let best = Infinity, bnx = 0, bnz = 0;
  for (let k = 0; k < 4; k++) {
    const nx = k === 0 ? afx : k === 1 ? -afz : k === 2 ? bfx : -bfz, nz = k === 0 ? afz : k === 1 ? afx : k === 2 ? bfz : bfx;
    const ra = ahl * Math.abs(afx * nx + afz * nz) + ahw * Math.abs(-afz * nx + afx * nz);
    const rb = bhl * Math.abs(bfx * nx + bfz * nz) + bhw * Math.abs(-bfz * nx + bfx * nz);
    const dist = dx * nx + dz * nz, pen = ra + rb - Math.abs(dist);
    if (pen <= 0) return false;
    if (pen < best) { best = pen; const s = dist >= 0 ? 1 : -1; bnx = nx * s; bnz = nz * s; }
  }
  // contact point: A's corner deepest into B, pulled towards B when it falls outside
  const cu = (afx * bnx + afz * bnz) > 0 ? -ahl : ahl, cv = (-afz * bnx + afx * bnz) > 0 ? -ahw : ahw;
  let px = ax + cu * afx - cv * afz, pz = az + cu * afz + cv * afx;
  const u = (px - bx) * bfx + (pz - bz) * bfz, v = -(px - bx) * bfz + (pz - bz) * bfx;
  const qu = Math.max(-bhl, Math.min(bhl, u)), qv = Math.max(-bhw, Math.min(bhw, v));
  px = (px + bx + qu * bfx - qv * bfz) / 2; pz = (pz + bz + qu * bfz + qv * bfx) / 2;
  out.nx = bnx; out.nz = bnz; out.d = best; out.px = px; out.pz = pz;
  return true;
}
const _bb = { nx: 0, nz: 0, d: 0, px: 0, pz: 0 };

// every contact of the box with what overlaps the heights yLo..yHi; returns the shared buffer
// { n, nx, nz, d, px, pz, kind }. kind: SEG.* for segments, 10 + CIR.* for posts and trees, 20 + BOX.* for boxes.
// small = false leaves out bollards, bins, sign posts and benches.
export function contacts(statics, x, z, fx, fz, hl, hw, yLo = -Infinity, yHi = Infinity, small = false, omit = 0) {
  _c.n = 0;
  const R = Math.hypot(hl, hw) + 0.5;
  const q = statics.query(x, z, R);
  const S = statics.seg, C = statics.cir, B = statics.box;
  for (const i of q.seg) { const o = i * SEGN; if (S[o + 6] < yHi && S[o + 7] > yLo) segBox(S[o], S[o + 1], S[o + 2], S[o + 3], x, z, fx, fz, hl, hw, S[o + 4]); }
  for (const i of q.cir) {
    const o = i * CIRN;
    if (C[o + 4] >= yHi || C[o + 5] <= yLo || (!small && C[o + 3] === CIR.SMALL) || (omit >> C[o + 3]) & 1) continue;
    cirBox(C[o], C[o + 1], C[o + 2], x, z, fx, fz, hl, hw, 10 + C[o + 3]);
  }
  for (const i of q.box) {
    const o = i * BOXN;
    if (B[o + 7] >= yHi || B[o + 8] <= yLo || (!small && B[o + 6] === BOX.SMALL)) continue;
    if (boxBox(x, z, fx, fz, hl, hw, B[o], B[o + 1], B[o + 2], B[o + 3], B[o + 4], B[o + 5], _bb)) push(_bb.nx, _bb.nz, Math.min(_bb.d, 1.2), _bb.px, _bb.pz, 20 + B[o + 6]);
  }
  for (const e of statics.extra) {
    if (Math.min(e.x0, e.x1) > x + R || Math.max(e.x0, e.x1) < x - R || Math.min(e.z0, e.z1) > z + R || Math.max(e.z0, e.z1) < z - R) continue;
    if ((e.y0 ?? -Infinity) < yHi && (e.y1 ?? Infinity) > yLo) segBox(e.x0, e.z0, e.x1, e.z1, x, z, fx, fz, hl, hw, e.kind ?? SEG.BARRIER);
  }
  return _c;
}
