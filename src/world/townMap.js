// A plan of the town for the minimaps and overview maps of the games built on this map: the sea, parks and other
// ground areas, the building footprints (Catastro), the streets by class and real width, rivers and the railway;
// and, for any point, the street it is on, its neighbourhood and its town. Taken from the map packs before the
// engine consumes them (like collision.js), drawn with the canvas 2D API only (no WebGL, nothing downloaded).
//
//   const plan = extractTownMap({ bpack, vpack, ppack }, heightAt);   // before Buildings.init() / Streets.init()
//   plan.prepare(x0, z0, x1, z1, k, ms)  renders the missing tiles over a world rectangle at k px per metre,
//                                        nearest to its centre first, for up to ms milliseconds (call it each frame)
//   plan.draw(ctx, x0, z0, x1, z1, k)    draws them; ctx must already map world metres to pixels (any rotation).
//                                        Returns how many tiles were not ready (a coarser one stands in meanwhile)
//   plan.streetAt(x, z, hx, hz)          the street under a point: { name, cls, w } or null (a heading (hx, hz)
//                                        settles crossings: the street that runs along it wins)
//   plan.areaAt(x, z)                    the nearest neighbourhood label within 900 m: { name, x, z } or null
//   plan.townOf(name)                    'Gavà' | 'Viladecans' | 'Castelldefels' for a street name found in only one
//                                        of them (the street-name plates, tools/mapbuild/streetnames.py), else null
//   plan.townAt(x, z)                    the town most of the streets within 250 m belong to (or null)
//   plan.labels                          [{ x, z, rank, name }]: 0 town, 1–3 neighbourhoods, 5 parks, schools, …
//   plan.style                           the colours (TOWN_STYLE); change them before the first prepare()
//   plan.dispose()                       frees the tiles
//
// Tiles are 256 px squares (plus a 1 px gutter so rotated tiles meet without seams) of 32·2^n metres, cached
// (least recently used out) and drawn a few steps at a time (one chunk of buildings, a batch of streets…), so a
// tile of the whole town never stalls a frame. The paths are built once, on first use, in world coordinates.
// Map plane: x east, z south.

const P = 256, GUT = 1, PG = P + 2 * GUT;   // tile pixels, gutter
const BASE = 32;                            // smallest tile (m): 8 px per metre
const CELL = 32;                            // street index cell (m)
const TOWNS = ['Gavà', 'Viladecans', 'Castelldefels'];

export const TOWN_STYLE = {
  land: '#17191d', sea: '#0c2536', water: '#123a50', river: '#1d5170',
  park: '#1a3020', green: '#19291d', wood: '#172b1d', farm: '#1b1f19', beach: '#3d372b', pitch: '#1c3a24',
  clay: '#36281f', plaza: '#2a2c31', parking: '#212328', industrial: '#1e1e22', cemetery: '#1c241e',
  building: '#2f333b', casing: '#0e0f12', rail: '#62636c',
  // per road class (vectors.py RC): 1 motorway … 6 residential, 7 service, 8 living street, 9 pedestrian,
  // 10 footway, 11 track, 12 cycleway, 13 path
  road: [null, '#a3a7b0', '#989ca6', '#8d919b', '#858993', '#7a7e88', '#6c7079', '#575a62', '#555860', '#4b4e55', '#36383d', '#33353a', '#34383c', '#313337'],
};
// ground materials (vectors.py M) → style key
const AREA = { 2: 'plaza', 4: 'green', 5: 'park', 6: 'wood', 7: 'green', 8: 'beach', 9: 'beach', 10: 'farm', 13: 'water',
  14: 'pitch', 15: 'clay', 16: 'clay', 17: 'parking', 18: 'industrial', 20: 'cemetery', 21: 'plaza', 23: 'farm', 25: 'plaza',
  26: 'pitch', 27: 'water' };
const MIN_PX = [0, 2.2, 2.0, 1.8, 1.6, 1.3, 1.0, 0.8, 0.8, 0.8, 0.6, 0.6, 0.6, 0.6];   // narrowest stroke per class (px)

