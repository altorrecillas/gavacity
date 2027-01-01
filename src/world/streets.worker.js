// Builds street-level geometry per 256 m chunk: raised sidewalks, granite curbs,
// lane markings and zebra crossings, all draped on the terrain heightfield.
import { footHeight, footSideHeight, feetMap } from './heightfield.js';
let H = null;   // heightfield {x0,z0,step,nx,nz,h,feet}
let FEET = null; // retaining-wall cells split on the wall line (heightfield.js)
let SW = null;  // sidewalks pack arrays {tris, chunkFirst, chunkCount}, meta
let VEC = null; // vectors pack arrays + meta
let CH = null;  // chunk meta {size,x0,z0,nx,nz}
let chunkLists = null; // per chunk: curbs, roads, crossings indices
let OM = null;  // road markings measured on the 10 cm orthophoto {strokes: x0,z0,x1,z1,w,colour+fresh/2; tris; tcol; skipx}
let MK = null;  // extra painted lines {pts: x,z; lines: start,count,type} (tools/mapbuild step_cars)
let WL = null;  // walls pack arrays {pts: x,z,h,aux; walls: start,count,kind,flags|variant<<8} (tools/mapbuild step_walls)

const SIDEWALK_H = 0.14;

function hAt(ix, iz) {
  ix = ix < 0 ? 0 : ix >= H.nx ? H.nx - 1 : ix;
  iz = iz < 0 ? 0 : iz >= H.nz ? H.nz - 1 : iz;
  return H.h[iz * H.nx + ix];
}
function height(x, z) {
  const gx = (x - H.x0) / H.step, gz = (z - H.z0) / H.step;
  const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz;
  if (FEET) {
    const f = FEET.get(iz * H.nx + ix);
    if (f && ix >= 0 && ix < H.nx - 1) return footHeight(f, ix, iz, hAt, H.x0, H.z0, H.step, x, z);
  }
  const h00 = hAt(ix, iz), h10 = hAt(ix + 1, iz), h01 = hAt(ix, iz + 1), h11 = hAt(ix + 1, iz + 1);
  if (fx >= fz) return h00 + (h10 - h00) * fx + (h11 - h10) * fz;
  return h00 + (h11 - h01) * fx + (h01 - h00) * fz;
}

// flat slabs draped across a retaining wall's line (sidewalk / marking triangles): the side most of the triangle lies
// on (vertices, edge midpoints, centroid twice), +1 street, -1 terrace, 0 away from the walls
function footCell(x, z) {
  if (!FEET) return null;
  const ix = Math.floor((x - H.x0) / H.step), iz = Math.floor((z - H.z0) / H.step);
  if (ix < 0 || ix >= H.nx - 1) return null;
  const f = FEET.get(iz * H.nx + ix);
  return f ? { f, ix, iz } : null;
}
function triSide(ax, az, bx, bz, cx, cz) {
  if (!FEET) return 0;
  const gx = (ax + bx + cx) / 3, gz = (az + bz + cz) / 3;
  const S = [[ax, az], [bx, bz], [cx, cz], [(ax + bx) / 2, (az + bz) / 2], [(bx + cx) / 2, (bz + cz) / 2], [(cx + ax) / 2, (cz + az) / 2], [gx, gz], [gx, gz]];
  let v = 0, any = false;
  for (const [x, z] of S) {
    const q = footCell(x, z);
    if (!q) continue;
    any = true; v += q.f.lx * x + q.f.lz * z - q.f.c >= 0 ? 1 : -1;
  }
  return !any ? 0 : v < 0 ? -1 : 1;
}
function heightSide(x, z, side) {
  const q = side ? footCell(x, z) : null;
  return q ? footSideHeight(q.f, q.ix, q.iz, hAt, H.x0, H.z0, H.step, x, z, side > 0) : height(x, z);
}

class Buf {
  constructor() { this.p = []; this.n = []; this.u = []; this.c = []; this.t = []; this.i = []; this.v = 0; this.tint = null; }
  // tint: pavement colour gain from the orthophoto (bytes, 128 = 1.0), set per sidewalk triangle
  vert(x, y, z, nx, ny, nz, u, v, k) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.u.push(u, v); this.c.push(k);
    const t = this.tint; if (t) this.t.push(t[0], t[1], t[2]); else this.t.push(128, 128, 128);
    return this.v++;
  }
  out() {
    return { pos: new Float32Array(this.p), nrm: new Float32Array(this.n), uv: new Float32Array(this.u), kind: new Float32Array(this.c),
      tint: new Uint8Array(this.t), idx: this.v > 65535 ? new Uint32Array(this.i) : new Uint16Array(this.i) };
  }
}

