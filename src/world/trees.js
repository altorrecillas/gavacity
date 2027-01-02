// Trees: crowns measured by the ICGC LiDAR, trunks surveyed by the AMB and OSM trees, drawn as instanced procedural
// species (treeGen.js) with 3 LODs.
//
// Fitting a model to a measured tree (height h, crown radius r): the model is scaled evenly so that its crown has the
// measured radius, and only its trunk, below the crown base y0, is lengthened or shortened to reach the measured
// height (aShape = (trunk factor k, y0), applied in the vertex shaders and in the shadow pass). Until 2026-12-20 the
// whole model was stretched instead, and a 4 m street tree measured 17 m tall came out as a bare pole with a squashed
// ball on top.
import * as THREE from 'three';
import { SPECIES, buildTree, makeLeafTextures, makeBarkTextures } from './treeGen.js';
import { Q } from '../core/quality.js';
import { wxShader } from './weatherShader.js';
import { sunBox } from './sky.js';            // what the sun's shadow map covers

export const treeUniforms = {
  uTime: { value: 0 },
  uWind: { value: 1 },        // how much the trees move (WIND_GLSL); 0 = still
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunCol: { value: new THREE.Color(1, 1, 1) },
  uMask: { value: 0 },        // calibration masks (main.js ?mask=sky): leaves drawn pure green
  // foliage response, calibrated on Street View (main.js ?leaf=r/g/b,shadowFloor,sky,transmission)
  uLeafTint: { value: new THREE.Vector3(1, 1, 1) },
  uLeafShMin: { value: 0.25 }, // sunlight still reaching leaves in the crown's own shadow (gaps between twigs)
  uLeafSky: { value: 1.1 },      // sky fill on leaves (cards are lit from both faces, the sky reaches deep into a crown)
  uLeafTr: { value: 0.3 },      // diffuse transmission: sunlight scattered through the leaves, seen from any side
  uThin: { value: 0.14 },       // share of leaf cards each tree leaves out (a different few per tree: no two crowns alike)
  uBarkSky: { value: 1.25 },    // sky and bounce light on bark (a trunk in the shade is still grey-brown, not black)
  // a clear view for a chase camera (set every frame by a game; both 0 = off, as in the map viewer): leaves within
  // uFocus.w metres of the line from the camera to uFocus.xyz (the player), and leaves closer to the camera than
  // uNearFade metres, are dithered out (screen-door, 4×4 Bayer: the crown thins out instead of popping). Their shadows
  // stay. Without it the camera following a car down a tree-lined street ends up inside a crown, a screen of leaves
  uFocus: { value: new THREE.Vector4(0, 0, 0, 0) },
  uNearFade: { value: 0 },
};

