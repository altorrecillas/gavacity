// Trees: 40k crowns detected in the ICGC orthophoto + OSM trees, drawn as instanced procedural species with 3 LODs.
import * as THREE from 'three';
import { SPECIES, REF, buildTree, makeLeafTextures, makeBarkTexture } from './treeGen.js';
import { Q } from '/src/core/quality.js';
import { wxShader } from '/src/world/weatherShader.js';

export const treeUniforms = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunCol: { value: new THREE.Color(1, 1, 1) },
  uMask: { value: 0 },        // calibration masks (main.js ?mask=sky): leaves drawn pure green
  // foliage response, calibrated on Street View (main.js ?leaf=r/g/b,shadowFloor,sky,transmission)
  uLeafTint: { value: new THREE.Vector3(1, 1, 1) },
  uLeafShMin: { value: 0.25 }, // sunlight still reaching leaves in the crown's own shadow (gaps between twigs)
  uLeafSky: { value: 1.1 },      // sky fill on leaves (cards are lit from both faces, the sky reaches deep into a crown)
  uLeafTr: { value: 0.3 },      // diffuse transmission: sunlight scattered through the leaves, seen from any side
};

const LOD_D = [100, 380, 1600];
const SHRUB_MAX = 450;   // bushes vanish early: tiny at distance and very numerous

function leafMaterial(tex) {
  const m = new THREE.MeshStandardMaterial({
    map: tex, vertexColors: true, alphaTest: 0.42, side: THREE.DoubleSide,
    roughness: 0.88, metalness: 0, alphaToCoverage: true,
  });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, treeUniforms);
    sh.vertexShader = 'uniform float uTime;\nattribute vec3 aCen;\nattribute vec3 aCard;\n' + sh.vertexShader.replace('#include <project_vertex>', /* glsl */`
vec4 bbWorld = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  bbWorld = instanceMatrix * bbWorld;
#endif
bbWorld = modelMatrix * bbWorld;
if (aCard.x > 0.0) {
  // leaf card facing the camera: no edge-on streaks, full leaf density from every side
  vec4 cw = vec4(aCen + (transformed - position), 1.0);
  float isc = 1.0;
#ifdef USE_INSTANCING
  cw = instanceMatrix * cw;
  isc = 0.5 * (length(instanceMatrix[0].xyz) + length(instanceMatrix[1].xyz));
#endif
  vec2 q = (uv * 2.0 - 1.0) * aCard.xy * isc;
  float ca = cos(aCard.z), sa = sin(aCard.z);
  q = vec2(ca * q.x - sa * q.y, sa * q.x + ca * q.y);
  vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  bbWorld = modelMatrix * cw + vec4(camR * q.x + camU * q.y, 0.0);
}
vec4 mvPosition = viewMatrix * bbWorld;
gl_Position = projectionMatrix * mvPosition;`).replace('#include <worldpos_vertex>', `
#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
  vec4 worldPosition = bbWorld;   // shadows looked up where the card is drawn
#endif`).replace('#include <begin_vertex>', /* glsl */`#include <begin_vertex>
#ifdef USE_INSTANCING
  vec2 ip = instanceMatrix[3].xz;
#else
  vec2 ip = vec2(0.0);
#endif
  float sway = sin(uTime * 1.1 + ip.x * 0.05 + ip.y * 0.07) * 0.5 + sin(uTime * 2.3 + ip.x * 0.11) * 0.25;
  float hgt = max(position.y - 1.0, 0.0);
  transformed.x += sway * 0.010 * hgt;
  transformed.z += sway * 0.008 * hgt;
  transformed += objectNormal * sin(uTime * 3.7 + dot(position, vec3(3.1, 2.3, 1.7))) * 0.025;`);
    sh.fragmentShader = 'uniform vec3 uSunDir;\nuniform vec3 uSunCol;\nuniform float uMask;\nuniform vec3 uLeafTint;\nuniform float uLeafShMin, uLeafSky, uLeafTr;\n' + sh.fragmentShader
      .replace('#include <map_fragment>', '#include <map_fragment>\n  diffuseColor.rgb *= uLeafTint;')
      .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin
        .replace('vDirectionalShadowCoord[ i ] ) : 1.0;', 'vDirectionalShadowCoord[ i ] ) * ( 1.0 - uLeafShMin ) + uLeafShMin : 1.0;'))
      .replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  if (uMask > 0.5) gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0);')
      .replace('#include <normal_fragment_begin>', 'float faceDirection = gl_FrontFacing ? 1.0 : -1.0;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;')
      .replace('#include <alphatest_fragment>', /* glsl */`{
  // keep canopy density in the distance: compensate alpha lost by mip averaging
  vec2 tsz = vec2(textureSize(map, 0));
  vec2 dx = dFdx(vMapUv * tsz), dy = dFdy(vMapUv * tsz);
  float mip = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
  diffuseColor.a *= 1.0 + mip * 0.3;
}
#include <alphatest_fragment>`)
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n  iblIrradiance *= uLeafSky;')
      // leaves are matte: no white grazing sheen on cards seen at an angle
      .replace('#include <aomap_fragment>', 'reflectedLight.directSpecular *= 0.25;\nreflectedLight.indirectSpecular *= 0.2;\n#include <aomap_fragment>')
      .replace('#include <emissivemap_fragment>', /* glsl */`#include <emissivemap_fragment>
{ // light transmitted through the leaves when looking toward the sun
  vec3 sunV = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
  float tr = pow(max(dot(normalize(-vViewPosition), sunV), 0.0), 5.0);
  totalEmissiveRadiance += diffuseColor.rgb * uSunCol * (tr * 0.22 + uLeafTr * max(uSunDir.y, 0.0));
}`);
    // wet leaves darken a little and shine; lit from below by the street lamps (weatherShader.js; off by day)
    wxShader(sh, { porosity: '0.12', exposed: '1.0', vertical: '0.4', gain: '0.45', lampOffset: '0.5' });
  };
  m.userData.wx = true;
  m.customProgramCacheKey = () => 'leaf3';
  return m;
}

