// Builds building geometry per map chunk from the compact Catastro/OSM pack.
// Output per chunk: walls (facade shader) and roofs (roof shader) as typed arrays.
import { ShapeUtils, Vector2 } from '../../vendor/three/build/three.core.js';

const R_FLAT = 0, R_GABLE = 1, R_HIP = 2, R_FLAT_PLAIN = 3, R_SHED_JS = 4, R_CONE = 5, R_DOME = 6;   // 5/6: landmarks (towers, lanterns, domes)
const PARAPET = 1.0;

let P = null; // pack arrays

class Buf {
  constructor(withFc = false) { this.pos = []; this.nrm = []; this.uv = []; this.ex = []; this.idx = []; this.n = 0; this.fc = withFc ? [] : null; this.cur = [0, 0, 0, 0]; }
  vert(x, y, z, nx, ny, nz, u, v, e0, e1, e2, e3) {
    this.pos.push(x, y, z); this.nrm.push(nx, ny, nz); this.uv.push(u, v); this.ex.push(e0, e1, e2, e3);
    if (this.fc) this.fc.push(this.cur[0], this.cur[1], this.cur[2], this.cur[3]);
    return this.n++;
  }
  finish() {
    const n = this.n;
    const pos = new Float32Array(this.pos);
    const nrm = new Int8Array(n * 4);
    for (let i = 0; i < n; i++) {
      nrm[i * 4] = Math.round(this.nrm[i * 3] * 127); nrm[i * 4 + 1] = Math.round(this.nrm[i * 3 + 1] * 127); nrm[i * 4 + 2] = Math.round(this.nrm[i * 3 + 2] * 127);
    }
    const uv = new Float32Array(this.uv);
    const ex = new Float32Array(this.ex);
    const idx = n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx);
    const fc = this.fc ? new Uint8Array(this.fc) : null;
    return { pos, nrm, uv, ex, idx, fc };
  }
}

function signedArea(pts) {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}

// Outward (away from solid) normal for edge p->q; `sgn` = +1 for exterior rings with positive area.
function edgeNormal(p, q, sgn) {
  const dx = q[0] - p[0], dz = q[1] - p[1];
  const l = Math.hypot(dx, dz) || 1;
  return [sgn * dz / l, -sgn * dx / l];
}

// quad p0(bottom-left) q0 q1 p1 with desired outward normal n (nx, nz); fixes winding.
function wallQuad(B, p, q, y0a, y0b, y1a, y1b, n, uStart, len, vref, e) {
  const a = B.vert(p[0], y0a, p[1], n[0], 0, n[1], uStart, y0a - vref, len, e[1], e[2], e[3]);
  const b = B.vert(q[0], y0b, q[1], n[0], 0, n[1], uStart + len, y0b - vref, len, e[1], e[2], e[3]);
  const c = B.vert(q[0], y1b, q[1], n[0], 0, n[1], uStart + len, y1b - vref, len, e[1], e[2], e[3]);
  const d = B.vert(p[0], y1a, p[1], n[0], 0, n[1], uStart, y1a - vref, len, e[1], e[2], e[3]);
  // face normal of (a,b,c) is ∝ (-dz, 0, dx)
  const dx = q[0] - p[0], dz = q[1] - p[1];
  if (-dz * n[0] + dx * n[1] > 0) B.idx.push(a, b, c, a, c, d); else B.idx.push(a, c, b, a, d, c);
}

function tri(B, A, Bp, C, ex, uvf) {
  // flat-shaded triangle facing up-ish (fix winding so the normal has +y or matches outward)
  const ux = Bp[0] - A[0], uy = Bp[1] - A[1], uz = Bp[2] - A[2];
  const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
  let order = [A, Bp, C];
  if (ny < 0) { order = [A, C, Bp]; nx = -nx; ny = -ny; nz = -nz; }
  for (const P3 of order) {
    const uv = uvf(P3);
    B.idx.push(B.vert(P3[0], P3[1], P3[2], nx, ny, nz, uv[0], uv[1], ex[0], ex[1], ex[2], ex[3]));
  }
}

