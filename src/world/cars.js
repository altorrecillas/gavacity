// Parked cars at the positions the ICGC LiDAR (2022) measured, drawn as instanced generic models
// (assets/models/cars.glb, built by tools/blender/build_cars.py). The material slots of each
// type/LOD are merged into one geometry with per-vertex colour + PBR values: one draw call each.
// cars.setHidden(list) leaves some out (a game with traffic hides the parked cars that stand in a lane,
// roadGraph.parkedInLanes: cars the survey caught moving); setHidden(null) shows them all again (the default).
import * as THREE from 'three';
import { Q } from '../core/quality.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeCarMaterial, CAR_PBR, CAR_COLOURS } from './carMaterials.js';

const TYPES = ['city', 'hatch', 'sedan', 'suv', 'van'];
const LOD_D = [35, 130, 450];   // × Q.ds (quality tier)

// the colour seen on the ortho (roof, washed by the haze) → the nearest usual paint
function nearestPaint(rgb) {
  const r = (rgb >> 16) & 255, g = (rgb >> 8) & 255, b = rgb & 255;
  const L = (r + g + b) / 3, sat = (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(1, Math.max(r, g, b));
  let best = CAR_COLOURS[0][0], bd = 1e9;
  for (const [hex] of CAR_COLOURS) {
    const pr = (hex >> 16) & 255, pg = (hex >> 8) & 255, pb = hex & 255;
    const pL = (pr + pg + pb) / 3, ps = (Math.max(pr, pg, pb) - Math.min(pr, pg, pb)) / Math.max(1, Math.max(pr, pg, pb));
    // compare chroma direction and lightness separately: aerial colours are flatter and lighter than the paint
    const d = (L - pL * 0.85 - 18) ** 2 * 0.6 + ((r - L) - (pr - pL) * 0.7) ** 2 + ((g - L) - (pg - pL) * 0.7) ** 2 + ((b - L) - (pb - pL) * 0.7) ** 2
      + (sat < 0.12 && ps > 0.3 ? 4000 : 0);
    if (d < bd) { bd = d; best = hex; }
  }
  return best;
}

function pickColour(r) {
  let tot = 0;
  for (const [, w] of CAR_COLOURS) tot += w;
  let a = r * tot;
  for (const [hex, w] of CAR_COLOURS) { if ((a -= w) <= 0) return hex; }
  return CAR_COLOURS[0][0];
}

export class Cars {
  constructor(pack, terrain) {
    this.meta = pack.meta;
    this.data = pack.arrays.cars;
    this.first = pack.arrays.chunkFirst;
    this.count = pack.arrays.chunkCount;
    const st = this.meta.stride, N = this.data.length / st;
    this.N = N;
    this.mat = new Float32Array(N * 16);
    this.col = new Float32Array(N * 3);
    this.y = new Float32Array(N);
    this.perType = new Array(TYPES.length).fill(0);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    const e = new THREE.Euler(0, 0, 0, 'YXZ'), c = new THREE.Color();
    for (let i = 0; i < N; i++) {
      const o = i * st;
      const x = this.data[o], z = this.data[o + 1], hd = this.data[o + 2], ty = this.data[o + 3] | 0, rnd = this.data[o + 4];
      this.perType[ty]++;
      // sit on the ground: average height under the wheels, pitch/roll from the slope
      const fx = Math.cos(hd), fz = Math.sin(hd);
      const hf = terrain.heightAt(x + fx * 1.3, z + fz * 1.3), hb = terrain.heightAt(x - fx * 1.3, z - fz * 1.3);
      const hl = terrain.heightAt(x + fz * 0.8, z - fx * 0.8), hr = terrain.heightAt(x - fz * 0.8, z + fx * 0.8);
      const y = (hf + hb + hl + hr) / 4;
      this.y[i] = y;
      // model frame: +X forward, +Z right; yaw = -heading, then pitch about the lateral axis (nose up if uphill)
      q.setFromEuler(e.set(0, -hd, Math.atan2(hf - hb, 2.6), 'YXZ'));
      m4.compose(p.set(x, y, z), q, one);
      m4.toArray(this.mat, i * 16);
      const rgb = st >= 8 ? this.data[o + 7] : 0;
      c.setHex(rgb > 0 ? nearestPaint(rgb) : pickColour(rnd));
      this.col[i * 3] = c.r; this.col[i * 3 + 1] = c.g; this.col[i * 3 + 2] = c.b;
    }
    this.group = new THREE.Group(); this.group.name = 'cars';
    this._frustum = new THREE.Frustum(); this._pm = new THREE.Matrix4(); this._box = new THREE.Box3();
    this._last = new THREE.Vector3(1e9, 0, 0); this._lastQ = new THREE.Quaternion();
    this.visible = 0;
    this.hidden = null;           // Uint8Array per car (1: not drawn), or null
  }

  // parked cars (indices into the pack) not to draw; null or an empty list: all of them
  setHidden(list) {
    if (!list || !list.length) this.hidden = null;
    else { this.hidden = new Uint8Array(this.N); for (const i of list) if (i >= 0 && i < this.N) this.hidden[i] = 1; }
    this._last.set(1e9, 0, 0);
  }

  async load(url) {
    const gltf = await new GLTFLoader().loadAsync(url);
    const mat = makeCarMaterial();
    const col = new THREE.Color();
    gltf.scene.updateMatrixWorld(true);
    this.meshes = TYPES.map(() => []);   // [type][lod] = {parts:[InstancedMesh], im, ic, cap, n}
    for (let t = 0; t < TYPES.length; t++) {
      for (let lod = 0; lod < 3; lod++) {
        const node = gltf.scene.getObjectByName(`car_${TYPES[t]}_lod${lod}`);
        const cap = Math.max(1, Math.min(this.perType[t], lod === 0 ? 400 : lod === 1 ? 1500 : this.perType[t]));
        const im = new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16).setUsage(THREE.DynamicDrawUsage);
        const ic = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
        const parts = [];
        if (node) {
          // geometry in the car's own frame (drop the node's layout offset in the glb), slots → vertex attributes
          const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
          const geos = [];
          node.traverse((o) => {
            if (!o.isMesh) return;
            let g = o.geometry.clone();
            for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
            if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
            g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
            const pbr = CAR_PBR[o.material && o.material.name] || CAR_PBR.trim;
            const n = g.attributes.position.count;
            const c = new Float32Array(n * 3), a = new Float32Array(n * 4);
            col.setHex(pbr[0]);
            for (let i = 0; i < n; i++) {
              c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b;
              a[i * 4] = pbr[1]; a[i * 4 + 1] = pbr[2]; a[i * 4 + 2] = pbr[3]; a[i * 4 + 3] = pbr[4];
            }
            g.setAttribute('color', new THREE.BufferAttribute(c, 3));
            g.setAttribute('aPbr', new THREE.BufferAttribute(a, 4));
            geos.push(g);
          });
          const geo = mergeGeometries(geos, false);
          const m = new THREE.InstancedMesh(geo, mat, cap);
          m.instanceMatrix = im; m.instanceColor = ic;
          // (hidden while empty: three prepares and issues a draw for an instanced mesh even with no instances;
          // userData.compilar: compile its shaders ahead anyway)
          m.count = 0; m.frustumCulled = false; m.visible = false; m.userData.compilar = true;
          m.castShadow = lod < 2; m.receiveShadow = lod < 2;
          m.name = `car_${TYPES[t]}_${lod}`;
          this.group.add(m); parts.push(m);
        }
        this.meshes[t].push({ parts, im, ic, cap, n: 0 });
      }
    }
    this.ready = true;
  }

  update(camera, force = false) {
    if (!this.ready) return;
    const cp = camera.position;
    if (!force && cp.distanceToSquared(this._last) < 1 && camera.quaternion.angleTo(this._lastQ) < 0.02) return;
    this._last.copy(cp); this._lastQ.copy(camera.quaternion);
    camera.updateMatrixWorld();
    this._pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._pm, camera.coordinateSystem, camera.reversedDepth);
    for (const row of this.meshes) for (const e of row) e.n = 0;
    const c = this.meta.chunk, st = this.meta.stride, D = this.data;
    const ds = Q.ds, L0 = (LOD_D[0] * ds) ** 2, L1 = (LOD_D[1] * ds) ** 2, L2 = (LOD_D[2] * ds) ** 2;
    const reach = LOD_D[2] * ds + c.size;
    const i0 = Math.max(0, Math.floor((cp.x - reach - c.x0) / c.size)), i1 = Math.min(c.nx - 1, Math.floor((cp.x + reach - c.x0) / c.size));
    const j0 = Math.max(0, Math.floor((cp.z - reach - c.z0) / c.size)), j1 = Math.min(c.nz - 1, Math.floor((cp.z + reach - c.z0) / c.size));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const id = j * c.nx + i, n = this.count[id];
      if (!n) continue;
      const bx = c.x0 + i * c.size, bz = c.z0 + j * c.size;
      const dxc = Math.max(0, Math.abs(cp.x - (bx + c.size / 2)) - c.size / 2), dzc = Math.max(0, Math.abs(cp.z - (bz + c.size / 2)) - c.size / 2);
      if (dxc * dxc + dzc * dzc > L2) continue;
      if (dxc * dxc + dzc * dzc > 60 * 60) {
        this._box.min.set(bx, -50, bz); this._box.max.set(bx + c.size, 400, bz + c.size);
        if (!this._frustum.intersectsBox(this._box)) continue;
      }
      const f = this.first[id];
      const hid = this.hidden;
      for (let k = f; k < f + n; k++) {
        if (hid !== null && hid[k]) continue;
        const o = k * st;
        const dx = D[o] - cp.x, dz = D[o + 1] - cp.z, dy = this.y[k] - cp.y;
        const d2 = dx * dx + dz * dz + dy * dy;
        if (d2 > L2) continue;
        const lod = d2 < L0 ? 0 : d2 < L1 ? 1 : 2;
        const e = this.meshes[D[o + 3] | 0][lod];
        if (e.n >= e.cap) continue;
        // (copied value by value: a subarray per instance is an object for the garbage collector, every update)
        const M = e.im.array, C = e.ic.array, src = this.mat, sc = this.col, mo = e.n * 16, ko = k * 16, co = e.n * 3, kc = k * 3;
        for (let q = 0; q < 16; q++) M[mo + q] = src[ko + q];
        C[co] = sc[kc]; C[co + 1] = sc[kc + 1]; C[co + 2] = sc[kc + 2];
        e.n++;
      }
    }
    let tot = 0;
    for (const row of this.meshes) for (const e of row) {
      for (const m of e.parts) { m.count = e.n; m.visible = e.n > 0; }
      if (e.n) {
        e.im.clearUpdateRanges(); e.im.addUpdateRange(0, e.n * 16); e.im.needsUpdate = true;
        e.ic.clearUpdateRanges(); e.ic.addUpdateRange(0, e.n * 3); e.ic.needsUpdate = true;
      }
      tot += e.n;
    }
    this.visible = tot;
  }
}
