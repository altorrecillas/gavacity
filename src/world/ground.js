// The ground under anything that stands or rolls on the map: its height (the terrain; roads lie on it, sidewalks
// and single-level paved platforms are SIDEWALK_H higher, as world/streets.worker.js draws them) and what it is.
// Sidewalks and carriageways are rasterised into 25 cm maps per 256 m chunk, only for the chunks something asks
// about (a few are kept). Needs the statics of world/collision.js (it keeps the sidewalk triangles and the roads).
//
//   const ground = new Ground(terrain, statics);
//   const y = ground.height(x, z);      // also leaves the surface kind in ground.kind
//   const y = ground.roll(x, z, dx, dz); // the same for a wheel rolling along (dx, dz): terrain creases smoothed out
//   ground.surface(x, z)                // SURF.ASPHALT | SIDEWALK | OFFROAD | PLATFORM
export const SURF = { ASPHALT: 0, SIDEWALK: 1, OFFROAD: 2, PLATFORM: 3 };    // odd = raised by SIDEWALK_H
export const SIDEWALK_H = 0.14;
const RES = 0.25, N = 1024;                 // 256 m / 0.25 m
const MOTOR_MAX = 8;                        // road classes with a carriageway (1 motorway … 8 living street)
const KEEP = 16;
const SEAM = 6;                       // cells: gaps up to 1.5 m between carriageways are filled