// trunk stretch (see the header): below the crown base the model is scaled by k, above it moved up
const STRETCH_GLSL = /* glsl */`
attribute vec2 aShape;
float stretchY(float y) { return y < aShape.y ? y * aShape.x : y + aShape.y * (aShape.x - 1.0); }
`;
// The breeze: the offset of a vertex of the model (before the stretch), the same function for the leaves, the wood and
// the shadow pass, so branches stay inside their crown and the shade on the street moves with the leaves. Until
// 2027-01-02 only the leaves moved, each tree along its own axes, and every shadow stood still.
// The whole tree bends from 1 m up, mostly downwind (a sea breeze, blowing inland) in gusts that travel along the
// street, and the branches bob, the more the farther from the trunk. Below 1 m nothing moves: a game's stump matches the
// trunk that broke off it. A tree that a game draws falling (its mesh's matrix turned) stops in its first 14 degrees, the
// least it leans when it comes to rest against a wall.
const WIND_GLSL = /* glsl */`
uniform float uTime, uWind;
vec3 windBend(vec3 p) {
  float h = max(p.y - 1.0, 0.0);
  if (h <= 0.0 || uWind <= 0.0) return p;
  const vec2 dir = vec2(0.5, -0.866);
#ifdef USE_INSTANCING
  vec2 ip = instanceMatrix[3].xz;
  float sx = length(instanceMatrix[0].xyz), sy = length(instanceMatrix[1].xyz);
  vec3 ax = instanceMatrix[0].xyz / sx, az = instanceMatrix[2].xyz / sx;
  float up = (mat3(modelMatrix) * instanceMatrix[1].xyz).y / sy;
  float squat = min(1.0, sy / sx);      // a model stretched wide (the low cypresses) would bend as far as a tall tree
#else
  vec2 ip = vec2(0.0);
  vec3 ax = vec3(1.0, 0.0, 0.0), az = vec3(0.0, 0.0, 1.0);
  float up = 1.0, squat = 1.0;
#endif
  float ph = ip.x * 0.05 + ip.y * 0.07;
  float k = uWind * smoothstep(0.97, 0.998, up) * (0.6 + 0.4 * sin(uTime * 0.45 - dot(ip, dir) * 0.03));
  float along = sin(uTime * 1.1 + ph) * 0.5 + sin(uTime * 2.3 + ip.x * 0.11) * 0.25;
  float across = sin(uTime * 0.83 + ph * 1.7) * 0.25;
  vec2 w = (dir * along + vec2(-dir.y, dir.x) * across) * (0.035 * k * h * squat);
  p.x += dot(w, ax.xz); p.z += dot(w, az.xz);      // from the street's axes to the tree's own, turned by its seed
  p.y += sin(uTime * 1.9 + ph + dot(p, vec3(0.9, 0.5, 0.7))) * 0.025 * k * length(p.xz) * min(h, 1.0);
  return p;
}
`;
// shadow pass of trunks and crowns: the same bend and stretch (the leaf alpha test is added by three from the leaf
// material)
function depthMaterial() {
  const m = new THREE.MeshDepthMaterial();
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = treeUniforms.uTime; sh.uniforms.uWind = treeUniforms.uWind;
    sh.vertexShader = STRETCH_GLSL + WIND_GLSL + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  transformed = windBend(transformed);\n  transformed.y = stretchY(transformed.y);');
  };
  m.customProgramCacheKey = () => 'treeDepth3';
  return m;
}

function barkMaterial(t) {
  const m = new THREE.MeshStandardMaterial({ map: t.map, normalMap: t.normalMap, normalScale: new THREE.Vector2(1.3, 1.3), vertexColors: true, roughness: 0.93 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uBarkSky = treeUniforms.uBarkSky; sh.uniforms.uTime = treeUniforms.uTime; sh.uniforms.uWind = treeUniforms.uWind;
    sh.vertexShader = STRETCH_GLSL + WIND_GLSL + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  transformed = windBend(transformed);\n  transformed.y = stretchY(transformed.y);');
    sh.fragmentShader = 'uniform float uBarkSky;\n' + sh.fragmentShader
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n  iblIrradiance *= uBarkSky;');
    wxShader(sh, { porosity: '0.3', exposed: '0.6', vertical: '1.0', gain: '0.5', lampOffset: '0.5' });
  };
  m.userData.wx = true;
  m.customProgramCacheKey = () => 'bark3';
  return m;
}

const LOD_D = [100, 380, 1600];
const SHRUB_MAX = 450;   // bushes vanish early: tiny at distance and very numerous
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const ROT_N = 1024, ROT_COS = new Float32Array(ROT_N), ROT_SIN = new Float32Array(ROT_N);
for (let i = 0; i < ROT_N; i++) { ROT_COS[i] = Math.cos(i / ROT_N * Math.PI * 2); ROT_SIN[i] = Math.sin(i / ROT_N * Math.PI * 2); }
// Shadow pass: the trees in view reach 380 m, the sun's shadow map 120-180 m around its focus. update() puts first the
// instances that can leave a shadow in it (sky.js sunBox) and counts them (userData.casters): only those are drawn there.
function castersOnly() { this.userData.all = this.count; this.count = Math.min(this.count, this.userData.casters); }
function allAgain() { this.count = this.userData.all; }
const CAST_MARGIN = 14;  // m: half a crown, and how far the focus moves before the next update()

const instanceBuffers = (cap) => ({
  im: new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16).setUsage(THREE.DynamicDrawUsage),
  ic: new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage),
  ish: new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2).setUsage(THREE.DynamicDrawUsage),
});