const newCanvas = (w, h) => {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
};
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function extractTownMap({ bpack, vpack, ppack }, heightAt) {
  const ch = bpack.meta.chunk, NC = ch.nx * ch.nz;
  const chunkOf = (x, z) => Math.min(ch.nz - 1, Math.max(0, Math.floor((z - ch.z0) / ch.size))) * ch.nx
    + Math.min(ch.nx - 1, Math.max(0, Math.floor((x - ch.x0) / ch.size)));
  // ---- building footprints, by the buildings pack's own chunks: absolute x, z per vertex and ring lengths
  const B = bpack.arrays, pf = B.pf, pi = B.pi, rings = B.rings, verts = B.verts;
  const bFirst = new Uint32Array(NC + 1), rFirst = new Uint32Array(NC + 1);
  let nv = 0, nr = 0;
  for (let c = 0; c < NC; c++) {
    const f = B.chunkFirst[c], n = B.chunkCount[c];
    for (let i = f; i < f + n; i++) for (let r = pi[i * 4]; r < pi[i * 4] + pi[i * 4 + 1]; r++) { nv += rings[r * 3 + 1]; nr++; }
  }
  const bxy = new Float32Array(nv * 2), blen = new Uint16Array(nr);
  nv = 0; nr = 0;
  for (let c = 0; c < NC; c++) {
    bFirst[c] = nv; rFirst[c] = nr;
    const f = B.chunkFirst[c], n = B.chunkCount[c];
    for (let i = f; i < f + n; i++) {
      const ax = pf[i * 10], az = pf[i * 10 + 1];
      for (let r = pi[i * 4]; r < pi[i * 4] + pi[i * 4 + 1]; r++) {
        const vs = rings[r * 3], cnt = rings[r * 3 + 1], sc = rings[r * 3 + 2] ? 0.1 : 0.01;
        for (let k = 0; k < cnt; k++) { bxy[nv * 2] = ax + verts[(vs + k) * 2] * sc; bxy[nv * 2 + 1] = az + verts[(vs + k) * 2 + 1] * sc; nv++; }
        blen[nr++] = cnt;
      }
    }
  }
  bFirst[NC] = nv; rFirst[NC] = nr;

  // ---- vector features (copied: the streets engine frees its pack)
  const V = vpack.arrays, S = vpack.meta.strides;
  const pts = V.pts.slice(), roads = V.roads.slice(), areas = V.areas.slice(), aRings = V.rings.slice();
  const rails = (V.rails || new Int32Array(0)).slice(), rivers = (V.waterways || new Int32Array(0)).slice();
  // features by chunk: every chunk their bounding box touches
  const byChunk = (count, bbox) => {
    const lists = Array.from({ length: NC }, () => []), bb = [0, 0, 0, 0];
    for (let i = 0; i < count; i++) {
      if (!bbox(i, bb)) continue;
      const c0 = chunkOf(bb[0], bb[1]), c1 = chunkOf(bb[2], bb[3]);
      for (let cz = Math.floor(c0 / ch.nx); cz <= Math.floor(c1 / ch.nx); cz++)
        for (let cx = c0 % ch.nx; cx <= c1 % ch.nx; cx++) lists[cz * ch.nx + cx].push(i);
    }
    return lists.map((l) => Int32Array.from(l));
  };
  const lineBox = (s, n, bb, pad = 0) => {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let k = s; k < s + n; k++) { const x = pts[k * 2], z = pts[k * 2 + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
    bb[0] = x0 - pad; bb[1] = z0 - pad; bb[2] = x1 + pad; bb[3] = z1 + pad;
    return n > 1;
  };
  const RS = S.roads, AS = S.areas, LS = S.rails, WS = S.waterways;
  const nRoads = roads.length / RS, nAreas = areas.length / AS;
  const roadsIn = byChunk(nRoads, (i, bb) => !(roads[i * RS + 6] & 4) && lineBox(roads[i * RS], roads[i * RS + 1], bb, roads[i * RS + 3] / 200));
  const areasIn = byChunk(nAreas, (i, bb) => {
    if (!AREA[areas[i * AS + 2]]) return false;
    const r = areas[i * AS];                                     // the first ring is the outline
    return lineBox(aRings[r * 2], aRings[r * 2 + 1], bb);
  });
  const railsIn = byChunk(rails.length / LS, (i, bb) => lineBox(rails[i * LS], rails[i * LS + 1], bb));
  const riversIn = byChunk(rivers.length / WS, (i, bb) => lineBox(rivers[i * WS], rivers[i * WS + 1], bb));

  // ---- street index: segments of the named streets (footways and paths only when nothing else is near)
  const segs = [];
  for (let i = 0; i < nRoads; i++) {
    const nm = roads[i * RS + 9], cls = roads[i * RS + 2];
    if (nm < 0 || cls > 13 || (roads[i * RS + 6] & 4)) continue;
    const s = roads[i * RS], n = roads[i * RS + 1];
    for (let k = s; k < s + n - 1; k++) segs.push(i, k);
  }
  const g = { x0: ch.x0, z0: ch.z0, nx: Math.ceil(ch.nx * ch.size / CELL), nz: Math.ceil(ch.nz * ch.size / CELL) };
  const cellCount = new Uint32Array(g.nx * g.nz + 1);
  const cellsOf = (j, f) => {
    const k = segs[j * 2 + 1];
    const ax = pts[k * 2], az = pts[k * 2 + 1], bx = pts[k * 2 + 2], bz = pts[k * 2 + 3];
    const cx0 = Math.max(0, Math.floor((Math.min(ax, bx) - g.x0) / CELL)), cx1 = Math.min(g.nx - 1, Math.floor((Math.max(ax, bx) - g.x0) / CELL));
    const cz0 = Math.max(0, Math.floor((Math.min(az, bz) - g.z0) / CELL)), cz1 = Math.min(g.nz - 1, Math.floor((Math.max(az, bz) - g.z0) / CELL));
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) f(cz * g.nx + cx);
  };
  const nSeg = segs.length / 2;
  for (let j = 0; j < nSeg; j++) cellsOf(j, (c) => cellCount[c + 1]++);
  for (let c = 0; c < g.nx * g.nz; c++) cellCount[c + 1] += cellCount[c];
  const cellSeg = new Int32Array(cellCount[g.nx * g.nz]), fill = cellCount.slice(0, -1);
  for (let j = 0; j < nSeg; j++) cellsOf(j, (c) => { cellSeg[fill[c]++] = j; });

  // ---- labels and the town of each street name
  const names = vpack.meta.names, labels = [];
  const L = V.labels || [];
  for (let i = 0; i < L.length; i += 4) labels.push({ x: L[i], z: L[i + 1], rank: L[i + 2], name: names[L[i + 3]] });
  const towns = new Map();
  for (const [nm, st] of (ppack && ppack.meta.streetNames) || []) {
    if (st > 2) continue;
    towns.set(nm, towns.has(nm) && towns.get(nm) !== st ? -1 : st);
  }
  return new TownMap({ ch, chunkOf, bxy, blen, bFirst, rFirst, pts, roads, areas, aRings, rails, rivers, RS, AS, LS, WS,
    roadsIn, areasIn, railsIn, riversIn, segs: Int32Array.from(segs), g, cellCount, cellSeg, names, labels, towns, heightAt });
}

