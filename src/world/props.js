// Street furniture (assets/map/props.bin.gz placed by tools/mapbuild/build_map.py step_props) drawn as
// instanced generic models (assets/models/props.glb, tools/blender/build_props.py), one draw call per type/LOD.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeCarMaterial, PROP_PBR, LID_COLOURS } from './carMaterials.js';
import { Q } from '../core/quality.js';
import { makeSignAtlas, SIGN_COLS, SIGN_ROWS } from './signFaces.js';
import { PROC, PARAM_TYPES } from './signalModels.js';
import { makeNameMaterial } from './streetNames.js';

// view distance per LOD, per type (index = meta.types)
const DIST = {
  lamp_pole: [140, 900], lamp_rambla: [90, 500], lamp_wall: [80, 420], container: [60, 320],
  bench: [40, 160], bollard: [30, 120], bin: [30, 120],
  tl_veh: [70, 450], tl_arm: [90, 600], tl_ped: [50, 300], tl_box: [40, 160], sign: [45, 300], sign_wall: [45, 250],
  bus_pole: [45, 300], bus_shelter: [60, 400], bus_shelter_ad: [60, 400],
  bus_totem: [45, 300], bus_shelter_grey: [60, 400], bus_shelter_grey_ad: [60, 400],
  street_name: [40, 130], street_name_v: [40, 130], street_name_c: [40, 130], name_post: [40, 160],
};

export const propUniforms = { uTime: { value: 0 } };

// Traffic signal lenses: black glass, lit by a 60 s cycle per instance (instanceColor.r = phase offset, s).
// aLamp: 0 red, 1 amber, 2 green (vehicle heads); 3 red, 4 green (pedestrian heads, which carry the phase of the
// road they cross: walk while it is red, the last 5 s blinking).
function makeLensMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.12, metalness: 0.0, name: 'tl_lens' });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = propUniforms.uTime;
    sh.vertexShader = 'attribute float aLamp;\nuniform float uTime;\nvarying vec3 vLampOn;\nvarying vec3 vLampCol;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
  float ph = 0.0;
#ifdef USE_INSTANCING_COLOR
  ph = instanceColor.r;
#endif
  float t = mod(uTime + ph, 60.0);
  vec3 col; float on;
  if (aLamp < 0.5) { col = vec3(1.0, 0.05, 0.02); on = step(29.0, t); }
  else if (aLamp < 1.5) { col = vec3(1.0, 0.36, 0.0); on = step(26.0, t) * step(t, 29.0); }
  else if (aLamp < 2.5) { col = vec3(0.1, 1.0, 0.42); on = step(t, 26.0); }
  else if (aLamp < 3.5) { col = vec3(1.0, 0.07, 0.03); on = 1.0 - step(31.0, t) * step(t, 57.0); }
  else { col = vec3(0.12, 1.0, 0.45); on = step(31.0, t) * step(t, 52.0) + step(52.0, t) * step(t, 57.0) * step(0.5, fract(t * 1.6)); }
  vLampOn = col * on; vLampCol = col;`);
    sh.fragmentShader = 'varying vec3 vLampOn;\nvarying vec3 vLampCol;\n' + sh.fragmentShader
      .replace('#include <color_fragment>', 'diffuseColor.rgb = vLampCol * 0.05 + 0.012;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = vLampOn * 1.6;');
  };
  m.customProgramCacheKey = () => 'tl_lens1';
  return m;
}

// Sign plates: one alpha-tested quad per sign, its face picked from the atlas by instanceColor.r; grey metal back.
function makeSignMaterial() {
  const m = new THREE.MeshStandardMaterial({ map: makeSignAtlas(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.0, name: 'sign' });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = 'attribute float aCell;\n' + sh.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
#ifdef USE_INSTANCING_COLOR
  {
    float cell = floor(instanceColor.r + aCell + 0.5);     // aCell: fixed cells of multi-panel props (bus stops)
    vec2 cr = vec2(mod(cell, ${SIGN_COLS}.0), floor(cell / ${SIGN_COLS}.0));
    vMapUv = vec2((cr.x + uv.x) / ${SIGN_COLS}.0, 1.0 - (cr.y + 1.0 - uv.y) / ${SIGN_ROWS}.0);
  }
#endif`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', 'if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.34);');
  };
  m.customProgramCacheKey = () => 'sign2';
  return m;
}

// Bus shelter glass: clear, reflective, not tinted by the instance colour (which carries the face index).
function makeGlassMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xdde6e4, roughness: 0.06, metalness: 0.0, transparent: true, opacity: 0.2,
    depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, name: 'prop_glass' });   // (thin panes: both sides in one draw)
  m.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', ''); };
  m.customProgramCacheKey = () => 'prop_glass1';
  return m;
}