function offsetRing(pts, d, sgn) {
  // miter offset inward by d (for parapets); clamps sharp corners
  const n = pts.length, out = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n];
    const n0 = edgeNormal(p0, p1, sgn), n1 = edgeNormal(p1, p2, sgn);
    let mx = n0[0] + n1[0], mz = n0[1] + n1[1];
    const ml = Math.hypot(mx, mz);
    if (ml < 1e-3) { mx = n0[0]; mz = n0[1]; } else { mx /= ml; mz /= ml; }
    const cos = mx * n0[0] + mz * n0[1];
    const k = Math.min(d / Math.max(cos, 0.3), d * 2.5);
    out.push([p1[0] - mx * k, p1[1] - mz * k]);
  }
  return out;
}

// ---- 3D balconies on street facades -------------------------------------------------------------
// The facade shader decides per window whether it is a balcony door with hash12(); the same hash is
// evaluated here in float32 so the 3D slab + railing land exactly on the painted doors.
const f32 = Math.fround;
const fr32 = (x) => f32(x - Math.floor(x));
const K1031 = f32(0.1031), K3333 = f32(33.33);
function hash12f(px, py) {
  let a = fr32(f32(px * K1031)), b = fr32(f32(py * K1031)), c = a;
  const d = f32(f32(f32(a * f32(b + K3333)) + f32(b * f32(c + K3333))) + f32(c * f32(a + K3333)));
  a = f32(a + d); b = f32(b + d); c = f32(c + d);
  return fr32(f32(f32(a + b) * c));
}
// quad with an explicit normal; the material is double sided, winding only matters for shading consistency
function quadN(B, A, Bq, C, D, n, uv, ex) {
  const a = B.vert(A[0], A[1], A[2], n[0], n[1], n[2], uv[0], uv[1], ex[0], ex[1], ex[2], ex[3]);
  const b = B.vert(Bq[0], Bq[1], Bq[2], n[0], n[1], n[2], uv[2], uv[1], ex[0], ex[1], ex[2], ex[3]);
  const c = B.vert(C[0], C[1], C[2], n[0], n[1], n[2], uv[2], uv[3], ex[0], ex[1], ex[2], ex[3]);
  const d = B.vert(D[0], D[1], D[2], n[0], n[1], n[2], uv[0], uv[3], ex[0], ex[1], ex[2], ex[3]);
  const ux = Bq[0] - A[0], uy = Bq[1] - A[1], uz = Bq[2] - A[2];
  const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
  const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
  if (cx * n[0] + cy * n[1] + cz * n[2] >= 0) B.idx.push(a, b, c, a, c, d); else B.idx.push(a, c, b, a, d, c);
}