// wall geometry: uv = (metres along, world y), wv = (metres above the wall base, wall height), kind = part*4096 + type*256 + variant
class WBuf {
  constructor() { this.p = []; this.n = []; this.u = []; this.w = []; this.c = []; this.m = []; this.i = []; this.v = 0; this.pm = 0; }
  // pm: the facade sheet's yard wall for this segment (walls pack 'pm': rgb | code << 24), set before emitting it
  vert(x, y, z, nx, ny, nz, u, a, hh, k) {
    const pm = this.pm;
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.u.push(u, y); this.w.push(a, hh); this.c.push(k);
    this.m.push(pm & 255, (pm >>> 8) & 255, (pm >>> 16) & 255, pm >>> 24);
    return this.v++;
  }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  out() {
    return { pos: new Float32Array(this.p), nrm: new Float32Array(this.n), uv: new Float32Array(this.u), wv: new Float32Array(this.w), kind: new Float32Array(this.c),
      wc: new Uint8Array(this.m), idx: this.v > 65535 ? new Uint32Array(this.i) : new Uint16Array(this.i) };
  }
}

function chunkOf(x, z) {
  const i = Math.min(CH.nx - 1, Math.max(0, Math.floor((x - CH.x0) / CH.size)));
  const j = Math.min(CH.nz - 1, Math.max(0, Math.floor((z - CH.z0) / CH.size)));
  return j * CH.nx + i;
}

function index() {
  // assign polylines to chunks by their segments' midpoints (a line may span several chunks)
  const n = CH.nx * CH.nz;
  chunkLists = Array.from({ length: n }, () => ({ curbs: [], roads: [], cross: [] }));
  const P = VEC.arrays.pts;
  const addSegs = (list, key, s, cnt, id) => {
    let last = -1;
    for (let k = 0; k < cnt - 1; k++) {
      const x = (P[(s + k) * 2] + P[(s + k + 1) * 2]) / 2, z = (P[(s + k) * 2 + 1] + P[(s + k + 1) * 2 + 1]) / 2;
      const c = chunkOf(x, z);
      if (c !== last) { list[c][key].push([id, k]); last = c; } else list[c][key][list[c][key].length - 1].push(k);
    }
  };
  const cu = VEC.arrays.curbs;
  for (let i = 0; i < cu.length / 2; i++) addSegs(chunkLists, 'curbs', cu[i * 2], cu[i * 2 + 1], i);
  const ro = VEC.arrays.roads;
  for (let i = 0; i < ro.length / 10; i++) addSegs(chunkLists, 'roads', ro[i * 10], ro[i * 10 + 1], i);
  for (const l of chunkLists) l.walls = [];
  if (WL) {
    const WP = WL.arrays.pts, WR = WL.arrays.walls;
    for (let i = 0; i < WR.length / 4; i++) {
      const s = WR[i * 4], cnt = WR[i * 4 + 1];
      let last = -1;
      for (let k = 0; k < cnt - 1; k++) {
        const c = chunkOf((WP[(s + k) * 4] + WP[(s + k + 1) * 4]) / 2, (WP[(s + k) * 4 + 1] + WP[(s + k + 1) * 4 + 1]) / 2);
        const L = chunkLists[c].walls;
        if (c !== last) { L.push([i, k]); last = c; } else L[L.length - 1].push(k);
      }
    }
  }
  for (const l of chunkLists) l.marks = [];
  if (MK) {
    const MP = MK.arrays.pts, ML = MK.arrays.lines;
    for (let i = 0; i < ML.length / 3; i++) {
      const s = ML[i * 3], cnt = ML[i * 3 + 1];
      let last = -1;
      for (let k = 0; k < cnt - 1; k++) {
        const c = chunkOf((MP[(s + k) * 2] + MP[(s + k + 1) * 2]) / 2, (MP[(s + k) * 2 + 1] + MP[(s + k + 1) * 2 + 1]) / 2);
        const L = chunkLists[c].marks;
        if (c !== last) { L.push([i, k]); last = c; } else L[L.length - 1].push(k);
      }
    }
  }
  for (const l of chunkLists) { l.ostk = []; l.otri = []; }
  const skipX = new Set();
  if (OM) {
    const S = OM.arrays.strokes, T = OM.arrays.tris;
    for (let i = 0; i < S.length / 6; i++) chunkLists[chunkOf((S[i * 6] + S[i * 6 + 2]) / 2, (S[i * 6 + 1] + S[i * 6 + 3]) / 2)].ostk.push(i);
    for (let i = 0; i < T.length / 6; i++) chunkLists[chunkOf((T[i * 6] + T[i * 6 + 2] + T[i * 6 + 4]) / 3, (T[i * 6 + 1] + T[i * 6 + 3] + T[i * 6 + 5]) / 3)].otri.push(i);
    for (const k of OM.arrays.skipx) skipX.add(k);
  }
  const cr = VEC.arrays.crossings;
  for (let i = 0; i < cr.length / 6; i++) if (!skipX.has(i)) chunkLists[chunkOf(cr[i * 6], cr[i * 6 + 1])].cross.push(i);
  // junction grid for marking suppression
  const J = VEC.arrays.junctions;
  junctionGrid = new Map();
  for (let i = 0; i < J.length / 2; i++) {
    const key = Math.floor(J[i * 2] / 16) + ',' + Math.floor(J[i * 2 + 1] / 16);
    if (!junctionGrid.has(key)) junctionGrid.set(key, []);
    junctionGrid.get(key).push(J[i * 2], J[i * 2 + 1]);
  }
}
let junctionGrid = null;
function nearJunction(x, z, r) {
  const gx = Math.floor(x / 16), gz = Math.floor(z / 16);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    const l = junctionGrid.get((gx + a) + ',' + (gz + b));
    if (!l) continue;
    for (let k = 0; k < l.length; k += 2) if ((l[k] - x) ** 2 + (l[k + 1] - z) ** 2 < r * r) return true;
  }
  return false;
}

