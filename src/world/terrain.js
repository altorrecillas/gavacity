// GPU terrain: instanced LOD tiles displaced from a height texture (exact 4 m DEM grid),
// textured with the ICGC orthophoto (2 m/px) plus procedural micro-detail; coarse far ring.
import * as THREE from 'three';
import { HeightField, footPoly } from './heightfield.js';
import { NOISE_GLSL } from '../render/glsl.js';
import { clipUniforms, CLIP_GLSL } from './clip.js';
import { wxShader } from './weatherShader.js';
import { sunBox } from './sky.js';            // what the sun's shadow map covers

// night and rain (weatherShader.js): asphalt and paving darken and shine when wet, standing water collects on
// them (less on paving and gravel), soil darkens most; lit by the street lamps and car lights. Off by day.
const TERRAIN_WX = { hAbove: '0.0', porosity: 'sp.r * 0.5 + sp.g * 0.42 + sp.b * 0.3 + sp.a * 0.55', puddles: 'sp.r + sp.g * 0.45 + sp.a * 0.7', exposed: '1.0' };

const TILE = 256;           // metres per tile
const BASE_CELLS = 64;      // 4 m cells at LOD0
const LODS = 4;
const LOD_DIST = [420, 900, 1800, 1e9];

function makeTileGeometry(cells) {
  const n = cells + 1;
  const pos = [], skirt = [], idx = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { pos.push(i / cells, 0, j / cells); skirt.push(0); }
  const V = (i, j) => j * n + i;
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    const a = V(i, j), b = V(i + 1, j), c = V(i + 1, j + 1), d = V(i, j + 1);
    idx.push(a, c, b, a, d, c);
  }
  // skirts (both windings → visible from either side)
  const ring = [];
  for (let i = 0; i < cells; i++) ring.push([V(i, 0), V(i + 1, 0)]);
  for (let j = 0; j < cells; j++) ring.push([V(cells, j), V(cells, j + 1)]);
  for (let i = cells; i > 0; i--) ring.push([V(i, cells), V(i - 1, cells)]);
  for (let j = cells; j > 0; j--) ring.push([V(0, j), V(0, j - 1)]);
  for (const [a, b] of ring) {
    const base = pos.length / 3;
    pos.push(pos[a * 3], 0, pos[a * 3 + 2], pos[b * 3], 0, pos[b * 3 + 2]); skirt.push(1, 1);
    const a2 = base, b2 = base + 1;
    idx.push(a, b, b2, a, b2, a2, a, b2, b, a, a2, b2);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // a normal attribute, whatever it holds: without one three shades a standard material flat (FLAT_SHADED, one normal
  // per triangle from the screen derivatives) and drops the normal the vertex shader works out from the height
  // texture; every twisted cell then shows as a light triangle beside a dark one (a chequered band along the bank
  // of a road cut into a hillside)
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((v, k) => (k % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('skirt', new THREE.Float32BufferAttribute(skirt, 1));
  g.setIndex(idx);
  return g;
}

const TERRAIN_VERT_PARS = /* glsl */`
attribute vec4 tile;     // originX, originZ, size, cell
attribute float skirt;
uniform sampler2D hTex;
uniform vec4 hInfo;      // x0, z0, step, 0
uniform vec2 hSize;
uniform sampler2D footMask;
varying vec2 vTerrainXZ;
varying float vTerrainH;
// the retaining-wall cell test runs per pixel but MSAA keeps or drops every sample of it: centroid interpolation
// takes it inside the covered part of the triangle (at the pixel centre it may lie in the next cell: dotted cracks)
centroid varying vec2 vCellXZ;
float hAt(ivec2 p) { p = clamp(p, ivec2(0), ivec2(hSize) - 1); return texelFetch(hTex, p, 0).r; }
float footAt(ivec2 c) { return (all(greaterThanEqual(c, ivec2(0))) && all(lessThan(c, textureSize(footMask, 0)))) ? texelFetch(footMask, c, 0).r : 0.0; }
// slope through a node: central difference; at a corner of a retaining-wall cell, the one-sided slope away from the
// wall's step (else the street and the terrace next to the wall shade as a 6 m ramp)
float nodeSlope(float a, float c, float b, bool wall) {
  float l = c - a, r = b - c;
  return (wall && abs(r - l) > 1.2) ? 2.0 * (abs(l) < abs(r) ? l : r) : l + r;
}
`;
const TERRAIN_VERT_MAIN = /* glsl */`
  vec2 wxz = tile.xy + position.xz * tile.z;
  vec2 gg = (wxz - hInfo.xy) / hInfo.z;
  ivec2 gi = ivec2(floor(gg + 0.5));
  int kk = int(tile.w / hInfo.z + 0.5);
  float hC = hAt(gi);
  float hL = hAt(gi - ivec2(kk, 0)), hR = hAt(gi + ivec2(kk, 0));
  float hD = hAt(gi - ivec2(0, kk)), hU = hAt(gi + ivec2(0, kk));
  bool atWall = kk == 1 && footAt(gi) + footAt(gi - ivec2(1, 0)) + footAt(gi - ivec2(0, 1)) + footAt(gi - ivec2(1, 1)) > 0.5;
  vec3 objectNormal = normalize(vec3(-nodeSlope(hL, hC, hR, atWall), 2.0 * tile.w, -nodeSlope(hD, hC, hU, atWall)));
  vTerrainXZ = wxz; vTerrainH = hC; vCellXZ = wxz;
`;

// retaining-wall cells (heightfield.js): the grid triangles give way to the split pieces drawn by _buildFeet
// The cut is decided first and the fragment discarded only at the end of the shader: the ground shading takes
// derivatives (mip footprint, micro-relief bump), and in a 2x2 quad straddling the cell edge a lane discarded early
// feeds them garbage (black NaN pixels dotted along the edge).
const FOOT_TEST = /* glsl */`
  bool footCut = false;
#ifndef TERRAIN_APRON
  {
    ivec2 fc = ivec2(floor((vCellXZ - hInfo.xy) / hInfo.z));
    footCut = all(greaterThanEqual(fc, ivec2(0))) && all(lessThan(fc, textureSize(footMask, 0))) && texelFetch(footMask, fc, 0).r > 0.5;
  }
#endif
`;
const FOOT_DISCARD = FOOT_TEST + '  if (footCut) discard;\n';

export class Terrain {
  constructor(meta, nearU16, farU16, feet = null) {
    this.meta = meta;
    this.near = new HeightField(meta.near, nearU16, meta.offset, meta.scale);
    if (feet) this.near.setFeet(feet);       // retaining-wall cells (heightfield.js)
    this.far = new HeightField(meta.far, farU16, meta.offset, meta.scale);
    this.group = new THREE.Group();
    this.group.name = 'terrain';
  }

  heightAt(x, z) {
    return this.near.contains(x, z) ? this.near.sample(x, z) : this.far.sample(x, z);
  }

  build({ groundTex, groundInfo, farTex, farInfo, detail }) {
    const nf = this.near;
    const ht = new THREE.DataTexture(nf.h, nf.nx, nf.nz, THREE.RedFormat, THREE.FloatType);
    ht.minFilter = ht.magFilter = THREE.NearestFilter; ht.generateMipmaps = false; ht.needsUpdate = true;
    this.hTex = ht;
    const uniforms = {
      hTex: { value: ht },
      hInfo: { value: new THREE.Vector4(nf.x0, nf.z0, nf.step, 0) },
      hSize: { value: new THREE.Vector2(nf.nx, nf.nz) },
      groundMap: { value: groundTex },
      splatMap: { value: null },
      groundInfo: { value: new THREE.Vector4(...groundInfo) },
      detailScale: { value: 1.0 },
      hiMap: { value: null },     // near-field 10 cm ortho atlas (groundDetail.js)
      hiSlots: { value: null },
      hiOn: { value: 0 },
      footMask: { value: this._footMask() },   // 1 on retaining-wall cells: their grid triangles give way to _buildFeet
    };
    this.uniforms = uniforms;
    const patchFrag = (sh, apron) => {
      sh.fragmentShader = (apron ? '#define TERRAIN_APRON\n' : '') + `
uniform sampler2D groundMap; uniform sampler2D footMask; uniform vec4 hInfo; uniform sampler2D splatMap; uniform vec4 groundInfo;
#ifndef TERRAIN_APRON
centroid varying vec2 vCellXZ;
#endif
uniform sampler2D hiMap; uniform highp sampler2D hiSlots; uniform float hiOn;
varying vec2 vTerrainXZ; varying float vTerrainH;
${CLIP_GLSL}
${NOISE_GLSL}
// clods of soil scattered on smoother earth: per jittered cell (size c, m) a rounded lump of random radius (or none),
// returns its dome height 0..1; h = the clod's hash, ao = contact shade around the lumps (crevices, undersides)
float soilClod(vec2 p, float c, float warp, out float h, out float ao) {
  vec2 mw = p + warp * vec2(vnoise(p * (0.7 / c)), vnoise(p * (0.7 / c) + 5.2));
  vec2 mq = mw / c, ip = floor(mq), fp = fract(mq);
  float best = 0.0; h = 0.0; ao = 1.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j)), cid = ip + g;
    vec2 r = g + 0.15 + 0.7 * hash22(cid) - fp; float d = length(r);
    float rnd = hash12(cid + 11.3);
    float rad = 0.2 + 0.42 * rnd * rnd;                          // mostly small, a few big clods
    float on = step(hash12(cid + 3.1), 0.78);
    float lump = on * smoothstep(rad, rad * 0.2, d);
    if (lump > best) { best = lump; h = hash12(cid); }
    ao *= 1.0 - on * 0.5 * smoothstep(rad * 1.45, rad * 0.95, d) * smoothstep(rad * 0.55, rad * 0.95, d);
  }
  return sqrt(best);
}
float terrainRough = 0.93; float terrainBump = 0.0;
` + sh.fragmentShader.replace('#include <roughnessmap_fragment>', 'float roughnessFactor = terrainRough;').replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    // bump from the soil micro relief (screen-space derivatives, as three's perturbNormalArb); uniform flow
    vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
    float bx = dFdx(terrainBump), by = dFdy(terrainBump);
    vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
    float det = dot(dpx, r1);
    vec3 grad = sign(det) * (bx * r1 + by * r2);
    if (abs(det) > 1e-12) normal = normalize(abs(det) * normal - grad);
  }`).replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  if (footCut) discard;\n  if (landmarkClip(vec3(vTerrainXZ.x, vTerrainH, vTerrainXZ.y))) discard;').replace('#include <map_fragment>', /* glsl */`
${FOOT_TEST}
  vec2 guv = (vTerrainXZ - groundInfo.xy) / groundInfo.zw;
  vec3 gcol = texture2D(groundMap, guv).rgb;
  vec4 sp = texture2D(splatMap, guv);
  sp.a = 1.0 - sp.a;                       // stored as 1 - granular (tools/mapbuild paint step)
  sp /= max(sp.r + sp.g + sp.b + sp.a, 1e-3);
  float dist = length(vViewPosition);
  float fade = 1.0 - smoothstep(40.0, 350.0, dist);
  vec2 wp = vTerrainXZ;
  // asphalt: fine aggregate + patches + tyre-darkened wear
  float aN = vnoise(wp * 23.0) * 0.5 + vnoise(wp * 7.1) * 0.3 + vnoise(wp * 0.6) * 0.4;
  float aMul = 0.82 + 0.3 * aN;
  // paving: square tiles 0.4 m with grout
  vec2 tq = fract(wp / 0.4); float grout = 1.0 - step(0.04, tq.x) * step(0.04, tq.y);
  float pMul = (0.9 + 0.18 * hash12(floor(wp / 0.4))) * (1.0 - grout * 0.35);
  // vegetation: clumpy grass/dry grass
  float vN = fbm(wp * 1.3); float vMul = 0.75 + 0.5 * vN;
  // granular: sand/dirt/gravel speckle
  float gN = vnoise(wp * 31.0) * 0.4 + vnoise(wp * 3.3) * 0.6; float gMul = 0.85 + 0.3 * gN;
  float mul = sp.r * aMul + sp.g * pMul + sp.b * vMul + sp.a * gMul;
  // near-field orthophoto detail on natural ground (fields, verges, tracks): the 10 cm photo's own structure
  // (furrows, weeds, ruts, soil tones) as a ratio to its 2 m average, laid onto the calibrated 2 m colour
  vec2 huv = vTerrainXZ / 400.0;
  vec2 hdx = dFdx(huv), hdy = dFdy(huv);
  float hiK = 0.0; vec3 hiDet = vec3(1.0);
  float wNat = sp.b + sp.a;
  if (hiOn > 0.5 && dist < 230.0 && wNat > 0.02) {
    ivec2 ht = ivec2(floor(vTerrainXZ / 100.0));
    ivec2 hs = ht & ivec2(3);
    vec4 st = texelFetch(hiSlots, hs, 0);
    if (st.b > 0.5 && abs(st.r - float(ht.x)) < 0.5 && abs(st.g - float(ht.y)) < 0.5) {
      vec3 hi = textureGrad(hiMap, huv, hdx, hdy).rgb;
      vec3 lo = textureLod(hiMap, huv, 3.4).rgb;
      hiDet = clamp(pow(hi / max(lo, vec3(0.02)), vec3(1.4)), vec3(0.25), vec3(2.6));   // eye-level contrast > nadir
      hiK = wNat * (1.0 - smoothstep(130.0, 230.0, dist));
    }
  }
  mul = mix(mul, 1.0, hiK * 0.85);
  gcol *= mix(1.0 + (vnoise(wp * 0.4) - 0.5) * 0.12, mul, fade);
  gcol = mix(gcol, gcol * hiDet, hiK);
  // natural ground reads ~10% darker and a little more saturated at eye level than in the nadir photo
  // (180 rural Street View poses: roadside ground sRGB 128,123,85 vs 149,133,109 rendered)
  vec3 nG = gcol * 0.93; nG = mix(vec3(dot(nG, vec3(0.2126, 0.7152, 0.0722))), nG, 1.12);
  gcol = mix(gcol, max(nG, vec3(0.0)), wNat);
  // micro relief of natural ground (fields, verges, tracks): the photos are nadir views; at eye height bare earth
  // shows clods and crumbs with dark crevices and lit / shaded faces, pale pebbles, clumps of weeds. Warped
  // Voronoi clods (~6.5 cm) + crumbs near the camera, 0.4 m clumps further out, each faded by the pixel footprint
  // (no shimmer) and shaded through the derivative bump in normal_fragment_maps.
  // metres per pixel along the long axis of the pixel's footprint on the ground: the distance times the angle of a
  // pixel (what a step of one pixel moves across the view ray), stretched by the slant of the surface. With the
  // smooth normal and not with dFdx(wp): that one is constant over each triangle, and of the two triangles of a
  // twisted cell (the bank of a road cut into a hillside) one got the detail and the other did not: a chequered
  // band along the mountain roads, seen from 100-250 m with a low sun
  vec3 pxV = normalize(vViewPosition), pxX = dFdx(vViewPosition), pxY = dFdy(vViewPosition);
  float pxm = max(length(pxX - pxV * dot(pxX, pxV)), length(pxY - pxV * dot(pxY, pxV))) / max(abs(dot(normalize(vNormal), pxV)), 0.05);
  float mK = wNat * (1.0 - smoothstep(0.012, 0.05, pxm));        // 6 cm clods + crumbs: first ~5 m
  float cK = wNat * (1.0 - smoothstep(0.03, 0.12, pxm));         // 20-32 cm clods / weed clumps: ~10-15 m
  float mmK = wNat * (1.0 - smoothstep(0.08, 0.35, pxm));        // 0.4 m clumps: ~40 m
  float clump = fbm(wp * 2.7);
  if (mmK > 0.01) gcol *= mix(1.0, 0.8 + 0.4 * clump, mmK * 0.85);
  float soilB = 0.0, hc, aoC;
  if (cK > 0.01) {
    // irregular: strongly warped, mildly stretched, softer contact shade (no spatially varying rotation of the
    // world coordinates: hundreds of metres from the origin it would multiply their derivatives and alias)
    float clodC = soilClod(wp * vec2(1.0, 0.8), 0.21, 0.11, hc, aoC);
    aoC = mix(1.0, aoC, 0.8);
    gcol *= mix(1.0, aoC * mix(1.05, 0.84 + 0.32 * hc, clodC), cK);
    soilB += clodC * cK * 0.035;
  }
  if (mK > 0.01) {
    float clod = soilClod(wp + 3.7, 0.065, 0.03, hc, aoC);
    float crumb = vnoise(wp * 140.0);
    vec3 mc = gcol * aoC * mix(1.04, 0.85 + 0.3 * hc, clod) * (0.9 + 0.2 * crumb);
    mc = mix(mc, vec3(0.50, 0.47, 0.42), step(0.955, hc) * sp.a * 0.7);    // pale limestone pebbles
    gcol = mix(gcol, mc, mK);
    soilB += (clod * 0.75 + crumb * 0.25) * mK * 0.014;
  }
  terrainBump = soilB + clump * mmK * 0.05;
  terrainRough = sp.r * 0.88 + sp.g * 0.8 + sp.b * 0.95 + sp.a * 0.97;
  diffuseColor.rgb *= gcol;
`);
    };
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.93, metalness: 0 });
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uniforms, clipUniforms);
      sh.vertexShader = TERRAIN_VERT_PARS + sh.vertexShader
        .replace('#include <beginnormal_vertex>', TERRAIN_VERT_MAIN)
        .replace('#include <begin_vertex>', 'vec3 transformed = vec3(wxz.x, hC - skirt * (1.5 + tile.w * 0.6), wxz.y);');
      patchFrag(sh, false);
      wxShader(sh, TERRAIN_WX);
    };
    mat.userData.wx = true;
    this.material = mat;
    const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    depthMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = TERRAIN_VERT_PARS + sh.vertexShader
        .replace('#include <begin_vertex>', TERRAIN_VERT_MAIN + 'vec3 transformed = vec3(wxz.x, hC - skirt * (1.5 + tile.w * 0.6), wxz.y);');
      Object.assign(sh.uniforms, clipUniforms);
      sh.fragmentShader = 'centroid varying vec2 vCellXZ; uniform sampler2D footMask; uniform vec4 hInfo;\nvarying vec2 vTerrainXZ; varying float vTerrainH;\n' + CLIP_GLSL + sh.fragmentShader
        .replace('#include <clipping_planes_fragment>', FOOT_DISCARD + '  if (landmarkClip(vec3(vTerrainXZ.x, vTerrainH, vTerrainXZ.y))) discard;\n#include <clipping_planes_fragment>');
    };
    this.lods = [];
    for (let l = 0; l < LODS; l++) {
      const cells = BASE_CELLS >> l;
      const g = makeTileGeometry(cells);
      const maxTiles = 1024;
      const attr = new THREE.InstancedBufferAttribute(new Float32Array(maxTiles * 4), 4);
      attr.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('tile', attr);
      g.instanceCount = 0;
      const m = new THREE.Mesh(g, mat);
      m.customDepthMaterial = depthMat;
      // shadow pass: only the tiles that can leave a shadow in the sun's shadow map (update() puts them first)
      const L = { mesh: m, attr, cell: TILE / cells, now: [], rest: [], dirty: false };
      m.onBeforeShadow = () => { g.instanceCount = L.now.length; };
      m.onAfterShadow = () => { g.instanceCount = L.now.length + L.rest.length; };
      m.frustumCulled = false;
      m.receiveShadow = true;
      m.castShadow = true;
      m.name = 'terrainLOD' + l;
      this.group.add(m);
      this.lods.push(L);
    }
    // tile grid over the near field
    this.tiles = [];
    const tx = Math.ceil((nf.x1 - nf.x0) / TILE), tz = Math.ceil((nf.z1 - nf.z0) / TILE);
    for (let j = 0; j < tz; j++) for (let i = 0; i < tx; i++) {
      const ox = nf.x0 + i * TILE, oz = nf.z0 + j * TILE;
      let lo = 1e9, hi = -1e9;
      for (let z = oz; z <= oz + TILE; z += 16) for (let x = ox; x <= ox + TILE; x += 16) {
        const h = nf.sample(Math.min(x, nf.x1), Math.min(z, nf.z1)); lo = Math.min(lo, h); hi = Math.max(hi, h);
      }
      this.tiles.push({ ox, oz, box: new THREE.Box3(new THREE.Vector3(ox, lo - 6, oz), new THREE.Vector3(ox + TILE, hi + 2, oz + TILE)) });
    }
    this._buildFar(farTex, farInfo);
    this._buildFeet(uniforms, patchFrag);
    this._frustum = new THREE.Frustum();
    this._m = new THREE.Matrix4();
  }

  _footMask() {
    const nf = this.near, data = new Uint8Array(nf.nx * nf.nz);
    const F = nf.feetArr;
    if (F) for (let k = 0; k + 4 < F.length; k += 5) data[F[k + 1] * nf.nx + F[k]] = 255;
    const t = new THREE.DataTexture(data, nf.nx, nf.nz, THREE.RedFormat, THREE.UnsignedByteType);
    t.unpackAlignment = 1;
    t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true;
    return t;
  }

  // retaining-wall cells: the street piece and the terrace piece (heightfield.js footPoly), plus vertical fillers
  // where such a cell meets an ordinary ramped cell (the wall's end): same ground material, no grid triangles
  _buildFeet(uniforms, patchFrag) {
    const nf = this.near;
    if (!nf.feet) return;
    const pos = [], nrm = [];
    const tri = (a, b, c, n) => { pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); nrm.push(n[0], n[1], n[2], n[0], n[1], n[2], n[0], n[1], n[2]); };
    const S = nf.step, hAt = nf._hAt, grow = 1 + 0.02 / S;
    const faceN = (a, b, c) => {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      let l = Math.hypot(nx, ny, nz) || 1; if (ny < 0) l = -l;
      return [nx / l, ny / l, nz / l];
    };
    for (const [key, f] of nf.feet) {
      const iz = Math.floor(key / nf.nx), ix = key - iz * nf.nx;
      // grown 1 cm past the cell, over rounding pinholes along the edge it shares with the grid triangles
      const cx = nf.x0 + (ix + 0.5) * S, cz = nf.z0 + (iz + 0.5) * S;
      for (const front of [true, false]) {
        const P = footPoly(f, ix, iz, hAt, nf.x0, nf.z0, S, front).map((p) => [cx + (p[0] - cx) * grow, p[1], cz + (p[2] - cz) * grow]);
        for (let k = 1; k + 1 < P.length; k++) {
          const n = faceN(P[0], P[k + 1], P[k]);
          if (n[1] > 0.05) tri(P[0], P[k + 1], P[k], n);
        }
      }
      const cs = [[ix, iz], [ix + 1, iz], [ix + 1, iz + 1], [ix, iz + 1]], nb = [[ix, iz - 1], [ix + 1, iz], [ix, iz + 1], [ix - 1, iz]];
      for (let k = 0; k < 4; k++) {
        const [ai, aj] = cs[k], [bi, bj] = cs[(k + 1) & 3];
        const ax = nf.x0 + ai * S, az = nf.z0 + aj * S, bx = nf.x0 + bi * S, bz = nf.z0 + bj * S;
        const sa = f.lx * ax + f.lz * az - f.c, sb = f.lx * bx + f.lz * bz - f.c;
        if ((sa >= 0) === (sb >= 0) || nf.feet.has(nb[k][1] * nf.nx + nb[k][0])) continue;
        const t = sa / (sa - sb), cx = ax + (bx - ax) * t, cz = az + (bz - az) * t;
        const ha = hAt(ai, aj), hb = hAt(bi, bj), hr = ha + (hb - ha) * t;
        const Fr = sa >= 0 ? [ax, ha, az] : [bx, hb, bz], Bk = sa >= 0 ? [bx, hb, bz] : [ax, ha, az];
        const If = [cx, Fr[1], cz], Ir = [cx, hr, cz], Ib = [cx, Bk[1], cz];
        const L = Math.hypot(bx - ax, bz - az), en = [-(bz - az) / L, 0, (bx - ax) / L], ne = [-en[0], 0, -en[2]];
        tri(Fr, If, Ir, en); tri(Fr, Ir, If, ne); tri(Ir, Ib, Bk, en); tri(Ir, Bk, Ib, ne);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.93, metalness: 0 });
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uniforms, clipUniforms);
      sh.vertexShader = 'varying vec2 vTerrainXZ; varying float vTerrainH;\n' + sh.vertexShader
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vTerrainXZ = position.xz; vTerrainH = position.y;');
      patchFrag(sh, true);
      wxShader(sh, TERRAIN_WX);
    };
    mat.userData.wx = true;
    mat.customProgramCacheKey = () => 'terrainFeet';
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true; m.castShadow = true; m.name = 'terrainFeet';
    this.group.add(m);
    this.feetMesh = m;
  }

  _buildFar(farTex, farInfo) {
    const f = this.far, nf = this.near;
    const s = 2; // 64 m
    const nx = Math.floor((f.nx - 1) / s) + 1, nz = Math.floor((f.nz - 1) / s) + 1;
    const pos = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2);
    const inset = 260;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const x = f.x0 + i * s * f.step, z = f.z0 + j * s * f.step;
      let h = f.at(i * s, j * s);
      const inside = x > nf.x0 + inset && x < nf.x1 - inset && z > nf.z0 + inset && z < nf.z1 - inset;
      if (inside) h -= 25;
      else if (nf.contains(x, z)) h = Math.min(h, nf.sample(x, z)) - 1.0;
      const k = j * nx + i;
      pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
      uv[k * 2] = (x - farInfo[0]) / farInfo[2]; uv[k * 2 + 1] = (z - farInfo[1]) / farInfo[3];
    }
    const idx = [];
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx + 1, d = a + nx;
      idx.push(a, c, b, a, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    farTex.flipY = false;
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: farTex, roughness: 0.95 }));
    m.receiveShadow = false; m.name = 'terrainFar';
    this.group.add(m);
    this.farMesh = m;
  }

  update(camera) {
    camera.updateMatrixWorld();
    this._m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._m);
    const cx = camera.position.x, cz = camera.position.z, cy = camera.position.y;
    for (const L of this.lods) L.now.length = L.rest.length = 0;
    const hgt = Math.max(0, cy - this.heightAt(cx, cz));
    // (24 m more, for whoever updates the ground before the sky: the shadow map moves after this, in the same frame)
    const B = sunBox, casts = (b) => {
      const x = (b.min.x + b.max.x) / 2, y = (b.min.y + b.max.y) / 2, z = (b.min.z + b.max.z) / 2, h = TILE / 2, hy = b.max.y - y;
      const over = (a, v) => Math.abs(a.x * x + a.y * y + a.z * z - v) < B.r + 24 + (Math.abs(a.x) + Math.abs(a.z)) * h + Math.abs(a.y) * hy;
      return !B.r || (over(B.ax, B.x) && over(B.ay, B.y));
    };
    for (const t of this.tiles) {
      if (!this._frustum.intersectsBox(t.box)) continue;
      const dx = Math.max(t.ox - cx, 0, cx - (t.ox + TILE));
      const dz = Math.max(t.oz - cz, 0, cz - (t.oz + TILE));
      const d = Math.hypot(dx, dz, hgt * 0.7);
      let l = 0; while (d > LOD_DIST[l]) l++;
      const L = this.lods[l];
      (casts(t.box) ? L.now : L.rest).push(t);
    }
    for (let l = 0; l < LODS; l++) {
      const L = this.lods[l];
      const A = L.attr.array, n = L.mesh.geometry.instanceCount = L.now.length + L.rest.length;
      let k = 0;
      for (const list of [L.now, L.rest]) for (const t of list) {
        if (A[k] !== t.ox || A[k + 1] !== t.oz || A[k + 3] !== L.cell) { A[k] = t.ox; A[k + 1] = t.oz; A[k + 2] = TILE; A[k + 3] = L.cell; L.dirty = true; }
        k += 4;
      }
      if (!L.dirty) continue;             // the same tiles as in the last frame: nothing to upload
      L.dirty = false;
      L.attr.addUpdateRange(0, n * 4);    // (on top of what is still waiting for a draw: three uploads and clears them all)
      L.attr.needsUpdate = true;
    }
  }
}
