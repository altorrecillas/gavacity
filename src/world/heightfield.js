// CPU-side height sampling (shared by gameplay physics, rendering setup and the streets worker).

// Retaining-wall cells (tools/mapbuild retaining_feet → assets/map/feet.bin.gz, records i, j, lx, lz, c): a 4 m grid
// cell crossed by a retaining wall is not one ramp but two flat pieces split on the wall line lx*x + lz*z = c, the
// street in front (side >= 0, (lx, lz) points to the low side) and the terrace behind. Each piece is the cell polygon
// on its side: the corner nodes and the line's crossings of the cell edges, a crossing at the height of its edge's
// corner on that side. The terrain shader discards the grid triangles of these cells and terrain.js draws the pieces.
export function footPoly(f, ix, iz, hAt, x0, z0, step, front) {
  const P = [[ix, iz], [ix + 1, iz], [ix + 1, iz + 1], [ix, iz + 1]].map(([i, j]) => {
    const x = x0 + i * step, z = z0 + j * step;
    return [x, hAt(i, j), z, f.lx * x + f.lz * z - f.c];
  });
  const out = [];
  for (let k = 0; k < 4; k++) {
    const a = P[k], b = P[(k + 1) & 3];
    const ina = front ? a[3] >= 0 : a[3] < 0;
    if (ina) out.push([a[0], a[1], a[2]]);
    if ((a[3] >= 0) !== (b[3] >= 0)) {
      const t = a[3] / (a[3] - b[3]);
      out.push([a[0] + (b[0] - a[0]) * t, ina ? a[1] : b[1], a[2] + (b[2] - a[2]) * t]);
    }
  }
  return out;
}

// height on a retaining-wall cell: the piece on the point's side, fan-triangulated from its first vertex
// (the same triangles terrain.js draws)
export function footHeight(f, ix, iz, hAt, x0, z0, step, x, z) {
  const P = footPoly(f, ix, iz, hAt, x0, z0, step, f.lx * x + f.lz * z - f.c >= 0);
  for (let k = 1; k + 1 < P.length; k++) {
    const a = P[0], b = P[k], c = P[k + 1];
    const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    if (Math.abs(d) < 1e-9) continue;
    const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
    const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
    const w = 1 - u - v;
    if (u >= -1e-6 && v >= -1e-6 && w >= -1e-6) return u * a[1] + v * b[1] + w * c[1];
  }
  let s = 0;
  for (const p of P) s += p[1];
  return P.length ? s / P.length : hAt(ix, iz);
}

// height of the requested side's piece at (x, z), also where (x, z) lies on the other side: the piece itself on its
// own side, else the least-squares plane through the requested piece's outline (a flat slab draped across the wall
// line, e.g. a sidewalk polygon drawn a metre past it, keeps to one level instead of climbing the wall)
export function footSideHeight(f, ix, iz, hAt, x0, z0, step, x, z, front) {
  if ((f.lx * x + f.lz * z - f.c >= 0) === front) return footHeight(f, ix, iz, hAt, x0, z0, step, x, z);
  const P = footPoly(f, ix, iz, hAt, x0, z0, step, front);
  if (!P.length) return footHeight(f, ix, iz, hAt, x0, z0, step, x, z);
  const ox = x0 + ix * step, oz = z0 + iz * step;
  let n = 0, sx = 0, sz = 0, sh = 0, sxx = 0, szz = 0, sxz = 0, sxh = 0, szh = 0;
  for (const p of P) {
    const u = p[0] - ox, v = p[2] - oz;
    n++; sx += u; sz += v; sh += p[1]; sxx += u * u; szz += v * v; sxz += u * v; sxh += u * p[1]; szh += v * p[1];
  }
  // centred normal equations for h = m + b (u - mu) + c (v - mv); a tiny ridge keeps a degenerate outline flat
  const mu = sx / n, mv = sz / n, mh = sh / n;
  const cxx = sxx / n - mu * mu + 1e-3, czz = szz / n - mv * mv + 1e-3, cxz = sxz / n - mu * mv;
  const cxh = sxh / n - mu * mh, czh = szh / n - mv * mh;
  const det = cxx * czz - cxz * cxz;
  const b = (cxh * czz - czh * cxz) / det, c = (czh * cxx - cxh * cxz) / det;
  return mh + b * (x - ox - mu) + c * (z - oz - mv);
}

// records (Float32Array of i, j, lx, lz, c) → Map keyed by iz * nx + ix
export function feetMap(arr, nx) {
  const m = new Map();
  for (let k = 0; k + 4 < arr.length; k += 5) m.set(arr[k + 1] * nx + arr[k], { lx: arr[k + 2], lz: arr[k + 3], c: arr[k + 4] });
  return m;
}

export class HeightField {
  constructor(info, u16, offset, scale) {
    this.x0 = info.x0; this.z0 = info.z0; this.step = info.step;
    this.nx = info.nx; this.nz = info.nz;
    const h = new Float32Array(u16.length);
    const inv = 1 / scale;
    for (let i = 0; i < u16.length; i++) h[i] = u16[i] * inv - offset;
    this.h = h;
    this.x1 = this.x0 + (this.nx - 1) * this.step;
    this.z1 = this.z0 + (this.nz - 1) * this.step;
    this.feet = null; this.feetArr = null;
    this._hAt = (i, j) => this.at(i, j);
  }
  setFeet(arr) { this.feetArr = arr; this.feet = arr && arr.length ? feetMap(arr, this.nx) : null; }
  contains(x, z) { return x >= this.x0 && x <= this.x1 && z >= this.z0 && z <= this.z1; }
  at(ix, iz) {
    ix = ix < 0 ? 0 : ix >= this.nx ? this.nx - 1 : ix;
    iz = iz < 0 ? 0 : iz >= this.nz ? this.nz - 1 : iz;
    return this.h[iz * this.nx + ix];
  }
  // Matches the GPU triangulation (diagonal from (i,j) to (i+1,j+1)), and the split retaining-wall cells.
  sample(x, z) {
    const gx = (x - this.x0) / this.step, gz = (z - this.z0) / this.step;
    const ix = Math.floor(gx), iz = Math.floor(gz);
    if (this.feet) {
      const f = this.feet.get(iz * this.nx + ix);
      if (f && ix >= 0 && ix < this.nx - 1) return footHeight(f, ix, iz, this._hAt, this.x0, this.z0, this.step, x, z);
    }
    const fx = gx - ix, fz = gz - iz;
    const h00 = this.at(ix, iz), h10 = this.at(ix + 1, iz), h01 = this.at(ix, iz + 1), h11 = this.at(ix + 1, iz + 1);
    if (fx >= fz) return h00 + (h10 - h00) * fx + (h11 - h10) * fz;
    return h00 + (h11 - h01) * fx + (h01 - h00) * fz;
  }
  normal(x, z, out) {
    const e = this.step;
    const hl = this.sample(x - e, z), hr = this.sample(x + e, z), hd = this.sample(x, z - e), hu = this.sample(x, z + e);
    out.set(hl - hr, 2 * e, hd - hu).normalize();
    return out;
  }
}