function buildSidewalks(c, B) {
  const f = SW.arrays.chunkFirst[c], n = SW.arrays.chunkCount[c];
  const T = SW.arrays.tris, TK = SW.arrays.kind, TT = SW.arrays.tint;
  for (let t = f; t < f + n; t++) {
    const o = t * 6;
    const kd = TK ? TK[t] : 0;     // 0 panot sidewalk, 5 paved platform (living street / pedestrian)
    B.tint = TT ? [TT[t * 3], TT[t * 3 + 1], TT[t * 3 + 2]] : null;
    const ids = [];
    const side = triSide(T[o], T[o + 1], T[o + 2], T[o + 3], T[o + 4], T[o + 5]);
    for (let k = 0; k < 3; k++) {
      const x = T[o + k * 2], z = T[o + k * 2 + 1];
      ids.push(B.vert(x, heightSide(x, z, side) + SIDEWALK_H, z, 0, 1, 0, x, z, kd));
    }
    // ensure up-facing winding
    const ax = T[o], az = T[o + 1], bx = T[o + 2], bz = T[o + 3], cx = T[o + 4], cz = T[o + 5];
    const cr = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (-cr >= 0) B.i.push(ids[0], ids[1], ids[2]); else B.i.push(ids[0], ids[2], ids[1]);
  }
  B.tint = null;
}