export class TownMap {
  constructor(d) {
    Object.assign(this, d);
    this.style = { ...TOWN_STYLE };
    this.maxTiles = 48;
    this.tiles = new Map();           // 'm:tx:tz' → { cv, used }
    this.jobs = new Map();            // tiles being drawn: 'm:tx:tz' → { cv, steps, i }
    this.paths = new Map();           // 'b<chunk>' / 'r<road>' / 'a<area>' / 'l<rail>' / 'w<river>' → Path2D
    this.use = 0;
    this.stamp = 0;
    this.seen = { r: new Uint32Array(d.roads.length / d.RS), a: new Uint32Array(d.areas.length / d.AS),
      l: new Uint32Array(d.rails.length / d.LS), w: new Uint32Array(d.rivers.length / d.WS) };
    this.ok = typeof Path2D === 'function';
  }

  // tile size for a scale: the smallest whose pixels are at least as fine as the view's
  tileSize(k) {
    let m = BASE;
    while (m * 2 * k <= P && m < 8192) m *= 2;
    return m;
  }

  _key(m, tx, tz) { return m + ':' + tx + ':' + tz; }

  prepare(x0, z0, x1, z1, k, ms = 3) {
    if (!this.ok) return 0;
    const m = this.tileSize(k), cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, need = [];
    for (let tz = Math.floor(z0 / m); tz <= Math.floor(z1 / m); tz++)
      for (let tx = Math.floor(x0 / m); tx <= Math.floor(x1 / m); tx++)
        if (!this.tiles.has(this._key(m, tx, tz))) need.push([Math.hypot((tx + 0.5) * m - cx, (tz + 0.5) * m - cz), tx, tz]);
    if (!need.length) return 0;
    need.sort((a, b) => a[0] - b[0]);
    // tiles that this view no longer wants stop (at most three at a time are under way)
    const keep = new Set(need.slice(0, 3).map((n) => this._key(m, n[1], n[2])));
    for (const key of this.jobs.keys()) if (!keep.has(key)) this.jobs.delete(key);
    const t0 = now();
    let left = need.length, first = true;
    for (const [, tx, tz] of need) {
      const key = this._key(m, tx, tz);
      if (!keep.has(key)) break;
      let job = this.jobs.get(key);
      if (!job) { job = this._job(m, tx, tz); this.jobs.set(key, job); }
      while (job.i < job.steps.length && (first || now() - t0 <= ms)) { job.steps[job.i++](); first = false; }
      if (job.i < job.steps.length) break;
      this.jobs.delete(key);
      this._keep(key, job.cv);
      left--;
    }
    return left;
  }