export class Ground {
  // decks: the bridge decks of the map (bridges.js, optional). Those marked as solid count as ground.
  constructor(terrain, statics, decks = null) {
    this.terrain = terrain; this.decks = decks;
    this.hf = terrain.near;
    this.sw = statics.sidewalks; this.rd = statics.roads;
    this.chunk = this.sw.chunk;
    this.tiles = new Map();                   // id -> { data: Uint8Array, used, ox, oz }
    this._tick = 0; this.kind = SURF.OFFROAD;
    // carriageways per chunk
    const c = this.chunk, R = this.rd.roads, P = this.rd.pts;
    this.roadsIn = Array.from({ length: c.nx * c.nz }, () => null);
    for (let i = 0; i < R.length / 10; i++) {
      const cls = R[i * 10 + 2];
      if (cls < 1 || cls > MOTOR_MAX) continue;
      const s = R[i * 10], n = R[i * 10 + 1], w = R[i * 10 + 3] / 100 / 2 + R[i * 10 + 4] / 100 + 0.5;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let k = s; k < s + n; k++) { x0 = Math.min(x0, P[k * 2]); x1 = Math.max(x1, P[k * 2]); z0 = Math.min(z0, P[k * 2 + 1]); z1 = Math.max(z1, P[k * 2 + 1]); }
      const i0 = Math.max(0, Math.floor((x0 - w - c.x0) / c.size)), i1 = Math.min(c.nx - 1, Math.floor((x1 + w - c.x0) / c.size));
      const j0 = Math.max(0, Math.floor((z0 - w - c.z0) / c.size)), j1 = Math.min(c.nz - 1, Math.floor((z1 + w - c.z0) / c.size));
      for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) (this.roadsIn[j * c.nx + ii] ||= []).push(i);
    }
  }

  _tile(id) {
    let t = this.tiles.get(id);
    if (t) { t.used = ++this._tick; return t; }
    const c = this.chunk, ci = id % c.nx, cj = (id / c.nx) | 0;
    const ox = c.x0 + ci * c.size, oz = c.z0 + cj * c.size;
    const data = new Uint8Array(N * N).fill(SURF.OFFROAD);
    // carriageways: each stretch is a rectangle with round ends
    const R = this.rd.roads, P = this.rd.pts;
    for (const i of this.roadsIn[id] || []) {
      const s = R[i * 10], n = R[i * 10 + 1], w = R[i * 10 + 3] / 100 / 2 + R[i * 10 + 4] / 100 + 0.3;
      for (let k = s; k < s + n - 1; k++) {
        const ax = P[k * 2] - ox, az = P[k * 2 + 1] - oz, bx = P[k * 2 + 2] - ox, bz = P[k * 2 + 3] - oz;
        const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1e-9;
        const u0 = Math.max(0, Math.floor((Math.min(ax, bx) - w) / RES)), u1 = Math.min(N - 1, Math.floor((Math.max(ax, bx) + w) / RES));
        const v0 = Math.max(0, Math.floor((Math.min(az, bz) - w) / RES)), v1 = Math.min(N - 1, Math.floor((Math.max(az, bz) + w) / RES));
        for (let v = v0; v <= v1; v++) {
          const pz = (v + 0.5) * RES;
          for (let u = u0; u <= u1; u++) {
            const px = (u + 0.5) * RES;
            let t2 = ((px - ax) * dx + (pz - az) * dz) / l2; t2 = t2 < 0 ? 0 : t2 > 1 ? 1 : t2;
            const ex = px - ax - dx * t2, ez = pz - az - dz * t2;
            if (ex * ex + ez * ez <= w * w) data[v * N + u] = SURF.ASPHALT;
          }
        }
      }
    }
    // seams: a strip under 1.5 m between two carriageways (the two lanes of a road drawn as separate lines) is road
    for (let pass = 0; pass < 2; pass++) for (let a = 0; a < N; a++) {
      let last = -1;
      for (let b = 0; b < N; b++) {
        const o = pass ? b * N + a : a * N + b;
        if (data[o] !== SURF.ASPHALT) continue;
        if (last >= 0 && b - last > 1 && b - last - 1 <= SEAM) for (let q = last + 1; q < b; q++) data[pass ? q * N + a : a * N + q] = SURF.ASPHALT;
        last = b;
      }
    }
    // sidewalks on top; kind 5 is a single-level paved platform (traffic drives on it), the rest is for walking
    const T = this.sw.tris, K = this.sw.kind, f = this.sw.first[id], cnt = this.sw.count[id];
    for (let k = f; k < f + cnt; k++) {
      const o = k * 6;
      rasterTri(data, (T[o] - ox) / RES, (T[o + 1] - oz) / RES, (T[o + 2] - ox) / RES, (T[o + 3] - oz) / RES, (T[o + 4] - ox) / RES, (T[o + 5] - oz) / RES,
        K && K[k] === 5 ? SURF.PLATFORM : SURF.SIDEWALK);
    }
    t = { data, used: ++this._tick, ox, oz };
    this.tiles.set(id, t);
    if (this.tiles.size > KEEP) {
      let old = null, ou = Infinity;
      for (const [k, v] of this.tiles) if (v.used < ou) { ou = v.used; old = k; }
      this.tiles.delete(old);
    }
    return t;
  }

  surface(x, z) {
    const c = this.chunk;
    const ci = Math.floor((x - c.x0) / c.size), cj = Math.floor((z - c.z0) / c.size);
    if (ci < 0 || cj < 0 || ci >= c.nx || cj >= c.nz) return SURF.OFFROAD;
    const t = this._tile(cj * c.nx + ci);
    const u = Math.min(N - 1, Math.max(0, Math.floor((x - t.ox) / RES))), v = Math.min(N - 1, Math.max(0, Math.floor((z - t.oz) / RES)));
    return t.data[v * N + u];
  }
  // the terrain, or the bridge deck over it when that deck is being driven on (no kerbs)
  level(x, z) {
    const h = this.terrain.heightAt(x, z), D = this.decks;
    if (D && D.anySolid) { const d = D.solidAt(x, z); if (d > h) return d; }
    return h;
  }
  // height under (x, z); leaves the surface kind in this.kind. The 14 cm step of sidewalks and platforms is spread
  // over a half-metre ramp (four samples of the 25 cm map): a wheel climbs a kerb instead of hitting a wall.
  height(x, z) {
    const c = this.chunk;
    const ci = Math.floor((x - c.x0) / c.size), cj = Math.floor((z - c.z0) / c.size);
    const h = this.level(x, z);
    if (ci < 0 || cj < 0 || ci >= c.nx || cj >= c.nz) { this.kind = SURF.OFFROAD; return h; }
    const t = this._tile(cj * c.nx + ci), d = t.data;
    const fu = (x - t.ox) / RES - 0.5, fv = (z - t.oz) / RES - 0.5;
    let u0 = Math.floor(fu), v0 = Math.floor(fv);
    const au = fu - u0, av = fv - v0;
    const u1 = u0 + 1 > N - 1 ? N - 1 : u0 + 1, v1 = v0 + 1 > N - 1 ? N - 1 : v0 + 1;
    if (u0 < 0) u0 = 0; if (v0 < 0) v0 = 0;
    const up = ((d[v0 * N + u0] & 1) * (1 - au) + (d[v0 * N + u1] & 1) * au) * (1 - av) + ((d[v1 * N + u0] & 1) * (1 - au) + (d[v1 * N + u1] & 1) * au) * av;
    this.kind = d[(av > 0.5 ? v1 : v0) * N + (au > 0.5 ? u1 : u0)];
    return h + SIDEWALK_H * up;
  }
  // height for a rolling wheel going along the unit direction (dx, dz); leaves the surface kind in this.kind. The
  // terrain is 4 m triangles and every crease between two of them (a centimetre of survey noise is a 1 % change of
  // slope) is a jolt at speed: at 160 km/h the wheel loads swing between nothing and twice the weight. So the wheel
  // reads the terrain averaged over 8 m along its way (a triangle window, nine samples), never more than 4 cm from
  // the real surface, which keeps crests, dips and retaining walls where they are drawn. Kerbs keep their ramp.
  roll(x, z, dx, dz) {
    const h = this.height(x, z), t0 = this.level(x, z);
    let s = 5 * t0;
    for (let k = 1; k < 5; k++) s += (5 - k) * (this.level(x - k * dx, z - k * dz) + this.level(x + k * dx, z + k * dz));
    const d = s / 25 - t0;
    return h + (d > 0.04 ? 0.04 : d < -0.04 ? -0.04 : d);
  }
  // terrain normal (without the kerb step); `out` is a THREE.Vector3
  normal(x, z, out) {
    const D = this.decks;
    if (D && D.anySolid && D.solidAt(x, z) > this.terrain.heightAt(x, z)) {      // on a deck: its own slope
      return out.set(this.level(x - 1, z) - this.level(x + 1, z), 2, this.level(x, z - 1) - this.level(x, z + 1)).normalize();
    }
    if (this.hf.contains(x, z)) return this.hf.normal(x, z, out);
    return out.set(0, 1, 0);
  }
}

function rasterTri(data, x0, y0, x1, y1, x2, y2, value) {
  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(N - 1, Math.ceil(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(N - 1, Math.ceil(Math.max(y0, y1, y2)));
  if (minX > maxX || minY > maxY) return;
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (Math.abs(area) < 1e-9) return;
  const s = area > 0 ? 1 : -1;
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      const w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) * s;
      const w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) * s;
      const w2 = ((x0 - px) * (y1 - py) - (x1 - px) * (y0 - py)) * s;
      if (w0 >= 0 && w1 >= 0 && w2 >= 0) data[y * N + x] = value;
    }
  }
}