// the clear view (treeUniforms.uFocus, uNearFade): true where this leaf fragment is dithered out
const CLEAR_VIEW_GLSL = /* glsl */`
uniform vec4 uFocus;
uniform float uNearFade;
varying vec3 vLeafW;
const float BAYER4[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
bool clearView() {
  if (uFocus.w <= 0.0 && uNearFade <= 0.0) return false;
  vec3 toP = vLeafW - cameraPosition, toF = uFocus.xyz - cameraPosition;
  float p2 = dot(toP, toP), f2 = uFocus.w > 0.0 ? dot(toF, toF) : 0.0;
  if (p2 > max(f2, uNearFade * uNearFade)) return false;     // beyond the player and the near zone: almost every leaf
  float keep = 1.0;
  if (uFocus.w > 0.0) {
    float t = dot(toP, toF) / max(f2, 1e-4);
    if (t > 0.0) keep = smoothstep(uFocus.w * 0.5, uFocus.w, length(toP - toF * t));
  }
  if (uNearFade > 0.0) keep = min(keep, smoothstep(uNearFade * 0.45, uNearFade, length(toP)));
  if (keep >= 1.0) return false;
  ivec2 q = ivec2(gl_FragCoord.xy) & 3;
  return keep * 16.0 < BAYER4[q.y * 4 + q.x] + 0.5;
}
`;