  draw(ctx, x0, z0, x1, z1, k) {
    if (!this.ok) return 0;
    const m = this.tileSize(k), e = m * GUT / P, use = ++this.use;
    let missing = 0;
    for (let tz = Math.floor(z0 / m); tz <= Math.floor(z1 / m); tz++)
      for (let tx = Math.floor(x0 / m); tx <= Math.floor(x1 / m); tx++) {
        const t = this.tiles.get(this._key(m, tx, tz));
        if (t) { t.used = use; ctx.drawImage(t.cv, tx * m - e, tz * m - e, m + 2 * e, m + 2 * e); continue; }
        missing++;
        // meanwhile, the part of a coarser tile (up to four levels up)
        for (let M = m * 2, up = 0; up < 4; M *= 2, up++) {
          const px = Math.floor(tx * m / M), pz = Math.floor(tz * m / M), T = this.tiles.get(this._key(M, px, pz));
          if (!T) continue;
          T.used = use;
          const s = P / M, sx = GUT + (tx * m - px * M) * s, sz = GUT + (tz * m - pz * M) * s;
          ctx.drawImage(T.cv, sx, sz, m * s, m * s, tx * m, tz * m, m, m);
          break;
        }
      }
    return missing;
  }

  // ------------------------------------------------------------ one tile, as a list of steps
  _job(m, tx, tz) {
    const st = this.style, s = P / m, ox = tx * m - GUT / s, oz = tz * m - GUT / s, span = PG / s;
    const cv = this._canvas(), g = cv.getContext('2d'), steps = [];
    const chunks = this._chunks(ox, oz, ox + span, oz + span), stamp = ++this.stamp;
    const pick = (lists, seen, test) => {
      const out = [];
      for (const c of chunks) for (const i of lists[c]) if (seen[i] !== stamp) { seen[i] = stamp; if (!test || test(i)) out.push(i); }
      return out;
    };
    const R = this.roads, RS = this.RS, bridge = (i) => (R[i * RS + 6] & 2 ? 1 : 0);
    const as = pick(this.areasIn, this.seen.a).sort((a, b) => this.areas[a * this.AS + 3] - this.areas[b * this.AS + 3]);
    const ws = pick(this.riversIn, this.seen.w);
    const rs = pick(this.roadsIn, this.seen.r, (i) => R[i * RS + 2] < 10 || s >= 1.2)      // footways and paths only close up
      .sort((a, b) => bridge(a) - bridge(b) || R[b * RS + 2] - R[a * RS + 2]);              // the small ones first, bridges last
    const ls = pick(this.railsIn, this.seen.l);
    const world = () => { g.setTransform(s, 0, 0, s, -ox * s, -oz * s); g.lineJoin = 'round'; g.lineCap = 'round'; };
    const batches = (list, n, f) => { for (let i = 0; i < list.length; i += n) { const part = list.slice(i, i + n); steps.push(() => { world(); f(part); }); } };
    steps.push(() => {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.fillStyle = st.land; g.fillRect(0, 0, PG, PG);
      this._sea(g, ox, oz, span);
    });
    // ground areas, lowest priority first
    batches(as, 60, (part) => { for (const i of part) { g.fillStyle = st[AREA[this.areas[i * this.AS + 2]]]; g.fill(this._area(i), 'evenodd'); } });
    batches(ws, 80, (part) => {
      g.strokeStyle = st.river;
      for (const i of part) { g.lineWidth = Math.max(this.rivers[i * this.WS + 2] / 100, 1 / s); g.stroke(this._line('w', i, this.rivers, this.WS)); }
    });
    // buildings, a chunk at a time
    for (const c of chunks) if (this.rFirst[c + 1] > this.rFirst[c]) steps.push(() => { world(); g.fillStyle = st.building; g.fill(this._buildings(c), 'evenodd'); });
    // streets at their real width (never thinner than a pixel or so); bridges over a dark edge
    batches(rs, 150, (part) => {
      for (const i of part) {
        const cls = R[i * RS + 2], w = Math.max(R[i * RS + 3] / 100, MIN_PX[cls] / s), p = this._line('r', i, R, RS);
        if (bridge(i)) { g.strokeStyle = st.casing; g.lineWidth = w + 2.2 / s; g.stroke(p); }
        g.strokeStyle = st.road[cls]; g.lineWidth = w; g.stroke(p);
      }
    });
    // railway: a dashed line
    batches(ls, 80, (part) => {
      g.strokeStyle = st.rail; g.lineWidth = Math.max(1.4, 2.2 * s) / s; g.setLineDash([Math.max(4, 9 * s) / s, Math.max(3, 6 * s) / s]);
      for (const i of part) g.stroke(this._line('l', i, this.rails, this.LS));
      g.setLineDash([]);
    });
    return { cv, steps, i: 0 };
  }
  // a canvas for a new tile: a fresh one, or the one of the least recently used tile once the cache is full
  _canvas() {
    if (this.tiles.size + this.jobs.size < this.maxTiles || !this.tiles.size) return newCanvas(PG, PG);
    let old = null;
    for (const e of this.tiles) if (!old || e[1].used < old[1].used) old = e;
    this.tiles.delete(old[0]);
    return old[1].cv;
  }
  _keep(key, cv) { this.tiles.set(key, { cv, used: this.use }); }