// curb: asphalt boundary (oriented: asphalt on the left of travel) → vertical face toward the road + granite top strip
function buildCurbs(c, B) {
  const P = VEC.arrays.pts, cu = VEC.arrays.curbs;
  for (const entry of chunkLists[c].curbs) {
    const id = entry[0], s = cu[id * 2];
    for (let e = 1; e < entry.length; e++) {
      const k = entry[e];
      const x0 = P[(s + k) * 2], z0 = P[(s + k) * 2 + 1], x1 = P[(s + k + 1) * 2], z1 = P[(s + k + 1) * 2 + 1];
      const len = Math.hypot(x1 - x0, z1 - z0); if (len < 0.01) continue;
      const steps = Math.max(1, Math.ceil(len / 2));
      const dx = (x1 - x0) / len, dz = (z1 - z0) / len;
      const lx = -dz, lz = dx;            // left = toward the road
      for (let q = 0; q < steps; q++) {
        const ta = q / steps, tb = (q + 1) / steps;
        const ax = x0 + (x1 - x0) * ta, az = z0 + (z1 - z0) * ta, bx = x0 + (x1 - x0) * tb, bz = z0 + (z1 - z0) * tb;
        const ha = height(ax, az), hb = height(bx, bz);
        // vertical face (facing the road)
        const v0 = B.vert(ax, ha - 0.05, az, lx, 0, lz, 0, 0, 1), v1 = B.vert(bx, hb - 0.05, bz, lx, 0, lz, 1, 0, 1);
        const v2 = B.vert(bx, hb + SIDEWALK_H, bz, lx, 0, lz, 1, 1, 1), v3 = B.vert(ax, ha + SIDEWALK_H, az, lx, 0, lz, 0, 1, 1);
        // face normal of (v0,v1,v2) ∝ (-dz, dx) = left
        B.i.push(v0, v1, v2, v0, v2, v3);
        // granite top strip, 0.16 m wide toward the sidewalk (right)
        const rx = -lx * 0.16, rz = -lz * 0.16;
        const y = SIDEWALK_H + 0.004;
        const t0 = B.vert(ax, ha + y, az, 0, 1, 0, 0, 0, 2), t1 = B.vert(bx, hb + y, bz, 0, 1, 0, 1, 0, 2);
        const t2 = B.vert(bx + rx, height(bx + rx, bz + rz) + y, bz + rz, 0, 1, 0, 1, 1, 2), t3 = B.vert(ax + rx, height(ax + rx, az + rz) + y, az + rz, 0, 1, 0, 0, 1, 2);
        // up-facing check
        const cr = (bx - ax) * ((az + rz) - az) - (bz - az) * ((ax + rx) - ax);
        if (-cr >= 0) B.i.push(t0, t1, t2, t0, t2, t3); else B.i.push(t0, t2, t1, t0, t3, t2);
      }
    }
  }
}

function stripQuad(B, ax, az, bx, bz, half, y, kind) {
  const len = Math.hypot(bx - ax, bz - az); if (len < 0.01) return;
  const nx = -(bz - az) / len * half, nz = (bx - ax) / len * half;
  const ha = height(ax, az) + y, hb = height(bx, bz) + y;
  const v0 = B.vert(ax + nx, ha, az + nz, 0, 1, 0, 0, 0, kind), v1 = B.vert(ax - nx, ha, az - nz, 0, 1, 0, 1, 0, kind);
  const v2 = B.vert(bx - nx, hb, bz - nz, 0, 1, 0, 1, len, kind), v3 = B.vert(bx + nx, hb, bz + nz, 0, 1, 0, 0, len, kind);
  // ensure up-facing
  const ux = (ax - nx) - (ax + nx), uz = (az - nz) - (az + nz), wx = (bx - nx) - (ax + nx), wz = (bz - nz) - (az + nz);
  const cr = ux * wz - uz * wx;
  if (-cr >= 0) B.i.push(v0, v1, v2, v0, v2, v3); else B.i.push(v0, v2, v1, v0, v3, v2);
}

// Dashed/continuous lines along an offset of a polyline segment list
function markLine(B, pts, off, dash, gap, half, kind) {
  // pts: array of [x,z]; walk with arc length; offset to the left by `off`
  let phase = 0;
  for (let k = 0; k < pts.length - 1; k++) {
    const [x0, z0] = pts[k], [x1, z1] = pts[k + 1];
    const len = Math.hypot(x1 - x0, z1 - z0); if (len < 0.01) continue;
    const dx = (x1 - x0) / len, dz = (z1 - z0) / len, lx = -dz * off, lz = dx * off;
    let s = 0;
    while (s < len) {
      const period = dash + gap;
      const inDash = dash >= 1e5 || (phase % period) < dash;
      const remain = dash >= 1e5 ? len - s : inDash ? dash - (phase % period) : period - (phase % period);
      const step = Math.min(remain, len - s, 2.0);
      if (inDash) {
        const ax = x0 + dx * s + lx, az = z0 + dz * s + lz, bx = x0 + dx * (s + step) + lx, bz = z0 + dz * (s + step) + lz;
        if (!nearJunction((ax + bx) / 2, (az + bz) / 2, 9)) stripQuad(B, ax, az, bx, bz, half, 0.025, kind);
      }
      s += step; phase += step;
    }
  }
}