function leafMaterial(tex) {
  const m = new THREE.MeshStandardMaterial({
    map: tex, vertexColors: true, alphaTest: 0.42, side: THREE.DoubleSide,
    roughness: 0.88, metalness: 0, alphaToCoverage: true,
  });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, treeUniforms);
    sh.vertexShader = 'uniform float uThin;\nattribute vec3 aCen;\nattribute vec3 aCard;\nattribute float aRnd;\nvarying float vThin;\nvarying vec3 vLeafW;\n' + STRETCH_GLSL + WIND_GLSL + sh.vertexShader.replace('#include <project_vertex>', /* glsl */`
vec4 bbWorld = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  bbWorld = instanceMatrix * bbWorld;
#endif
bbWorld = modelMatrix * bbWorld;
vThin = 0.0;
if (aCard.x > 0.0) {
  // leaf card facing the camera: no edge-on streaks, full leaf density from every side
  vec3 cen = aCen; cen.y = stretchY(cen.y);
  vec4 cw = vec4(cen + swayOff, 1.0);
  float isc = 1.0, ih = 0.0;
#ifdef USE_INSTANCING
  cw = instanceMatrix * cw;
  isc = 0.5 * (length(instanceMatrix[0].xyz) + length(instanceMatrix[1].xyz));
  ih = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
#endif
  // each tree leaves out its own few cards (gaps in different places) and turns the leaf texture its own way
  vThin = step(fract(aRnd + ih), uThin);
  vec2 q = (uv * 2.0 - 1.0) * aCard.xy * isc * (1.0 - vThin);
  float ca = cos(aCard.z + ih * 6.2832), sa = sin(aCard.z + ih * 6.2832);
  q = vec2(ca * q.x - sa * q.y, sa * q.x + ca * q.y);
  vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  bbWorld = modelMatrix * cw + vec4(camR * q.x + camU * q.y, 0.0);
}
vLeafW = bbWorld.xyz;
vec4 mvPosition = viewMatrix * bbWorld;
gl_Position = projectionMatrix * mvPosition;`).replace('#include <worldpos_vertex>', `
#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
  vec4 worldPosition = bbWorld;   // shadows looked up where the card is drawn
#endif`).replace('#include <begin_vertex>', /* glsl */`#include <begin_vertex>
  vec3 sw0 = transformed;
  transformed = windBend(transformed);
  // (and each leaf flutters: less than a texel of the shadow map, so the shadow pass does without)
  transformed += objectNormal * sin(uTime * 3.7 + dot(position, vec3(3.1, 2.3, 1.7))) * 0.025;
  vec3 swayOff = transformed - sw0;
  transformed.y = stretchY(transformed.y);`);
    sh.fragmentShader = 'uniform vec3 uSunDir;\nuniform vec3 uSunCol;\nuniform float uMask;\nuniform vec3 uLeafTint;\nuniform float uLeafShMin, uLeafSky, uLeafTr;\nvarying float vThin;\n' + CLEAR_VIEW_GLSL + sh.fragmentShader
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
#include <alphatest_fragment>
// (after the derivatives of the map and of its alpha: next to a discarded pixel they are garbage on some GPUs; three's
// own one of the normal, for the roughness, still comes later)
if (vThin > 0.5 || clearView()) discard;`)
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
  m.customProgramCacheKey = () => 'leaf7';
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
    // Memory (phones: 2026-12-20): nothing per tree is precomputed but its ground height. Its matrix, colour and trunk
    // factor are worked out from the pack's record (x, z, r, h, species, seed) as it is drawn, and the instance buffers
    // grow with what is in view instead of holding every tree of a species: 124 MB of JS memory and 59 MB of GPU
    // buffers before, about a fifth of that now.
    this.y = new Float32Array(N);
    this.hidden = new Uint8Array(N);      // taken away by a game (hide)
    // the models, grown once (no GL needed): their proportions decide how each tree is fitted
    this.geo = SPECIES.map((_, sp) => [0, 1, 2].map((lod) => buildTree(sp, lod, 1)));
    this.dims = this.geo.map((row) => row[0].dims);
    this.perSpecies = new Array(SPECIES.length).fill(0);
    for (let i = 0; i < N; i++) {
      const o = i * st;
      this.perSpecies[this.data[o + 4] | 0]++;
      this.y[i] = terrain.heightAt(this.data[o], this.data[o + 1]);
    }
    this.group = new THREE.Group(); this.group.name = 'trees';
    this._frustum = new THREE.Frustum(); this._pm = new THREE.Matrix4(); this._box = new THREE.Box3();
    this._last = new THREE.Vector3(1e9, 0, 0); this._lastQ = new THREE.Quaternion();
    this._bx = this._by = 1e9; this._bax = new THREE.Vector3(); this._bay = new THREE.Vector3();   // the sunBox of the last update
  }

  build(renderer) {
    const leafTex = makeLeafTextures(renderer);
    const barkMats = makeBarkTextures(renderer).map(barkMaterial);
    const leafMats = leafTex.map(leafMaterial);
    // (two: three sets the leaf texture and alpha test on the crowns' one; sharing it with the trunks would recompile
    // it at every switch)
    const depthTrunk = depthMaterial(), depthCrown = depthMaterial();
    this.meshes = [];   // [species][lod] = {trunk, crown, attr}
    for (let sp = 0; sp < SPECIES.length; sp++) {
      const row = [];
      for (let lod = 0; lod < 3; lod++) {
        const g = this.geo[sp][lod];
        // (room for what is in view, grown in update(); a LOD0 / LOD1 tier never needs more than 3000 / 15000)
        const max = Math.max(1, lod === 2 ? this.perSpecies[sp] : Math.min(this.perSpecies[sp], lod === 0 ? 3000 : 15000));
        const cap = Math.min(max, lod === 0 ? 256 : 1024);
        const { im, ic, ish } = instanceBuffers(cap);
        const mk = (geo, mat, name, depthMat) => {
          if (!geo.index || geo.index.count === 0) return null;
          geo.setAttribute('aShape', ish);
          const m = new THREE.InstancedMesh(geo, mat, cap);
          // (hidden while empty: three prepares and issues a draw for an instanced mesh even with no instances;
          // userData.compilar: compile its shaders ahead anyway)
          m.instanceMatrix = im; m.instanceColor = ic; m.count = 0; m.visible = false; m.userData.compilar = true;
          m.frustumCulled = false; m.castShadow = lod < 2; m.receiveShadow = true; m.name = name;
          m.customDepthMaterial = depthMat;
          if (lod < 2) { m.userData.casters = 0; m.onBeforeShadow = castersOnly; m.onAfterShadow = allAgain; }
          this.group.add(m); return m;
        };
        row.push({ trunk: mk(g.trunk, barkMats[g.barkTex], `trunk_${SPECIES[sp]}_${lod}`, depthTrunk), crown: mk(g.crown, leafMats[g.leafTex], `crown_${SPECIES[sp]}_${lod}`, depthCrown), im, ic, ish, cap, max, n: 0, want: 0 });
      }
      this.meshes.push(row);
    }
  }

  // new, bigger instance buffers for one species × LOD. The old ones are dropped from the GPU (InstancedMesh.dispose
  // frees its instance matrix and colour; the geometries are disposed too, for their aShape, and upload again)
  _grow(e, cap) {
    const { im, ic, ish } = instanceBuffers(cap);
    for (const m of [e.trunk, e.crown]) if (m) m.dispose();
    for (const m of [e.trunk, e.crown]) if (m) {
      m.geometry.dispose(); m.geometry.setAttribute('aShape', ish);
      m.instanceMatrix = im; m.instanceColor = ic;
    }
    Object.assign(e, { im, ic, ish, cap });
  }

  // A game takes tree k away (a car broke it: the game draws it falling) or puts it back; seen in the next update().
  hide(k, on = true) {
    if (this.hidden[k] === (on ? 1 : 0)) return;
    this.hidden[k] = on ? 1 : 0;
    this._last.set(1e9, 0, 0);
  }

  // The instance of tree k (its matrix, colour and trunk stretch) written in slot `at` of M, C and S.
  // Heights and crown radii are measured (ICGC LiDAR): the crown takes the measured radius, the trunk makes up the
  // height. Models whose crown starts at the ground (cypress, shrubs) are scaled in height as before. update() does the
  // same sums in its own loop (calling this from there made it a third slower): change both together.
  put(k, M, C, S, at) {
    const D = this.data, o = k * this.meta.stride, r = D[o + 2], h = D[o + 3], seed = D[o + 5], dm = this.dims[D[o + 4] | 0];
    let sx, sy, kk = 1, y0 = 0;
    if (dm.y0 > 0.5) {
      sx = sy = clamp(r / dm.rc, 0.22, 2.6);
      const hh = h > 0 ? h : dm.h * sx;
      kk = clamp((hh / sx - (dm.h - dm.y0)) / dm.y0, 0.35, 3.5);
      y0 = dm.y0;
    } else {
      sx = clamp(r / dm.rc, 0.3, 2.0);
      sy = clamp((h > 0 ? h : dm.h) / dm.h, 0.3, 2.4);
    }
    // turned about Y by the seed (the same matrix Matrix4.compose gives), from a table of 1024 angles
    const a = ((seed * ROT_N) | 0) & (ROT_N - 1), cs = ROT_COS[a] * sx, sn = ROT_SIN[a] * sx, m = at * 16;
    M[m] = cs; M[m + 1] = 0; M[m + 2] = -sn; M[m + 3] = 0;
    M[m + 4] = 0; M[m + 5] = sy; M[m + 6] = 0; M[m + 7] = 0;
    M[m + 8] = sn; M[m + 9] = 0; M[m + 10] = cs; M[m + 11] = 0;
    M[m + 12] = D[o]; M[m + 13] = this.y[k]; M[m + 14] = D[o + 1]; M[m + 15] = 1;
    const v = 0.85 + 0.3 * ((seed * 7.31) % 1), hue = ((seed * 13.7) % 1) - 0.5, ci = at * 3;
    C[ci] = v * (1 + hue * 0.12); C[ci + 1] = v; C[ci + 2] = v * (1 - hue * 0.12);
    S[at * 2] = kk; S[at * 2 + 1] = y0;
  }

  update(camera, force = false) {
    const cp = camera.position;
    const B = sunBox, moved = Math.abs(B.x - this._bx) > 4 || Math.abs(B.y - this._by) > 4 || this._bax.dot(B.ax) < 0.9999 || this._bay.dot(B.ay) < 0.9999;
    if (!force && !moved && cp.distanceToSquared(this._last) < 4 && camera.quaternion.angleTo(this._lastQ) < 0.03) return;
    this._bx = B.x; this._by = B.y; this._bax.copy(B.ax); this._bay.copy(B.ay);
    const br = B.r ? B.r + CAST_MARGIN : Infinity, axx = B.ax.x, axy = B.ax.y, axz = B.ax.z, ayx = B.ay.x, ayy = B.ay.y, ayz = B.ay.z;
    this._last.copy(cp); this._lastQ.copy(camera.quaternion);
    camera.updateMatrixWorld();
    this._pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._pm, camera.coordinateSystem, camera.reversedDepth);
    for (const row of this.meshes) for (const e of row) { e.n = 0; e.nc = 0; e.want = 0; }
    const c = this.meta.chunk, st = this.meta.stride, D = this.data, Y = this.y, dims = this.dims, hid = this.hidden;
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
        if (hid[k]) continue;
        const o = k * st;
        const x = D[o], z = D[o + 1], y = Y[k];
        const dx = x - cp.x, dz = z - cp.z, dy = y - cp.y;
        const d2 = dx * dx + dz * dz + dy * dy * 0.5;
        if (d2 > L2) continue;
        const spc = D[o + 4] | 0;
        if (spc === 7 && d2 > SH2) continue;
        const lod = d2 < L0 ? 0 : d2 < L1 ? 1 : 2;
        const e = this.meshes[spc][lod];
        e.want++;
        if (e.n >= e.cap) continue;
        // heights and crown radii are measured (ICGC LiDAR): the crown takes the measured radius, the trunk makes up
        // the height. Models whose crown starts at the ground (cypress, shrubs) are scaled in height as before.
        const r = D[o + 2], h = D[o + 3], seed = D[o + 5], dm = dims[spc];
        let sx, sy, kk = 1, y0 = 0;
        if (dm.y0 > 0.5) {
          sx = sy = clamp(r / dm.rc, 0.22, 2.6);
          const hh = h > 0 ? h : dm.h * sx;
          kk = clamp((hh / sx - (dm.h - dm.y0)) / dm.y0, 0.35, 3.5);
          y0 = dm.y0;
        } else {
          sx = clamp(r / dm.rc, 0.3, 2.0);
          sy = clamp((h > 0 ? h : dm.h) / dm.h, 0.3, 2.4);
        }
        // turned about Y by the seed (the same matrix Matrix4.compose gives), from a table of 1024 angles
        const a = ((seed * ROT_N) | 0) & (ROT_N - 1), cs = ROT_COS[a] * sx, sn = ROT_SIN[a] * sx;
        const M = e.im.array, C = e.ic.array, S = e.ish.array;
        // a caster goes in front of the ones that are not: the first of those moves to the end
        // (the middle of the tree against the box; its height counts, the light comes at an angle)
        let at = e.n;
        if (lod < 2) {
          const my = y + (h > 0 ? h : 6) * 0.5, hb = br + my - y;
          if (Math.abs(axx * x + axy * my + axz * z - B.x) < hb && Math.abs(ayx * x + ayy * my + ayz * z - B.y) < hb) {
            at = e.nc++;
            if (at !== e.n) {
              M.copyWithin(e.n * 16, at * 16, at * 16 + 16); C.copyWithin(e.n * 3, at * 3, at * 3 + 3); S.copyWithin(e.n * 2, at * 2, at * 2 + 2);
            }
          }
        }
        const m = at * 16;
        M[m] = cs; M[m + 1] = 0; M[m + 2] = -sn; M[m + 3] = 0;
        M[m + 4] = 0; M[m + 5] = sy; M[m + 6] = 0; M[m + 7] = 0;
        M[m + 8] = sn; M[m + 9] = 0; M[m + 10] = cs; M[m + 11] = 0;
        M[m + 12] = x; M[m + 13] = y; M[m + 14] = z; M[m + 15] = 1;
        const v = 0.85 + 0.3 * ((seed * 7.31) % 1), hue = ((seed * 13.7) % 1) - 0.5, ci = at * 3;
        C[ci] = v * (1 + hue * 0.12); C[ci + 1] = v; C[ci + 2] = v * (1 - hue * 0.12);
        S[at * 2] = kk; S[at * 2 + 1] = y0;
        e.n++;
      }
    }
    // more in view than there is room for: bigger buffers (half as much again to spare), and once more
    let grew = false;
    for (const row of this.meshes) for (const e of row) if (e.want > e.cap && e.cap < e.max) { this._grow(e, Math.min(e.max, Math.ceil(e.want * 1.5))); grew = true; }
    if (grew) return this.update(camera, true);
    let tot = 0;
    for (const row of this.meshes) for (const e of row) {
      for (const m of [e.trunk, e.crown]) if (m) { m.count = e.n; m.visible = e.n > 0; m.userData.casters = e.nc; }
      if (e.n) {
        e.im.clearUpdateRanges(); e.im.addUpdateRange(0, e.n * 16); e.im.needsUpdate = true;
        e.ic.clearUpdateRanges(); e.ic.addUpdateRange(0, e.n * 3); e.ic.needsUpdate = true;
        e.ish.clearUpdateRanges(); e.ish.addUpdateRange(0, e.n * 2); e.ish.needsUpdate = true;
      }
      tot += e.n;
    }
    this.visible = tot;
  }
}