export class Trees {
  constructor(pack, terrain) {
    this.meta = pack.meta;
    this.data = pack.arrays.trees;
    this.first = pack.arrays.chunkFirst;
    this.count = pack.arrays.chunkCount;
    this.terrain = terrain;
    const st = this.meta.stride, N = this.data.length / st;
    this.N = N;
    this.mat = new Float32Array(N * 16);
    this.col = new Float32Array(N * 3);
    this.y = new Float32Array(N);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    this.perSpecies = new Array(SPECIES.length).fill(0);
    for (let i = 0; i < N; i++) {
      const o = i * st;
      const x = this.data[o], z = this.data[o + 1], r = this.data[o + 2], h = this.data[o + 3], sp = this.data[o + 4] | 0, seed = this.data[o + 5];
      this.perSpecies[sp]++;
      const y = terrain.heightAt(x, z);
      this.y[i] = y;
      const [rh, rr] = REF[sp];
      // heights and crown radii are measured (ICGC LiDAR): follow them closely
      const sy = THREE.MathUtils.clamp(h / rh, 0.3, 2.4);
      const sxz = THREE.MathUtils.clamp(r / rr, 0.3, 2.0);
      q.setFromAxisAngle(up, seed * Math.PI * 2);
      m4.compose(p.set(x, y, z), q, s.set(sxz, sy, sxz));
      m4.toArray(this.mat, i * 16);
      const v = 0.85 + 0.3 * ((seed * 7.31) % 1);
      const hue = ((seed * 13.7) % 1) - 0.5;
      this.col[i * 3] = v * (1 + hue * 0.12); this.col[i * 3 + 1] = v; this.col[i * 3 + 2] = v * (1 - hue * 0.12);
    }
    this.group = new THREE.Group(); this.group.name = 'trees';
    this._frustum = new THREE.Frustum(); this._pm = new THREE.Matrix4(); this._box = new THREE.Box3();
    this._last = new THREE.Vector3(1e9, 0, 0); this._lastQ = new THREE.Quaternion();
  }