function buildMarkings(c, B) {
  const P = VEC.arrays.pts, R = VEC.arrays.roads;
  for (const entry of chunkLists[c].roads) {
    const id = entry[0];
    const s = R[id * 10], cls = R[id * 10 + 2], w = R[id * 10 + 3] / 100, park = R[id * 10 + 4] / 100, flags = R[id * 10 + 6], lanes = R[id * 10 + 7];
    if (cls < 1 || cls > 7 || (flags & (2 | 4 | 32 | 64))) continue;
    if (cls === 7) continue;
    const pts = [];
    const ks = entry.slice(1);
    for (let q = 0; q < ks.length; q++) {
      const k = ks[q];
      if (q === 0 || ks[q - 1] !== k - 1) { if (pts.length > 1) emit(pts.splice(0)); pts.length = 0; pts.push([P[(s + k) * 2], P[(s + k) * 2 + 1]]); }
      pts.push([P[(s + k + 1) * 2], P[(s + k + 1) * 2 + 1]]);
    }
    if (pts.length > 1) emit(pts);
    function emit(seg) {
      const oneway = flags & 8, urban = flags & 1;
      const carriage = w - park;
      if (!oneway && carriage >= 5.4 && cls <= 6) {
        if (cls <= 5) { markLine(B, seg, 0.11, 1e6, 0, 0.06, 3); markLine(B, seg, -0.11, 1e6, 0, 0.06, 3); }   // double continuous
        else markLine(B, seg, 0, 3.0, 4.5, 0.06, 3);
      }
      if (oneway && (lanes >= 2 || carriage >= 6.5) && cls <= 5) {
        const nl = lanes >= 2 ? lanes : 2;
        for (let l = 1; l < nl; l++) markLine(B, seg, -carriage / 2 + carriage * l / nl, 3.0, 4.5, 0.06, 3);
      }
      if (cls <= 3 && !urban) {
        markLine(B, seg, carriage / 2 - 0.35, 1e6, 0, 0.075, 3);
        markLine(B, seg, -carriage / 2 + 0.35, 1e6, 0, 0.075, 3);
      }
    }
  }
}

function buildExtraMarks(c, B) {
  if (!MK) return;
  const MP = MK.arrays.pts, ML = MK.arrays.lines;
  for (const entry of chunkLists[c].marks) {
    const s = ML[entry[0] * 3];
    const pts = [];
    for (let e = 1; e < entry.length; e++) {
      const k = entry[e];
      if (e > 1 && entry[e - 1] !== k - 1) { if (pts.length > 1) markLine(B, pts.splice(0), 0, 1e6, 0, 0.06, 3); pts.length = 0; }
      if (!pts.length) pts.push([MP[(s + k) * 2], MP[(s + k) * 2 + 1]]);
      pts.push([MP[(s + k + 1) * 2], MP[(s + k + 1) * 2 + 1]]);
    }
    if (pts.length > 1) markLine(B, pts, 0, 1e6, 0, 0.06, 3);
  }
}

// paint kind: 3 + 0.4*fresh white, 7 + 0.4*fresh yellow (the street shader reads colour and wear from it)
function paintKind(code) {
  const yel = code >= 1.0, fresh = Math.min(1, Math.max(0, (code - (yel ? 1 : 0)) * 2));
  return (yel ? 7.0 : 3.0) + 0.4 * fresh;
}