// facade sheet of piece i (20 RGBA8 texels, see tools/mapbuild/FACADES.md)
function sheet(i) { return sheetRec(P.fdi ? P.fdi[i] : 0); }
function sheetRec(id) {
  const o = id * 80, fd = P.fd;
  const nibs = (byte0, n) => { const out = []; for (let j = 0; j < n; j++) { const b = fd[o + byte0 + (j >> 1)]; const c = (j & 1) ? b >> 4 : b & 15; if (c === 15) break; out.push(c); } return out; };
  return {
    id, balc: fd[o + 19] & 3, rail: (fd[o + 19] >> 2) & 7, w2at: (fd[o + 3] >> 3) & 15,
    upper: nibs(28, 16), top: nibs(48, 8), par: fd[o + 59], bw: Math.max(fd[o + 47] / 10, 1.2), winW: fd[o + 52] / 255, gcap: fd[o + 53] / 10,
  };
}
// floor heights as the facade shader computes them: a ground floor with shops is taller
function floorLayout(S, fh, floors) {
  const usable = fh * floors;
  let gfh = fh, fhu = fh;
  if (S.gcap > 0 && floors >= 3) { gfh = Math.min(Math.max(usable - (floors - 1) * 2.85, fh), S.gcap); fhu = (usable - gfh) / (floors - 1); }
  return [gfh, fhu];
}
// 3D balconies of a street wall, where the sheet puts balcony doors: B own slab, C one slab along a run of C
// bays, F / L railing flush with the wall. Rail kinds: 9 iron bars (alpha), 10 glass, 11 masonry, 13 panel.
function balconies(D, K, p, q, n, len, gref, fh, floors, S, fs, style) {
  const nwin = Math.max(1, Math.floor(len / S.bw + 0.5));
  const Sa = len / nwin;
  const tx = (q[0] - p[0]) / len, tz = (q[1] - p[1]) / len;
  const nx = n[0], nz = n[1];
  const [gfh, fhu] = floorLayout(S, fh, floors);
  const rail = S.rail === 2 ? 10 : (S.rail === 3 || S.rail === 4) ? 11 : S.rail === 5 ? 13 : 9;
  const RB = rail === 9 ? K : D;
  const dW = Math.min(Math.max(S.winW * Sa, 0.8), 1.7);
  const seedS = fs - Math.floor(fs);
  const dp0 = (S.balc === 2 ? 1.1 : 0.8) * (0.85 + 0.3 * ((seedS * 7.3) % 1));
  const exS = [len, fh, style + 12 * 16, fs], exR = [len, fh, style + rail * 16, fs];
  const slab = (u0, u1, yf, dp, withRail) => {
    const yb = yf - 0.05, yt = yf + 0.12, yr = yt + 1.0;
    const A = [p[0] + tx * u0, p[1] + tz * u0], Bw = [p[0] + tx * u1, p[1] + tz * u1];
    const A2 = [A[0] + nx * dp, A[1] + nz * dp], B2 = [Bw[0] + nx * dp, Bw[1] + nz * dp];
    const w = u1 - u0;
    quadN(D, [A[0], yt, A[1]], [Bw[0], yt, Bw[1]], [B2[0], yt, B2[1]], [A2[0], yt, A2[1]], [0, 1, 0], [u0, 0, u1, dp], exS);
    quadN(D, [A[0], yb, A[1]], [Bw[0], yb, Bw[1]], [B2[0], yb, B2[1]], [A2[0], yb, A2[1]], [0, -1, 0], [u0, 0, u1, dp], exS);
    quadN(D, [A2[0], yb, A2[1]], [B2[0], yb, B2[1]], [B2[0], yt, B2[1]], [A2[0], yt, A2[1]], [nx, 0, nz], [u0, -0.05, u1, 0.12], exS);
    quadN(D, [A[0], yb, A[1]], [A2[0], yb, A2[1]], [A2[0], yt, A2[1]], [A[0], yt, A[1]], [-tx, 0, -tz], [0, -0.05, dp, 0.12], exS);
    quadN(D, [Bw[0], yb, Bw[1]], [B2[0], yb, B2[1]], [B2[0], yt, B2[1]], [Bw[0], yt, Bw[1]], [tx, 0, tz], [0, -0.05, dp, 0.12], exS);
    if (!withRail) return;
    const e = 0.04;
    const Af = [A[0] + nx * (dp - e) + tx * e, A[1] + nz * (dp - e) + tz * e];
    const Bf = [Bw[0] + nx * (dp - e) - tx * e, Bw[1] + nz * (dp - e) - tz * e];
    const As = [A[0] + tx * e, A[1] + tz * e], Bs = [Bw[0] - tx * e, Bw[1] - tz * e];
    const dpi = dp - e;
    quadN(RB, [Af[0], yt, Af[1]], [Bf[0], yt, Bf[1]], [Bf[0], yr, Bf[1]], [Af[0], yr, Af[1]], [nx, 0, nz], [0, 0, w - 2 * e, 1.0], exR);
    quadN(RB, [As[0], yt, As[1]], [Af[0], yt, Af[1]], [Af[0], yr, Af[1]], [As[0], yr, As[1]], [-tx, 0, -tz], [0, 0, dpi, 1.0], exR);
    quadN(RB, [Bs[0], yt, Bs[1]], [Bf[0], yt, Bf[1]], [Bf[0], yr, Bf[1]], [Bs[0], yr, Bs[1]], [tx, 0, tz], [0, 0, dpi, 1.0], exR);
    if (rail === 11) {
      const c = 0.07;
      quadN(D, [Af[0], yr, Af[1]], [Bf[0], yr, Bf[1]], [Bf[0] - nx * c, yr, Bf[1] - nz * c], [Af[0] - nx * c, yr, Af[1] - nz * c], [0, 1, 0], [0, 0, w, c], exS);
      quadN(D, [As[0], yr, As[1]], [Af[0], yr, Af[1]], [Af[0] + tx * c, yr, Af[1] + tz * c], [As[0] + tx * c, yr, As[1] + tz * c], [0, 1, 0], [0, 0, dpi, c], exS);
      quadN(D, [Bs[0], yr, Bs[1]], [Bf[0], yr, Bf[1]], [Bf[0] - tx * c, yr, Bf[1] - tz * c], [Bs[0] - tx * c, yr, Bs[1] - tz * c], [0, 1, 0], [0, 0, dpi, c], exS);
    }
  };
  for (let fi = 1; fi < floors; fi++) {
    const yf = gref + gfh + (fi - 1) * fhu;
    const row = (fi === floors - 1 && S.top.length) ? S.top : S.upper;
    if (!row.length) continue;
    let run = -1;
    for (let ci = 0; ci <= nwin; ci++) {
      const code = ci < nwin ? row[ci % row.length] : -1;
      if (code === 3) { if (run < 0) run = ci; continue; }
      if (run >= 0) { slab(run * Sa + 0.12, ci * Sa - 0.12, yf, dp0, true); run = -1; }
      if (code === 2) { const x0 = ci * Sa + (Sa - dW) * 0.5; slab(x0 - 0.35, x0 + dW + 0.35, yf, dp0 * 0.85, true); }
      else if (code === 4) { const x0 = ci * Sa + (Sa - dW) * 0.5; slab(x0 - 0.08, x0 + dW + 0.08, yf, 0.22, true); }
    }
  }
}