  build(renderer) {
    const leafTex = makeLeafTextures(renderer);
    const bark = makeBarkTexture(renderer);
    const barkMat = new THREE.MeshStandardMaterial({ map: bark, vertexColors: true, roughness: 0.95, color: new THREE.Color(1.2, 1.2, 1.2) });
    const leafMats = leafTex.map(leafMaterial);
    this.meshes = [];   // [species][lod] = {trunk, crown, attr}
    for (let sp = 0; sp < SPECIES.length; sp++) {
      const row = [];
      for (let lod = 0; lod < 3; lod++) {
        const g = buildTree(sp, lod, 1);
        const cap = Math.max(1, lod === 2 ? this.perSpecies[sp] : Math.min(this.perSpecies[sp], lod === 0 ? 3000 : 15000));
        const im = new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16).setUsage(THREE.DynamicDrawUsage);
        const ic = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
        const mk = (geo, mat, name) => {
          if (!geo.index || geo.index.count === 0) return null;
          const m = new THREE.InstancedMesh(geo, mat, cap);
          m.instanceMatrix = im; m.instanceColor = ic; m.count = 0;
          m.frustumCulled = false; m.castShadow = lod < 2; m.receiveShadow = true; m.name = name;
          this.group.add(m); return m;
        };
        row.push({ trunk: mk(g.trunk, barkMat, `trunk_${SPECIES[sp]}_${lod}`), crown: mk(g.crown, leafMats[g.leafTex], `crown_${SPECIES[sp]}_${lod}`), im, ic, cap, n: 0 });
      }
      this.meshes.push(row);
    }
  }

  update(camera, force = false) {
    const cp = camera.position;
    if (!force && cp.distanceToSquared(this._last) < 4 && camera.quaternion.angleTo(this._lastQ) < 0.03) return;
    this._last.copy(cp); this._lastQ.copy(camera.quaternion);
    camera.updateMatrixWorld();
    this._pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._pm, camera.coordinateSystem, camera.reversedDepth);
    for (const row of this.meshes) for (const e of row) e.n = 0;
    const c = this.meta.chunk, st = this.meta.stride, D = this.data;
    const ds = Q.ds, L0 = (LOD_D[0] * ds) ** 2, L1 = (LOD_D[1] * ds) ** 2, L2 = (LOD_D[2] * ds) ** 2, SH2 = (SHRUB_MAX * ds) ** 2;
    const reach = LOD_D[2] * ds + c.size;
    const i0 = Math.max(0, Math.floor((cp.x - reach - c.x0) / c.size)), i1 = Math.min(c.nx - 1, Math.floor((cp.x + reach - c.x0) / c.size));
    const j0 = Math.max(0, Math.floor((cp.z - reach - c.z0) / c.size)), j1 = Math.min(c.nz - 1, Math.floor((cp.z + reach - c.z0) / c.size));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const id = j * c.nx + i, n = this.count[id];
      if (!n) continue;
      const bx = c.x0 + i * c.size, bz = c.z0 + j * c.size;
      const dxc = Math.max(0, Math.abs(cp.x - (bx + c.size / 2)) - c.size / 2), dzc = Math.max(0, Math.abs(cp.z - (bz + c.size / 2)) - c.size / 2);
      if (dxc * dxc + dzc * dzc > L2) continue;
      // keep nearby chunks even outside the view so their shadows still fall into it
      if (dxc * dxc + dzc * dzc > 80 * 80) {
        this._box.min.set(bx, -50, bz); this._box.max.set(bx + c.size, 400, bz + c.size);
        if (!this._frustum.intersectsBox(this._box)) continue;
      }
      const f = this.first[id];
      for (let k = f; k < f + n; k++) {
        const o = k * st;
        const dx = D[o] - cp.x, dz = D[o + 1] - cp.z, dy = this.y[k] - cp.y;
        const d2 = dx * dx + dz * dz + dy * dy * 0.5;
        if (d2 > L2) continue;
        const spc = D[o + 4] | 0;
        if (spc === 7 && d2 > SH2) continue;
        const lod = d2 < L0 ? 0 : d2 < L1 ? 1 : 2;
        const e = this.meshes[spc][lod];
        if (e.n >= e.cap) continue;
        e.im.array.set(this.mat.subarray(k * 16, k * 16 + 16), e.n * 16);
        e.ic.array.set(this.col.subarray(k * 3, k * 3 + 3), e.n * 3);
        e.n++;
      }
    }
    let tot = 0;
    for (const row of this.meshes) for (const e of row) {
      if (e.trunk) e.trunk.count = e.n;
      if (e.crown) e.crown.count = e.n;
      if (e.n) {
        e.im.clearUpdateRanges(); e.im.addUpdateRange(0, e.n * 16); e.im.needsUpdate = true;
        e.ic.clearUpdateRanges(); e.ic.addUpdateRange(0, e.n * 3); e.ic.needsUpdate = true;
      }
      tot += e.n;
    }
    this.visible = tot;
  }
}