function buildOrthoMarks(c, B) {
  if (!OM) return;
  const S = OM.arrays.strokes, T = OM.arrays.tris, TC = OM.arrays.tcol;
  for (const i of chunkLists[c].ostk) {
    const x0 = S[i * 6], z0 = S[i * 6 + 1], x1 = S[i * 6 + 2], z1 = S[i * 6 + 3], half = S[i * 6 + 4] / 2, k = paintKind(S[i * 6 + 5]);
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.ceil(len / 2.0));
    for (let q = 0; q < n; q++) {
      const a = q / n, b = (q + 1) / n;
      stripQuad(B, x0 + (x1 - x0) * a, z0 + (z1 - z0) * a, x0 + (x1 - x0) * b, z0 + (z1 - z0) * b, half, 0.025, k);
    }
  }
  for (const i of chunkLists[c].otri) {
    const code = TC[i], k = paintKind((code >> 4) + (code & 15) / 30);
    const ax = T[i * 6], az = T[i * 6 + 1], bx = T[i * 6 + 2], bz = T[i * 6 + 3], cx = T[i * 6 + 4], cz = T[i * 6 + 5];
    const sd = triSide(ax, az, bx, bz, cx, cz);
    const v0 = B.vert(ax, heightSide(ax, az, sd) + 0.025, az, 0, 1, 0, 0, 0, k);
    const v1 = B.vert(bx, heightSide(bx, bz, sd) + 0.025, bz, 0, 1, 0, 0, 0, k);
    const v2 = B.vert(cx, heightSide(cx, cz, sd) + 0.025, cz, 0, 1, 0, 0, 0, k);
    const cr = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (cr < 0) B.i.push(v0, v1, v2); else B.i.push(v0, v2, v1);
  }
}

function buildCrossings(c, B) {
  const C = VEC.arrays.crossings;
  for (const i of chunkLists[c].cross) {
    // stride 6: x, z, road angle, width across the road, kind, depth along the road (stripe length)
    const x = C[i * 6], z = C[i * 6 + 1], ang = C[i * 6 + 2], w = C[i * 6 + 3], hl = Math.max(1.0, C[i * 6 + 5] / 2 - 0.05);
    const dx = Math.cos(ang), dz = Math.sin(ang), px = -dz, pz = dx;
    const n = Math.max(2, Math.floor((w - 0.4) / 1.0));
    const start = -(n - 1) * 0.5;
    for (let k = 0; k < n; k++) {
      const o = (start + k) * 1.0;
      const cx = x + px * o, cz = z + pz * o;
      stripQuad(B, cx - dx * hl, cz - dz * hl, cx + dx * hl, cz + dz * hl, 0.25, 0.03, 4);
    }
  }
}