  // the sea: where the ground is below sea level, from the height field (8 px cells, smoothed)
  _sea(g, ox, oz, span) {
    if (!this.heightAt) return;
    const n = Math.ceil(PG / 8) + 1, step = span / (n - 1);
    let any = false;
    const img = this._seaImg || (this._seaImg = { cv: newCanvas(n, n), n });
    const ig = img.cv.getContext('2d'), data = ig.createImageData(n, n), d = data.data;
    const c = this.style.sea, r = parseInt(c.slice(1, 3), 16), gg = parseInt(c.slice(3, 5), 16), b = parseInt(c.slice(5, 7), 16);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const h = this.heightAt(ox + i * step, oz + j * step), a = Math.max(0, Math.min(1, 0.5 - h * 2.5));
      const o = (j * n + i) * 4;
      d[o] = r; d[o + 1] = gg; d[o + 2] = b; d[o + 3] = a * 255;
      if (a > 0) any = true;
    }
    if (!any) return;
    ig.putImageData(data, 0, 0);
    g.imageSmoothingEnabled = true;
    const px = PG / (n - 1);
    g.drawImage(img.cv, -px / 2, -px / 2, PG + px, PG + px);
  }

  _chunks(x0, z0, x1, z1) {
    const ch = this.ch, out = [];
    const cx0 = Math.max(0, Math.floor((x0 - ch.x0) / ch.size)), cx1 = Math.min(ch.nx - 1, Math.floor((x1 - ch.x0) / ch.size));
    const cz0 = Math.max(0, Math.floor((z0 - ch.z0) / ch.size)), cz1 = Math.min(ch.nz - 1, Math.floor((z1 - ch.z0) / ch.size));
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) out.push(cz * ch.nx + cx);
    return out;
  }
  _buildings(c) {
    const key = 'b' + c;
    let p = this.paths.get(key);
    if (p) return p;
    p = new Path2D();
    const xy = this.bxy;
    let v = this.bFirst[c];
    for (let r = this.rFirst[c]; r < this.rFirst[c + 1]; r++) {
      const n = this.blen[r];
      p.moveTo(xy[v * 2], xy[v * 2 + 1]);
      for (let k = 1; k < n; k++) p.lineTo(xy[(v + k) * 2], xy[(v + k) * 2 + 1]);
      p.closePath();
      v += n;
    }
    this.paths.set(key, p);
    return p;
  }
  _line(tag, i, rec, stride) {
    const key = tag + i;
    let p = this.paths.get(key);
    if (p) return p;
    p = new Path2D();
    const s = rec[i * stride], n = rec[i * stride + 1], q = this.pts;
    p.moveTo(q[s * 2], q[s * 2 + 1]);
    for (let k = s + 1; k < s + n; k++) p.lineTo(q[k * 2], q[k * 2 + 1]);
    this.paths.set(key, p);
    return p;
  }
  _area(i) {
    const key = 'a' + i;
    let p = this.paths.get(key);
    if (p) return p;
    p = new Path2D();
    const r0 = this.areas[i * this.AS], rc = this.areas[i * this.AS + 1], q = this.pts;
    for (let r = r0; r < r0 + rc; r++) {
      const s = this.aRings[r * 2], n = this.aRings[r * 2 + 1];
      p.moveTo(q[s * 2], q[s * 2 + 1]);
      for (let k = s + 1; k < s + n; k++) p.lineTo(q[k * 2], q[k * 2 + 1]);
      p.closePath();
    }
    this.paths.set(key, p);
    return p;
  }

  // ------------------------------------------------------------ questions
  streetAt(x, z, hx = 0, hz = 0) {
    const g = this.g, q = this.pts, R = this.roads, RS = this.RS;
    const cx = Math.floor((x - g.x0) / CELL), cz = Math.floor((z - g.z0) / CELL);
    const hl = Math.hypot(hx, hz) || 1;
    let best = null, bs = Infinity;
    for (let jz = cz - 1; jz <= cz + 1; jz++) for (let jx = cx - 1; jx <= cx + 1; jx++) {
      if (jx < 0 || jz < 0 || jx >= g.nx || jz >= g.nz) continue;
      const c = jz * g.nx + jx;
      for (let e = this.cellCount[c]; e < this.cellCount[c + 1]; e++) {
        const j = this.cellSeg[e], i = this.segs[j * 2], k = this.segs[j * 2 + 1];
        const ax = q[k * 2], az = q[k * 2 + 1], dx = q[k * 2 + 2] - ax, dz = q[k * 2 + 3] - az, L2 = dx * dx + dz * dz;
        if (!L2) continue;
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2));
        const d = Math.hypot(ax + dx * u - x, az + dz * u - z), cls = R[i * RS + 2], half = R[i * RS + 3] / 200;
        if (d > half + 12) continue;
        let sc = d / (half + 4) + (cls >= 10 ? 1.5 : 0);
        if (hx || hz) sc += 0.9 * (1 - Math.abs(dx * hx + dz * hz) / (Math.sqrt(L2) * hl));
        if (sc < bs) { bs = sc; best = i; }
      }
    }
    if (best === null) return null;
    return { name: this.names[R[best * RS + 9]], cls: R[best * RS + 2], w: R[best * RS + 3] / 100 };
  }
  townAt(x, z) {
    const key = Math.floor(x / 128) + ',' + Math.floor(z / 128), cache = this._townAt || (this._townAt = new Map());
    if (cache.has(key)) return cache.get(key);
    const g = this.g, R = this.roads, RS = this.RS, n = [0, 0, 0], seen = new Set();
    const cx = Math.floor((x - g.x0) / CELL), cz = Math.floor((z - g.z0) / CELL), r = Math.ceil(250 / CELL);
    for (let jz = Math.max(0, cz - r); jz <= Math.min(g.nz - 1, cz + r); jz++)
      for (let jx = Math.max(0, cx - r); jx <= Math.min(g.nx - 1, cx + r); jx++) {
        const c = jz * g.nx + jx;
        for (let e = this.cellCount[c]; e < this.cellCount[c + 1]; e++) {
          const i = this.segs[this.cellSeg[e] * 2];
          if (seen.has(i)) continue;
          seen.add(i);
          const t = this.towns.get(this.names[R[i * RS + 9]]);
          if (t >= 0) n[t]++;
        }
      }
    const best = n[0] + n[1] + n[2] ? TOWNS[n.indexOf(Math.max(...n))] : null;
    cache.set(key, best);
    return best;
  }
  areaAt(x, z) {
    let best = null, bd = 900;
    for (const l of this.labels) {
      if (l.rank < 1 || l.rank > 3) continue;
      const d = Math.hypot(l.x - x, l.z - z);
      if (d < bd) { bd = d; best = l; }
    }
    return best;
  }
  townOf(name) {
    const t = this.towns.get(name);
    return t === undefined || t < 0 ? null : TOWNS[t];
  }

  dispose() { this.tiles.clear(); this.jobs.clear(); this.paths.clear(); }
}