function buildPiece(i, W, R, D, K) {
  const pf = P.pf, pm = P.pm, pi = P.pi, rings = P.rings, verts = P.verts;
  const ax = pf[i * 10], az = pf[i * 10 + 1], base = pf[i * 10 + 2], top = pf[i * 10 + 3];
  const ang = pf[i * 10 + 4], L = pf[i * 10 + 5], Wd = pf[i * 10 + 6], ridge = pf[i * 10 + 7], gref = pf[i * 10 + 8], height = pf[i * 10 + 9];
  const ps = P.pmStride, o8 = i * ps;
  const floors = pm[o8], roof = pm[o8 + 2], style = pm[o8 + 3];
  const rr = pm[o8 + 4] / 255, rg = pm[o8 + 5] / 255, rb = pm[o8 + 6] / 255;
  // facade sheet record index travels in the fcol bytes (the shaders fetch the record from the sheet texture)
  const S = sheet(i);
  W.cur = [S.id & 255, (S.id >> 8) & 255, (S.id >> 16) & 255, 1];
  if (D) { D.cur = W.cur; K.cur = W.cur; }
  const r0 = pi[i * 4], rc = pi[i * 4 + 1];
  const seed = ((i * 2654435761) >>> 0) % 65536 / 65536;
  const usable = Math.max(2.5, height - (roof === R_FLAT ? PARAPET : 0));
  const fh = floors > 0 ? usable / floors : 3;
  const fs = floors + seed * 0.998;
  const rk = roof > R_SHED_JS ? R_HIP : roof;    // wall kind: cone / dome towers behave like hip-roofed walls (kind ≤ 4)
  const ex = [0, fh, style + rk * 16, fs];
  const ringPts = [];
  for (let r = r0; r < r0 + rc; r++) {
    const vs = rings[r * 3], cnt = rings[r * 3 + 1], sc = rings[r * 3 + 2] ? 0.1 : 0.01;
    const pts = [];
    for (let k = 0; k < cnt; k++) pts.push([ax + verts[(vs + k) * 2] * sc, az + verts[(vs + k) * 2 + 1] * sc]);
    ringPts.push(pts);
  }
  const outer = ringPts[0];
  const outerSgn = signedArea(outer) > 0 ? 1 : -1;
  // walls
  const EF = P.edgeFlags;
  const exStreet = [0, fh, style + (rk + 8) * 16, fs];     // kind 8..12: street wall, railings are 3D
  const exParty = [0, fh, style + 13 * 16, fs];            // kind 13: party wall (medianera), blank
  const railTop = roof === R_FLAT && S.par === 3;
  const wallTop = railTop ? top - PARAPET + 0.3 : top;
  for (let r = 0; r < ringPts.length; r++) {
    const pts = ringPts[r];
    const a = signedArea(pts);
    const sgn = r === 0 ? (a > 0 ? 1 : -1) : (a > 0 ? -1 : 1);
    const vs0 = rings[(r0 + r) * 3];
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k], q = pts[(k + 1) % pts.length];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (len < 0.05) continue;
      const n = edgeNormal(p, q, sgn);
      const ef = r === 0 && EF ? EF[vs0 + k] : 0;
      const street = ef === 1;
      // a facade with its own sheet (landmarks: the church front vs its sides)
      const es = r === 0 && P.esh ? P.esh[vs0 + k] : 0xFFFFFFFF;
      const SE = es !== 0xFFFFFFFF ? sheetRec(es) : S;
      W.cur = [SE.id & 255, (SE.id >> 8) & 255, (SE.id >> 16) & 255, 1];
      if (D) { D.cur = W.cur; K.cur = W.cur; }
      wallQuad(W, p, q, base, base, wallTop, wallTop, n, 0, len, gref, street ? exStreet : ef === 2 ? exParty : ex);
      // roof-terrace railing above a low parapet (sheet parapet = railing): iron bars in the parapet colour
      if (railTop && r === 0 && K) quadN(K, [p[0], wallTop, p[1]], [q[0], wallTop, q[1]], [q[0], top, q[1]], [p[0], top, p[1]], [n[0], 0, n[1]], [0, 0, len, top - wallTop], [len, fh, style + 14 * 16, fs]);
      if (street && D && floors >= 2) balconies(D, K, p, q, n, len, gref, fh, floors, SE, fs, style);
    }
  }
  W.cur = [S.id & 255, (S.id >> 8) & 255, (S.id >> 16) & 255, 1];
  if (D) { D.cur = W.cur; K.cur = W.cur; }
  const rex = [roof, 0, seed, 0];
  const RC = [rr, rg, rb];
  if (roof === R_CONE || roof === R_DOME) {
    // pyramid / cone or dome over the footprint itself (towers, lanterns, cupolas): apex `ridge` above the eaves,
    // tiles laid down the slope
    let cx0 = 0, cz0 = 0;
    for (const p of outer) { cx0 += p[0]; cz0 += p[1]; }
    cx0 /= outer.length; cz0 /= outer.length;
    const dome = roof === R_DOME, NR = dome ? 6 : 1, ov = dome ? 0.05 : 0.25;
    const ring = (t) => {
      const sc = dome ? Math.cos(t * Math.PI / 2) : 1 - t, y = top - 0.1 + ridge * (dome ? Math.sin(t * Math.PI / 2) : t);
      return outer.map(p => {
        const dx = p[0] - cx0, dz = p[1] - cz0, l = Math.hypot(dx, dz) || 1, e = 1 + ov / l;
        return [cx0 + dx * e * sc, y, cz0 + dz * e * sc];
      });
    };
    const re = [RC[0], RC[1], RC[2], 1];
    for (let k = 0; k < NR; k++) {
      const A = ring(k / NR), Bq = ring((k + 1) / NR);
      for (let e = 0; e < outer.length; e++) {
        const e2 = (e + 1) % outer.length;
        // per face: u along its eave, v down the slope (no seam)
        const tx0 = outer[e2][0] - outer[e][0], tz0 = outer[e2][1] - outer[e][1], tl = Math.hypot(tx0, tz0) || 1;
        const uvf = (P3) => [((P3[0] - cx0) * tx0 + (P3[2] - cz0) * tz0) / tl, -Math.hypot(P3[0] - cx0, P3[2] - cz0) - (P3[1] - top) * 0.6];
        if (k === NR - 1) tri(R, A[e], A[e2], Bq[e], re, uvf);
        else { tri(R, A[e], A[e2], Bq[e2], re, uvf); tri(R, A[e], Bq[e2], Bq[e], re, uvf); }
      }
    }
    return;
  }
  if (roof === R_FLAT || roof === R_FLAT_PLAIN || !(L > 0)) {
    const capY = roof === R_FLAT ? top - PARAPET : top;
    // cap
    const contour = outer.map(p => new Vector2(p[0], p[1]));
    const holes = ringPts.slice(1).map(h => h.map(p => new Vector2(p[0], p[1])));
    let tris;
    try { tris = ShapeUtils.triangulateShape(contour, holes); } catch (e) { tris = []; }
    const all = outer.concat(...ringPts.slice(1));
    const base0 = R.n;
    for (const p of all) R.vert(p[0], capY, p[1], 0, 1, 0, p[0], p[1], RC[0], RC[1], RC[2], roof === R_FLAT ? 0 : 2);
    for (const t of tris) {
      // ensure upward facing
      const A = all[t[0]], Bq = all[t[1]], C = all[t[2]];
      const cr = (Bq[0] - A[0]) * (C[1] - A[1]) - (Bq[1] - A[1]) * (C[0] - A[0]);
      // normal y of (A,B,C) with (x,z): cross.y = dz1*dx2 - dx1*dz2 = -cr
      if (-cr >= 0) R.idx.push(base0 + t[0], base0 + t[1], base0 + t[2]); else R.idx.push(base0 + t[0], base0 + t[2], base0 + t[1]);
    }
    if (roof === R_FLAT) {
      // parapet: inner walls + coping on each ring
      for (let r = 0; r < ringPts.length; r++) {
        const pts = ringPts[r];
        const a = signedArea(pts);
        const sgn = r === 0 ? (a > 0 ? 1 : -1) : (a > 0 ? -1 : 1);
        const inner = offsetRing(pts, 0.28, sgn);
        for (let k = 0; k < pts.length; k++) {
          const k2 = (k + 1) % pts.length;
          const p = inner[k], q = inner[k2];
          const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (len < 0.05) continue;
          const n = edgeNormal(pts[k], pts[k2], sgn);
          wallQuad(W, p, q, capY, capY, wallTop, wallTop, [-n[0], -n[1]], 0, len, gref, [len, fh, style + 15 * 16, fs]);
          // coping strip (roof material, light concrete)
          const o0 = pts[k], o1 = pts[k2];
          const b0 = R.n;
          R.vert(o0[0], wallTop, o0[1], 0, 1, 0, o0[0], o0[1], 0.78, 0.76, 0.72, 3);
          R.vert(o1[0], wallTop, o1[1], 0, 1, 0, o1[0], o1[1], 0.78, 0.76, 0.72, 3);
          R.vert(q[0], wallTop, q[1], 0, 1, 0, q[0], q[1], 0.78, 0.76, 0.72, 3);
          R.vert(p[0], wallTop, p[1], 0, 1, 0, p[0], p[1], 0.78, 0.76, 0.72, 3);
          const cr = (o1[0] - o0[0]) * (q[1] - o0[1]) - (o1[1] - o0[1]) * (q[0] - o0[0]);
          if (-cr >= 0) R.idx.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3); else R.idx.push(b0, b0 + 2, b0 + 1, b0, b0 + 3, b0 + 2);
        }
      }
    }
    return;
  }
  // pitched roof on the oriented bounding box (+ overhang; thin landmark parts such as a gable frontis get a coping)
  const ov = Math.min(0.35, 0.15 * Math.min(L, Wd));
  const ux = Math.cos(ang), uz = Math.sin(ang), vx = -uz, vz = ux;
  const hl = L / 2 + ov, hw = Wd / 2 + ov;
  const E = (su, sv) => [ax + ux * su * hl + vx * sv * hw, top - 0.15, az + uz * su * hl + vz * sv * hw];
  const E1 = E(-1, -1), E2 = E(1, -1), E3 = E(1, 1), E4 = E(-1, 1);
  const rl = roof === R_HIP ? Math.max(0, (L - Wd) / 2) : hl;
  const R1 = [ax - ux * rl, top + ridge, az - uz * rl], R2 = [ax + ux * rl, top + ridge, az + uz * rl];
  const slopeUV = (P3) => {
    // u along ridge, v up-slope distance → tiles run down the slope
    const dx = P3[0] - ax, dz = P3[2] - az;
    return [dx * ux + dz * uz, Math.abs(dx * vx + dz * vz) * -1.0 + (P3[1] - top) * 0.3];
  };
  const endUV = (P3) => {
    const dx = P3[0] - ax, dz = P3[2] - az;
    return [dx * vx + dz * vz, Math.abs(dx * ux + dz * uz) * -1.0 + (P3[1] - top) * 0.3];
  };
  const kind = (style === 4 || style === 6) && roof === R_GABLE && Wd > 10 ? 2 : 1; // big sheds → metal
  const re = [RC[0], RC[1], RC[2], kind];
  tri(R, E1, E2, R2, re, slopeUV); tri(R, E1, R2, R1, re, slopeUV);
  tri(R, E3, E4, R1, re, slopeUV); tri(R, E3, R1, R2, re, slopeUV);
  if (roof === R_HIP) {
    tri(R, E4, E1, R1, re, endUV);
    tri(R, E2, E3, R2, re, endUV);
  } else {
    // gable ends: vertical wall in the plane of the end wall, from the wall top up to the underside of the roof
    // (a pentagon: the roof eaves overhang it on both sides)
    const yE = Math.max(top, top + ridge - (ridge + 0.15) * (Wd / 2) / hw);
    for (const s of [-1, 1]) {
      const nx = ux * s, nz = uz * s, cu = s * L / 2;
      const Pg = (v, y) => [ax + ux * cu + vx * v, y, az + uz * cu + vz * v];
      const pts5 = [Pg(-Wd / 2, top), Pg(Wd / 2, top), Pg(Wd / 2, yE), Pg(0, top + ridge), Pg(-Wd / 2, yE)];
      const hs = [0, Wd, Wd, Wd / 2, 0];
      const ids = pts5.map((Q, k) => W.vert(Q[0], Q[1], Q[2], nx, 0, nz, hs[k], Q[1] - gref, Wd, fh, style + 14 * 16, fs));
      for (const [i0, i1, i2] of [[0, 1, 2], [0, 2, 3], [0, 3, 4]]) {
        const A = pts5[i0], Bq = pts5[i1], C = pts5[i2];
        const bx = Bq[0] - A[0], by = Bq[1] - A[1], bz = Bq[2] - A[2], cx = C[0] - A[0], cy = C[1] - A[1], cz = C[2] - A[2];
        const tnx = by * cz - bz * cy, tnz = bx * cy - by * cx;
        if (tnx * nx + tnz * nz > 0) W.idx.push(ids[i0], ids[i1], ids[i2]); else W.idx.push(ids[i0], ids[i2], ids[i1]);
      }
    }
  }
}