// Walls (masonry, tàpia, retaining, hedge, jersey) → solid B; fences, railings, guard rails → see-through F.
const THICK = [0.25, 0.35, 0.4, 0, 0, 0, 0.8, 0.55];
function buildWalls(c, B, F) {
  if (!WL) return;
  const WP = WL.arrays.pts, WR = WL.arrays.walls, PM = WL.arrays.pm || null;
  for (const entry of chunkLists[c].walls) {
    const id = entry[0], s = WR[id * 4], cnt = WR[id * 4 + 1], type = WR[id * 4 + 2], fv = WR[id * 4 + 3];
    const flags = fv & 255, variant = (fv >> 8) & 255, hiLeft = (flags & 1) ? 1 : -1;
    const X = (k) => WP[(s + k) * 4], Z = (k) => WP[(s + k) * 4 + 1], Hh = (k) => WP[(s + k) * 4 + 2], AUX = (k) => WP[(s + k) * 4 + 3];
    // per-vertex mitred left normal
    const nrmAt = (k) => {
      let tx = 0, tz = 0;
      if (k > 0) { const dx = X(k) - X(k - 1), dz = Z(k) - Z(k - 1), l = Math.hypot(dx, dz) || 1; tx += dx / l; tz += dz / l; }
      if (k < cnt - 1) { const dx = X(k + 1) - X(k), dz = Z(k + 1) - Z(k), l = Math.hypot(dx, dz) || 1; tx += dx / l; tz += dz / l; }
      const l = Math.hypot(tx, tz) || 1; return [-tz / l, tx / l];
    };
    // along-wall distance of the first vertex of this run (pattern continuity across chunks)
    let u0 = 0;
    for (let k = 0; k < entry[1]; k++) u0 += Math.hypot(X(k + 1) - X(k), Z(k + 1) - Z(k));
    const solid = type <= 2 || type >= 6;
    const t = (type === 6 && AUX(0) > 0.2 ? AUX(0) : THICK[type]) * 0.5;   // median hedges carry their width
    const kd = type * 256 + variant;
    let uPrev = -1, ku = u0, kPrev = entry[1];
    for (let e = 1; e < entry.length; e++) {
      const k = entry[e];
      for (let q = kPrev; q < k; q++) ku += Math.hypot(X(q + 1) - X(q), Z(q + 1) - Z(q));
      kPrev = k;
      const x0 = X(k), z0 = Z(k), x1 = X(k + 1), z1 = Z(k + 1);
      const len = Math.hypot(x1 - x0, z1 - z0); if (len < 0.01) continue;
      const pm = PM ? PM[s + k] : 0, fenceTop = solid && type <= 1 ? (pm >>> 27) & 7 : 0;
      B.pm = pm; F.pm = pm;
      const dx = (x1 - x0) / len, dz = (z1 - z0) / len, sx = -dz, sz = dx;
      const [na0, nb0] = nrmAt(k), [na1, nb1] = nrmAt(k + 1);
      const m0 = 1 / Math.max(0.5, na0 * sx + nb0 * sz), m1 = 1 / Math.max(0.5, na1 * sx + nb1 * sz);
      const steps = Math.max(1, Math.ceil(len / 4));
      const prof = [];
      for (let q = 0; q <= steps; q++) {
        const f = q / steps;
        const x = x0 + (x1 - x0) * f, z = z0 + (z1 - z0) * f;
        const nx = (na0 * m0) * (1 - f) + (na1 * m1) * f, nz = (nb0 * m0) * (1 - f) + (nb1 * m1) * f;
        const h = Hh(k) * (1 - f) + Hh(k + 1) * f, aux = AUX(k) * (1 - f) + AUX(k + 1) * f;
        const gl = height(x + sx * 0.6, z + sz * 0.6), gr = height(x - sx * 0.6, z - sz * 0.6);
        const lo = Math.min(gl, gr), hi = Math.max(gl, gr);
        let bot = lo - 0.3, top = lo + h;
        if (type === 2) {
          const gH = height(x + sx * 1.5 * hiLeft, z + sz * 1.5 * hiLeft), gL = height(x - sx * 1.5 * hiLeft, z - sz * 1.5 * hiLeft);
          bot = Math.min(gL, gH) - 0.3; top = Math.max(gL + h, gH) + aux;
        } else if (type === 4) {
          const gH = (flags & 1) ? gl : gr;
          bot = Math.max(gH, hi) + Math.max(0, aux - 1.05); top = bot + 1.05;
        } else if (type === 3 || type === 5) {
          bot = lo - 0.05; top = lo + h;
        }
        prof.push([x, z, nx, nz, bot, top, ku + len * f]);
      }
      for (let q = 0; q < steps; q++) {
        const A = prof[q], Bv = prof[q + 1];
        const hA = A[5] - A[4], hB = Bv[5] - Bv[4];
        if (!solid) {
          // single double-sided panel on the line
          const v0 = F.vert(A[0], A[4], A[1], sx, 0, sz, A[6], 0, hA, kd), v1 = F.vert(Bv[0], Bv[4], Bv[1], sx, 0, sz, Bv[6], 0, hB, kd);
          const v2 = F.vert(Bv[0], Bv[5], Bv[1], sx, 0, sz, Bv[6], hB, hB, kd), v3 = F.vert(A[0], A[5], A[1], sx, 0, sz, A[6], hA, hA, kd);
          F.quad(v0, v1, v2, v3);
          continue;
        }
        const ax = A[2] * t, az = A[3] * t, bx = Bv[2] * t, bz = Bv[3] * t;
        // left face (normal +s), right face (normal -s)
        let v0 = B.vert(A[0] + ax, A[4], A[1] + az, sx, 0, sz, A[6], 0, hA, kd), v1 = B.vert(Bv[0] + bx, Bv[4], Bv[1] + bz, sx, 0, sz, Bv[6], 0, hB, kd);
        let v2 = B.vert(Bv[0] + bx, Bv[5], Bv[1] + bz, sx, 0, sz, Bv[6], hB, hB, kd), v3 = B.vert(A[0] + ax, A[5], A[1] + az, sx, 0, sz, A[6], hA, hA, kd);
        B.quad(v0, v1, v2, v3);
        v0 = B.vert(Bv[0] - bx, Bv[4], Bv[1] - bz, -sx, 0, -sz, Bv[6], 0, hB, kd); v1 = B.vert(A[0] - ax, A[4], A[1] - az, -sx, 0, -sz, A[6], 0, hA, kd);
        v2 = B.vert(A[0] - ax, A[5], A[1] - az, -sx, 0, -sz, A[6], hA, hA, kd); v3 = B.vert(Bv[0] - bx, Bv[5], Bv[1] - bz, -sx, 0, -sz, Bv[6], hB, hB, kd);
        B.quad(v0, v1, v2, v3);
        // coping / top (slightly proud of the faces)
        const cw = type === 6 ? 1.0 : 1.0 + 0.06 / Math.max(t, 0.05);
        const kt = 4096 + kd;
        v0 = B.vert(A[0] + ax * cw, A[5], A[1] + az * cw, 0, 1, 0, A[6], hA, hA, kt); v1 = B.vert(Bv[0] + bx * cw, Bv[5], Bv[1] + bz * cw, 0, 1, 0, Bv[6], hB, hB, kt);
        v2 = B.vert(Bv[0] - bx * cw, Bv[5], Bv[1] - bz * cw, 0, 1, 0, Bv[6], hB, hB, kt); v3 = B.vert(A[0] - ax * cw, A[5], A[1] - az * cw, 0, 1, 0, A[6], hA, hA, kt);
        B.quad(v0, v1, v2, v3);
        if (fenceTop) {
          // the sheet's fence on top of the wall (bars / mesh / panels), up to ~2 m in all
          const fh = Math.min(1.2, Math.max(0.7, 2.0 - Math.max(hA, hB))), kf = 3 * 256 + variant;
          const f0 = F.vert(A[0], A[5], A[1], sx, 0, sz, A[6], 0, fh, kf), f1 = F.vert(Bv[0], Bv[5], Bv[1], sx, 0, sz, Bv[6], 0, fh, kf);
          const f2 = F.vert(Bv[0], Bv[5] + fh, Bv[1], sx, 0, sz, Bv[6], fh, fh, kf), f3 = F.vert(A[0], A[5] + fh, A[1], sx, 0, sz, A[6], fh, fh, kf);
          F.quad(f0, f1, f2, f3);
        }
        // end caps at the wall's own ends
        const cap = (P, sign) => {
          const nx = dx * sign, nz = dz * sign, px = P[2] * t * sign, pz = P[3] * t * sign;
          const h = P[5] - P[4];
          const c0 = B.vert(P[0] - px, P[4], P[1] - pz, nx, 0, nz, 0, 0, h, 8192 + kd), c1 = B.vert(P[0] + px, P[4], P[1] + pz, nx, 0, nz, THICK[type], 0, h, 8192 + kd);
          const c2 = B.vert(P[0] + px, P[5], P[1] + pz, nx, 0, nz, THICK[type], h, h, 8192 + kd), c3 = B.vert(P[0] - px, P[5], P[1] - pz, nx, 0, nz, 0, h, h, 8192 + kd);
          B.quad(c0, c1, c2, c3);
        };
        if (k === 0 && q === 0) cap(A, -1);
        if (k === cnt - 2 && q === steps - 1) cap(Bv, 1);
      }
    }
  }
}