export class Props {
  constructor(pack, terrain) {
    this.meta = pack.meta;
    this.types = this.meta.types;
    this.data = pack.arrays.props;
    this.first = pack.arrays.chunkFirst;
    this.count = pack.arrays.chunkCount;
    const st = this.meta.stride, N = this.data.length / st;
    this.mat = new Float32Array(N * 16);
    this.col = new Float32Array(N * 3);
    this.y = new Float32Array(N);
    this.hidden = new Uint8Array(N);      // taken away by a game (hide)
    this.perType = new Array(this.types.length).fill(0);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
    for (let i = 0; i < N; i++) {
      const o = i * st;
      const x = this.data[o], z = this.data[o + 1], hd = this.data[o + 2], ty = this.data[o + 3] | 0, prm = this.data[o + 4], dy = this.data[o + 5] || 0;
      this.perType[ty]++;
      const y = terrain.heightAt(x, z) + dy;
      this.y[i] = y;
      q.setFromAxisAngle(up, -hd);
      m4.compose(p.set(x, y, z), q, one);
      m4.toArray(this.mat, i * 16);
      if (PARAM_TYPES.has(this.types[ty])) { this.col[i * 3] = prm; continue; }   // lens phase / sign face index
      c.setHex(this.types[ty] === 'container' ? LID_COLOURS[prm | 0] : 0xffffff);
      this.col[i * 3] = c.r; this.col[i * 3 + 1] = c.g; this.col[i * 3 + 2] = c.b;
    }
    this.D2 = this.types.map((t) => (DIST[t] || [60, 250]).map((d) => (d * Q.ds) ** 2));
    this.group = new THREE.Group(); this.group.name = 'props';
    this._frustum = new THREE.Frustum(); this._pm = new THREE.Matrix4(); this._box = new THREE.Box3();
    this._last = new THREE.Vector3(1e9, 0, 0); this._lastQ = new THREE.Quaternion();
    this.visible = 0;
    this.maxD = Math.max(...this.types.map((t) => (DIST[t] || [60, 250])[1])) * Q.ds;
  }