function buildChunk(c) {
  const first = P.chunkFirst[c], count = P.chunkCount[c];
  const W = new Buf(true), R = new Buf(), D = new Buf(true), K = new Buf(true);
  for (let i = first; i < first + count; i++) {
    try { buildPiece(i, W, R, D, K); } catch (e) { /* skip malformed piece */ }
  }
  return { chunk: c, walls: W.finish(), roofs: R.finish(), detail: D.finish(), bars: K.finish(), count };
}

self.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'init') {
    P = m.arrays;
    P.pmStride = Math.round(P.pm.length / (P.pf.length / 10));
    self.postMessage({ type: 'ready' });
  } else if (m.type === 'build') {
    // jobs: [chunk, bits]; bit 1 = shell (walls + roofs), bit 2 = balconies + railings
    const none = { pos: new Float32Array(0), nrm: new Int8Array(0), uv: new Float32Array(0), ex: new Float32Array(0), idx: new Uint16Array(0) };
    for (const [c, parts] of m.jobs) {
      const out = buildChunk(c);
      if (!(parts & 1)) { out.walls = none; out.roofs = none; }
      if (!(parts & 2)) { out.detail = none; out.bars = none; }
      const tr = [];
      for (const k of ['walls', 'roofs', 'detail', 'bars']) for (const a of Object.values(out[k])) if (a && a.byteLength && !tr.includes(a.buffer)) tr.push(a.buffer);
      self.postMessage({ type: 'chunk', parts, ...out }, tr);
    }
    self.postMessage({ type: 'batchDone', id: m.id });
  }
};