self.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'init') {
    H = m.height; FEET = H.feet && H.feet.length ? feetMap(H.feet, H.nx) : null; SW = m.sidewalks; VEC = m.vectors; WL = m.walls || null; MK = m.marks || null; OM = m.omarks || null; CH = SW.meta.chunk;
    index();
    self.postMessage({ type: 'ready' });
  } else if (m.type === 'build') {
    for (const c of m.chunks) {
      // (sidewalks and curbs share their material: one mesh, one draw call)
      const side = new Buf(), mark = new Buf(), wall = new WBuf(), fence = new WBuf();
      buildSidewalks(c, side);
      buildCurbs(c, side);
      if (!OM) buildMarkings(c, mark);      // the measured markings replace the street-type rules
      buildCrossings(c, mark);
      if (!OM) buildExtraMarks(c, mark);
      buildOrthoMarks(c, mark);
      buildWalls(c, wall, fence);
      const res = { chunk: c, side: side.out(), mark: mark.out(), wall: wall.out(), fence: fence.out() };
      const tr = [];
      for (const k of ['side', 'mark', 'wall', 'fence']) for (const a of Object.values(res[k])) tr.push(a.buffer);
      self.postMessage({ type: 'chunk', ...res }, tr);
    }
    self.postMessage({ type: 'batchDone' });
  }
};