  async load(url) {
    const gltf = await new GLTFLoader().loadAsync(url);
    const mat = makeCarMaterial();
    const col = new THREE.Color();
    gltf.scene.updateMatrixWorld(true);
    // per-vertex colour + PBR (car material) for a list of {geo, pbr} parts
    const body = (parts) => mergeGeometries(parts.map(({ geo, pbr }) => {
      const g = geo.index ? geo : geo.setIndex([...Array(geo.attributes.position.count).keys()]);
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
      const P = PROP_PBR[pbr] || PROP_PBR.darkmetal;
      const n = g.attributes.position.count;
      const cc = new Float32Array(n * 3), a = new Float32Array(n * 4);
      col.setHex(P[0]);
      for (let i = 0; i < n; i++) {
        cc[i * 3] = col.r; cc[i * 3 + 1] = col.g; cc[i * 3 + 2] = col.b;
        // (2: a street lamp's lens, lit at night in the instance colour world/weather.js gives it; carMaterials.js)
        a[i * 4] = pbr === 'lens' ? 2 : P[1]; a[i * 4 + 1] = P[2]; a[i * 4 + 2] = P[3]; a[i * 4 + 3] = P[4];
      }
      g.setAttribute('color', new THREE.BufferAttribute(cc, 3));
      g.setAttribute('aPbr', new THREE.BufferAttribute(a, 4));
      return g;
    }), false);
    let lensMat = null, signMat = null, glassMat = null, nameMat = null;
    this.meshes = [];
    for (let t = 0; t < this.types.length; t++) {
      const row = [];
      const proc = PROC[this.types[t]];
      for (let lod = 0; lod < 2; lod++) {
        const cap = Math.max(1, Math.min(this.perType[t], lod === 0 ? 600 : this.perType[t]));
        const im = new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16).setUsage(THREE.DynamicDrawUsage);
        const ic = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
        const meshes = [];
        const add = (geo, m, shadow, name) => {
          const mesh = new THREE.InstancedMesh(geo, m, cap);
          mesh.instanceMatrix = im; mesh.instanceColor = ic;
          // (hidden while empty: three prepares and issues a draw for an instanced mesh even with no instances;
          // userData.compilar: compile its shaders ahead anyway)
          mesh.count = 0; mesh.frustumCulled = false; mesh.visible = false; mesh.userData.compilar = true;
          mesh.castShadow = shadow && lod === 0; mesh.receiveShadow = lod === 0;
          mesh.name = name;
          this.group.add(mesh); meshes.push(mesh);
        };
        if (proc && this.perType[t]) {
          // traffic lights and signs: procedural (src/world/signalModels.js)
          const m = proc(lod);
          add(body(m.body), mat, true, `prop_${this.types[t]}_${lod}`);
          if (m.lens) add(m.lens, lensMat ||= makeLensMaterial(), false, `prop_${this.types[t]}_lens_${lod}`);
          if (m.face) add(m.face, signMat ||= makeSignMaterial(), false, `prop_${this.types[t]}_face_${lod}`);
          if (m.glass) add(m.glass, glassMat ||= makeGlassMaterial(), false, `prop_${this.types[t]}_glass_${lod}`);
          if (m.name) add(m.name, nameMat ||= makeNameMaterial(this.meta.streetNames || []), false, `prop_${this.types[t]}_name_${lod}`);
        } else {
          const node = gltf.scene.getObjectByName(`prop_${this.types[t]}_lod${lod}`);
          if (node) {
            const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
            const parts = [];
            node.traverse((o) => {
              if (!o.isMesh) return;
              const g = o.geometry.clone();
              g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
              parts.push({ geo: g, pbr: o.material && o.material.name });
            });
            add(body(parts), mat, true, `prop_${this.types[t]}_${lod}`);
          }
        }
        row.push({ meshes, im, ic, cap, n: 0 });
      }
      this.meshes.push(row);
    }
    this.ready = true;
  }

  // A game takes prop k away (a car knocked it down: the game draws it falling) or puts it back; seen in the next
  // update(). A street lamp's light is put out apart: weather.setLamp(k, false).
  hide(k, on = true) {
    if (this.hidden[k] === (on ? 1 : 0)) return;
    this.hidden[k] = on ? 1 : 0;
    this._last.set(1e9, 0, 0);
  }

  update(camera, force = false) {
    propUniforms.uTime.value = performance.now() / 1000;
    if (!this.ready) return;
    const cp = camera.position;
    if (!force && cp.distanceToSquared(this._last) < 1 && camera.quaternion.angleTo(this._lastQ) < 0.02) return;
    this._last.copy(cp); this._lastQ.copy(camera.quaternion);
    camera.updateMatrixWorld();
    this._pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._pm, camera.coordinateSystem, camera.reversedDepth);
    for (const row of this.meshes) for (const e of row) e.n = 0;
    const c = this.meta.chunk, st = this.meta.stride, D = this.data, hid = this.hidden;
    const reach = this.maxD + c.size;
    const i0 = Math.max(0, Math.floor((cp.x - reach - c.x0) / c.size)), i1 = Math.min(c.nx - 1, Math.floor((cp.x + reach - c.x0) / c.size));
    const j0 = Math.max(0, Math.floor((cp.z - reach - c.z0) / c.size)), j1 = Math.min(c.nz - 1, Math.floor((cp.z + reach - c.z0) / c.size));
    const M2 = this.maxD * this.maxD;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const id = j * c.nx + i, n = this.count[id];
      if (!n) continue;
      const bx = c.x0 + i * c.size, bz = c.z0 + j * c.size;
      const dxc = Math.max(0, Math.abs(cp.x - (bx + c.size / 2)) - c.size / 2), dzc = Math.max(0, Math.abs(cp.z - (bz + c.size / 2)) - c.size / 2);
      if (dxc * dxc + dzc * dzc > M2) continue;
      if (dxc * dxc + dzc * dzc > 60 * 60) {
        this._box.min.set(bx, -50, bz); this._box.max.set(bx + c.size, 400, bz + c.size);
        if (!this._frustum.intersectsBox(this._box)) continue;
      }
      const f = this.first[id];
      for (let k = f; k < f + n; k++) {
        if (hid[k]) continue;
        const o = k * st;
        const t = D[o + 3] | 0;
        const dx = D[o] - cp.x, dz = D[o + 1] - cp.z, dy = this.y[k] - cp.y;
        const d2 = dx * dx + dz * dz + dy * dy;
        const L = this.D2[t];
        if (d2 > L[1]) continue;
        const e = this.meshes[t][d2 < L[0] ? 0 : 1];
        if (!e.meshes.length || e.n >= e.cap) continue;
        // (copied value by value: a subarray per instance is an object for the garbage collector, every update)
        const M = e.im.array, C = e.ic.array, src = this.mat, sc = this.col, mo = e.n * 16, ko = k * 16, co = e.n * 3, kc = k * 3;
        for (let q = 0; q < 16; q++) M[mo + q] = src[ko + q];
        C[co] = sc[kc]; C[co + 1] = sc[kc + 1]; C[co + 2] = sc[kc + 2];
        e.n++;
      }
    }
    let tot = 0;
    for (const row of this.meshes) for (const e of row) {
      if (!e.meshes.length) continue;
      for (const m of e.meshes) { m.count = e.n; m.visible = e.n > 0; }
      if (e.n) {
        e.im.clearUpdateRanges(); e.im.addUpdateRange(0, e.n * 16); e.im.needsUpdate = true;
        e.ic.clearUpdateRanges(); e.ic.addUpdateRange(0, e.n * 3); e.ic.needsUpdate = true;
      }
      tot += e.n;
    }
    this.visible = tot;
  }
}
