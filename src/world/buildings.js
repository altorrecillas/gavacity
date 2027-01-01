// Main-thread manager for the buildings (their geometry is built in a worker).
//
// Walls and roofs: the whole town is always up, in squares of 4 x 4 map chunks (smaller in the centre) with one mesh of
// walls and one of roofs each, in compact vertices (buildings.worker.js Pack), nearest first. Balconies and railings in
// 3D: by chunk, only near the camera.
// What lies on top of a flat roof (the roof itself, the inner side of its parapet and its coping) can only be seen from
// above its rim: every mesh keeps those triangles at the end of its index, lowest rim first, and update() draws as many
// as the height of the camera calls for. At street level that is a third of the triangles, in every pass.
import * as THREE from 'three';
import { gpuOnly, uploadNextFrame, lostMesh, uploadsWaiting, uploaded } from './gpuOnly.js';
import { Q } from '../core/quality.js';
import { makeFacadeMaterial, makeRoofMaterial, makeBalconyMaterial, facadeUniforms } from './buildingMaterials.js';

const CELL = 4;             // chunks on a side of a square ...
const CELL_MAX = 1300;      // ... cut in four when it holds more buildings than this (about 65,000 vertices of walls)

export class Buildings {
  constructor(pack) {
    this.pack = pack;
    this.meta = pack.meta;
    this.group = new THREE.Group();
    this.group.name = 'buildings';
    // facade sheets: 20 RGBA8 texels per record, 256 records per texture row
    const fd = pack.arrays.fd;
    const nrec = fd.length / 80, rows = Math.ceil(nrec / 256);
    const tex = new Uint8Array(256 * 20 * rows * 4); tex.set(fd);
    this.sheetTex = new THREE.DataTexture(tex, 256 * 20, rows, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.sheetTex.magFilter = this.sheetTex.minFilter = THREE.NearestFilter; this.sheetTex.generateMipmaps = false;
    this.sheetTex.needsUpdate = true;
    facadeUniforms.uFacadeTex.value = this.sheetTex;
    this.facadeMat = makeFacadeMaterial();
    this.roofMat = makeRoofMaterial();
    this.balcMat = makeBalconyMaterial(false);
    this.barsMat = makeBalconyMaterial(true);
    this.detailDist = 170 * Q.ds;   // 3D balconies are shown when closer than this (m; × quality tier)
    // ... built for the chunks within detailBuild m of the camera, and freed beyond detailDrop (hysteresis)
    this.detailBuild = 230 * Q.ds; this.detailDrop = 330 * Q.ds;
    this.chunks = new Map();        // id -> { box, meshes } of the chunk's balconies and railings
    this.pendDetail = new Set();
    this._cx = 0; this._cy = Infinity; this._cz = 0; this._sx = Infinity; this._sz = Infinity;
    this.queue = [];
    this.busy = false;
    this.onProgress = null;
    // the squares: { id, chunks, state (0 to build, 1 asked for, 2 built), meshes: [walls, roofs] }
    this.cells = [];
    const c = this.meta.chunk, n = pack.arrays.chunkCount;
    const cut = (i0, j0, k) => {
      const l = []; let sum = 0;
      for (let j = j0; j < Math.min(j0 + k, c.nz); j++) for (let i = i0; i < Math.min(i0 + k, c.nx); i++) { const id = j * c.nx + i; if (n[id] > 0) { l.push(id); sum += n[id]; } }
      if (sum > CELL_MAX && k > 1) { const h = k >> 1; for (const [a, b] of [[0, 0], [h, 0], [0, h], [h, h]]) cut(i0 + a, j0 + b, h); }
      else if (l.length) this.cells.push({ id: this.cells.length, chunks: l, state: 0, meshes: [] });
    };
    for (let j = 0; j < c.nz; j += CELL) for (let i = 0; i < c.nx; i += CELL) cut(i, j, CELL);
    this.total = this.cells.reduce((s, e) => s + e.chunks.length, 0);   // chunks with buildings, and how many are built
    this.built = 0;
  }

  init() {
    return new Promise((resolve) => {
      this.worker = new Worker(new URL('./buildings.worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev) => this._onMsg(ev.data, resolve);
      const a = this.pack.arrays;
      const copy = {};
      for (const k of ['pf', 'pm', 'pi', 'rings', 'verts', 'chunkFirst', 'chunkCount', 'edgeFlags', 'fd', 'fdi', 'esh']) if (a[k]) copy[k] = a[k].slice();
      this.worker.postMessage({ type: 'init', arrays: copy, grid: this.meta.chunk }, Object.values(copy).map(v => v.buffer));
      // the worker has the geometry source; the main thread keeps only the chunk counts (pack buffer freed)
      this.pack.arrays = { chunkCount: this.pack.arrays.chunkCount.slice() };
    });
  }

  _onMsg(m, resolve) {
    if (m.type === 'ready') { resolve(); return; }
    this.busy = false;
    if (m.type === 'cell') {
      const c = this.cells[m.cell];
      c.state = 2; this.built += c.chunks.length;
      c.meshes = [this._cellMesh(m.walls, m, this.facadeMat, 'walls' + c.id), this._cellMesh(m.roofs, m, this.roofMat, 'roofs' + c.id)].filter(Boolean);
      if (this.onProgress) this.onProgress(this.built, this.total);
    } else {
      this.pendDetail.delete(m.chunk);
      // the camera may have moved on while the worker was busy
      if (this._dist(m.chunk, this._cx, this._cz) < this.detailDrop) {
        const box = new THREE.Box3();
        for (const d of m.detail.length ? m.detail : m.bars) box.union(new THREE.Box3().setFromArray([...d.bound.slice(0, 6)]));
        this.chunks.set(m.chunk, { box, meshes: [...m.detail.map((d) => this._detailMesh(d, this.balcMat, 'balc' + m.chunk)), ...m.bars.map((d) => this._detailMesh(d, this.barsMat, 'rail' + m.chunk))] });
      }
    }
    this._pump();
  }

  _mesh(d, size, mat, name) {
    const g = new THREE.BufferGeometry(), b = d.bound;
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, size));
    g.setAttribute('normal', new THREE.BufferAttribute(d.nrm, 4, true));
    g.setAttribute('uv', new THREE.BufferAttribute(d.uv, 2));
    g.setAttribute('fex', new THREE.BufferAttribute(d.ex, 4));
    if (d.fc) g.setAttribute('fcol', new THREE.BufferAttribute(d.fc, 4, true));
    g.setIndex(new THREE.BufferAttribute(d.idx, 1));
    g.boundingBox = new THREE.Box3(new THREE.Vector3(b[0], b[1], b[2]), new THREE.Vector3(b[3], b[4], b[5]));
    g.boundingSphere = new THREE.Sphere(g.boundingBox.getCenter(new THREE.Vector3()), b[6]);
    const m = new THREE.Mesh(gpuOnly(g), mat);
    m.castShadow = m.receiveShadow = true; m.name = name;
    m.matrixAutoUpdate = false;
    this.group.add(m);
    return uploadNextFrame(m, { spread: true });         // (shown as the per-frame upload budget allows)
  }
  _cellMesh(d, { mid, scale }, mat, name) {
    if (!d.idx.length) return null;
    const m = this._mesh(d, 4, mat, name);
    m.position.fromArray(mid); m.scale.setScalar(scale); m.updateMatrix();
    Object.assign(m.userData, { base: d.base, rim: d.rim, above: d.above });
    this._height(m);
    return m;
  }
  _detailMesh(d, mat, name) {
    const m = this._mesh(d, 3, mat, name);
    if (mat === this.barsMat) m.castShadow = false;
    return m;
  }

  // draw what can be seen from the height of the camera: the roofs whose rim is under it. The same range holds while
  // the camera stays between two rims (lo, hi]
  _height(m) {
    const u = m.userData, y = this._cy;
    if (y > u.lo && y <= u.hi) return;
    const { base, rim, above } = u;
    let a = 0, b = rim.length;
    while (a < b) { const k = (a + b) >> 1; if (rim[k] < y) a = k + 1; else b = k; }
    u.lo = a ? rim[a - 1] : -Infinity; u.hi = a < rim.length ? rim[a] : Infinity;
    m.geometry.setDrawRange(0, base + (a ? above[a - 1] : 0));
  }

  _drop(id, dispose = true) {
    for (const m of this.chunks.get(id).meshes) { this.group.remove(m); if (dispose) m.geometry.dispose(); }
    this.chunks.delete(id);
  }

  // horizontal distance from (x, z) to chunk id's square
  _dist(id, x, z) {
    const c = this.meta.chunk, i = id % c.nx, j = (id / c.nx) | 0, h = c.size / 2;
    const dx = Math.max(Math.abs(x - (c.x0 + (i + 0.5) * c.size)) - h, 0), dz = Math.max(Math.abs(z - (c.z0 + (j + 0.5) * c.size)) - h, 0);
    return Math.hypot(dx, dz);
  }

  // Work out what is missing around (x, z) and queue it, nearest first: the squares, and the balconies of the closest
  // chunks (after the squares within 400 m).
  requestAll(x, z) {
    this._cx = x; this._cz = z; this._sx = x; this._sz = z;
    const list = [];
    for (const c of this.cells) {
      let near = Infinity;
      for (const id of c.chunks) {
        const d = this._dist(id, x, z), up = this.chunks.has(id);
        if (d < near) near = d;
        if (up && d > this.detailDrop) this._drop(id);
        else if (!up && d < this.detailBuild && !this.pendDetail.has(id)) list.push([400 + d, { type: 'detail', chunk: id }]);
      }
      if (c.state === 0) list.push([near, { type: 'cell', cell: c.id, chunks: c.chunks }]);
    }
    this.queue = list.sort((a, b) => a[0] - b[0]).map((v) => v[1]);
    this._pump();
  }

  // one job at a time: what the camera needs now never waits behind more than one
  _pump() {
    if (this.busy || !this.queue.length) return;
    const job = this.queue.shift();
    this.busy = true;
    if (job.type === 'cell') this.cells[job.cell].state = 1; else this.pendDetail.add(job.chunk);
    this.worker.postMessage(job);
  }

  // every frame: the roofs in sight, 3D facade detail (balconies) only near the camera; the streaming is planned again
  // after every 16 m of movement
  update(camera) {
    const p = camera.position;
    this._cx = p.x; this._cy = p.y; this._cz = p.z;
    if (Math.hypot(p.x - this._sx, p.z - this._sz) > 16) this.requestAll(p.x, p.z);
    for (const c of this.cells) for (const m of c.meshes) this._height(m);
    for (const e of this.chunks.values()) {
      const near = e.box.distanceToPoint(p) < this.detailDist;
      for (const m of e.meshes) if (!m.userData.spread) m.visible = near;
    }
  }

  // after a WebGL context loss: what was uploaded before it has no CPU arrays left to re-upload; free it and let the
  // streaming rebuild it, nearest first (call from the canvas's webglcontextrestored, before the next frame)
  rebuildLost() {
    let n = 0;
    // no dispose(): its GL buffers died with the old context (deleting them would only raise GL errors)
    for (const [id, e] of [...this.chunks]) if (e.meshes.some(lostMesh)) { this._drop(id, false); n++; }
    for (const c of this.cells) {
      if (!c.meshes.some(lostMesh)) continue;
      for (const m of c.meshes) this.group.remove(m);
      c.meshes = []; c.state = 0; this.built -= c.chunks.length; n += c.chunks.length;
    }
    this._sx = Infinity;          // re-plan on the next update
    return n;
  }

  // true once the buildings within r m of (x, z) are built and on the GPU, and nothing is left to do there of the
  // balconies already asked for (a game waits for it behind its loading screen)
  readyAround(x, z, r) {
    const near = (id) => this._dist(id, x, z) < r;
    for (const c of this.cells) if ((c.state !== 2 || !c.meshes.every(uploaded)) && c.chunks.some(near)) return false;
    if (this.queue.some((j) => j.type === 'detail' && near(j.chunk))) return false;
    for (const id of this.pendDetail) if (near(id)) return false;
    for (const [id, e] of this.chunks) if (near(id) && e.meshes.some((m) => m.userData.spread)) return false;
    return true;
  }

  // true once everything the camera at its current position needs is built (render harness waits on this)
  idle(camera) {
    if (camera) this.requestAll(camera.position.x, camera.position.z);
    return this.done;
  }

  get done() { return !this.busy && !this.queue.length && this.built >= this.total && !uploadsWaiting(); }
}
