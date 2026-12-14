// Main-thread manager for building chunks (built in a worker, streamed nearest-first).
import * as THREE from 'three';
import { gpuOnly, uploadNextFrame, lostGeometry, uploadsWaiting } from './gpuOnly.js';
import { Q } from '../core/quality.js';
import { makeFacadeMaterial, makeRoofMaterial, makeBalconyMaterial, facadeUniforms } from './buildingMaterials.js';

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
    this.detailDist = 170 * Q.ds;   // 3D balconies are shown on chunks closer than this (m; × quality tier)
    // streaming: shells (walls + roofs) of every chunk stay built; balconies and railings are built only for
    // chunks within detailBuild m of the camera and freed beyond detailDrop (hysteresis)
    this.detailBuild = 230 * Q.ds; this.detailDrop = 330 * Q.ds;
    this._tmpV = new THREE.Vector3();
    this.chunks = new Map();     // id -> {walls, roofs, detail, bars, detailBuilt}
    this.pendShell = new Set(); this.pendDetail = new Set();
    this._cx = 0; this._cz = 0; this._sx = Infinity; this._sz = Infinity;
    this.queue = [];
    this.busy = false;
    this.onProgress = null;
    this.total = 0;
    const c = this.meta.chunk;
    for (let i = 0; i < c.nx * c.nz; i++) if (pack.arrays.chunkCount[i] > 0) this.total++;
  }

  init() {
    return new Promise((resolve) => {
      this.worker = new Worker(new URL('./buildings.worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev) => this._onMsg(ev.data, resolve);
      const a = this.pack.arrays;
      const copy = {};
      for (const k of ['pf', 'pm', 'pi', 'rings', 'verts', 'chunkFirst', 'chunkCount', 'edgeFlags', 'fd', 'fdi', 'esh']) if (a[k]) copy[k] = a[k].slice();
      this.worker.postMessage({ type: 'init', arrays: copy }, Object.values(copy).map(v => v.buffer));
      // the worker has the geometry source; the main thread keeps only the chunk counts (pack buffer freed)
      this.pack.arrays = { chunkCount: this.pack.arrays.chunkCount.slice() };
    });
  }

  _onMsg(m, resolve) {
    if (m.type === 'ready') { resolve(); return; }
    if (m.type === 'chunk') {
      const id = m.chunk;
      let e = this.chunks.get(id);
      if (m.parts & 1) {
        this.pendShell.delete(id);
        e = { walls: null, roofs: null, detail: null, bars: null, detailBuilt: false };
        if (m.walls.idx.length) e.walls = this._mesh(m.walls, this.facadeMat, 'walls' + id);
        if (m.roofs.idx.length) e.roofs = this._mesh(m.roofs, this.roofMat, 'roofs' + id);
        this.chunks.set(id, e);
      }
      if (m.parts & 2) {
        this.pendDetail.delete(id);
        // the camera may have moved on while the worker was busy
        if (e && this._dist(id, this._cx, this._cz) < this.detailDrop) {
          if (m.detail.idx.length) { e.detail = this._mesh(m.detail, this.balcMat, 'balc' + id); e.detail.visible = false; }
          if (m.bars.idx.length) { e.bars = this._mesh(m.bars, this.barsMat, 'rail' + id); e.bars.visible = false; e.bars.castShadow = false; }
          e.detailBuilt = true;
        }
      }
      if (this.onProgress) this.onProgress(this.chunks.size, this.total);
    } else if (m.type === 'batchDone') {
      this.busy = false;
      this._pump();
    }
  }

  _dropDetail(e) {
    for (const k of ['detail', 'bars']) if (e[k]) { this.group.remove(e[k]); e[k].geometry.dispose(); e[k] = null; }
    e.detailBuilt = false;
  }

  _mesh(d, mat, name) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(d.nrm, 4, true));
    g.setAttribute('uv', new THREE.BufferAttribute(d.uv, 2));
    g.setAttribute('fex', new THREE.BufferAttribute(d.ex, 4));
    if (d.fc) g.setAttribute('fcol', new THREE.BufferAttribute(d.fc, 4, true));
    g.setIndex(new THREE.BufferAttribute(d.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    gpuOnly(g);
    const m = new THREE.Mesh(g, mat);
    m.castShadow = true; m.receiveShadow = true; m.name = name;
    m.matrixAutoUpdate = false;
    // walls and roofs: shown as the per-frame upload budget allows; balconies and railings are toggled by update()
    uploadNextFrame(m, { spread: mat === this.facadeMat || mat === this.roofMat });
    this.group.add(m);
    return m;
  }

  // horizontal distance from (x, z) to chunk id's square
  _dist(id, x, z) {
    const c = this.meta.chunk, i = id % c.nx, j = (id / c.nx) | 0, h = c.size / 2;
    const dx = Math.max(Math.abs(x - (c.x0 + (i + 0.5) * c.size)) - h, 0), dz = Math.max(Math.abs(z - (c.z0 + (j + 0.5) * c.size)) - h, 0);
    return Math.hypot(dx, dz);
  }

  // Work out what each chunk needs around (x, z) and queue it nearest first:
  // job bit 1 = shell (walls + roofs, every chunk), bit 2 = balconies + railings (near chunks only).
  requestAll(x, z) {
    this._cx = x; this._cz = z; this._sx = x; this._sz = z;
    const c = this.meta.chunk, list = [];
    for (let id = 0; id < c.nx * c.nz; id++) {
      if (!this.pack.arrays.chunkCount[id]) continue;
      const d = this._dist(id, x, z), e = this.chunks.get(id);
      if (e && e.detailBuilt && d > this.detailDrop) this._dropDetail(e);
      let job = 0;
      if (!e && !this.pendShell.has(id)) job |= 1;
      if (d < this.detailBuild && !(e && e.detailBuilt) && !this.pendDetail.has(id)) job |= 2;
      if (job) list.push([d, id, job]);
    }
    list.sort((a, b) => a[0] - b[0]);
    this.queue = list.map(v => [v[1], v[2]]);
    this._pump();
  }

  _pump() {
    if (this.busy || !this.queue.length) return;
    const jobs = this.queue.splice(0, 6);
    for (const [id, job] of jobs) { if (job & 1) this.pendShell.add(id); if (job & 2) this.pendDetail.add(id); }
    this.busy = true;
    this.worker.postMessage({ type: 'build', jobs });
  }

  // 3D facade detail (balconies) only near the camera; re-plan the streaming after every 16 m of movement
  update(camera) {
    const p = camera.position;
    this._cx = p.x; this._cz = p.z;
    if (Math.hypot(p.x - this._sx, p.z - this._sz) > 16) this.requestAll(p.x, p.z);
    for (const e of this.chunks.values()) {
      const m = e.detail || e.bars;
      if (!m) continue;
      const vis = m.geometry.boundingBox.distanceToPoint(p) < this.detailDist;
      if (e.detail) e.detail.visible = vis;
      if (e.bars) e.bars.visible = vis;
    }
  }

  // after a WebGL context loss: chunks uploaded before it have no CPU arrays left to re-upload; free them and let
  // the streaming rebuild them, nearest first (call from the canvas's webglcontextrestored, before the next frame)
  rebuildLost() {
    let n = 0;
    for (const [id, e] of [...this.chunks]) {
      const ms = [e.walls, e.roofs, e.detail, e.bars].filter(Boolean);
      if (!ms.some((m) => lostGeometry(m.geometry))) continue;
      // no dispose(): its GL buffers died with the old context (deleting them would only raise GL errors)
      for (const m of ms) this.group.remove(m);
      this.chunks.delete(id); n++;
    }
    this._sx = Infinity;          // re-plan on the next update
    return n;
  }

  // true once everything the camera at its current position needs is built (render harness waits on this)
  idle(camera) {
    if (camera) this.requestAll(camera.position.x, camera.position.z);
    return !this.busy && !this.queue.length && this.chunks.size >= this.total && !uploadsWaiting();
  }

  get done() { return !this.busy && !this.queue.length && this.chunks.size >= this.total && !uploadsWaiting(); }
}
