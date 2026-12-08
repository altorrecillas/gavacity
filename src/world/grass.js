// Grass and weeds near the camera: tufts of crossed blade cards placed on the GPU (no per-frame CPU work).
// Instance k of an N x N grid lives in the world cell floor(camera / CELL) + (k mod N, k / N) - N/2, jittered by a
// hash of that world cell, so tufts stay put while the grid follows the camera. Each tuft reads the ground data:
// the splat (only natural ground: vegetation / granular, never asphalt or paving), the 2 m ground colour and, where
// streamed, the 10 cm orthophoto (groundDetail.js) — green spots grow lush tufts, straw-coloured ones dry grass,
// brown ploughed soil and bare tracks stay bare. Heights follow the terrain triangles exactly (heightfield.js).
import * as THREE from 'three';
import { NOISE_GLSL } from '../render/glsl.js';

const N = 320;          // tufts per side
const CELL = 0.3;       // spacing (m): a 96 m square around the camera

function bladeTexture(renderer) {
  const W = 256, H = 512;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, W, H);
  let s = 12345;
  const R = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  g.lineCap = 'round';
  for (let k = 0; k < 46; k++) {
    // a blade: from the base, curving to one side, tapering; lighter towards the tip
    const x0 = W * (0.2 + 0.6 * R()), len = H * (0.45 + 0.55 * R()), bend = (R() - 0.5) * W * 0.5;
    const w0 = 4 + R() * 5, steps = 14, shade = 0.55 + 0.45 * R();
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps, t1 = (i + 1) / steps;
      const px = (t) => x0 + bend * t * t, py = (t) => H - len * t;
      const l = Math.round(255 * shade * (0.55 + 0.45 * t1));
      g.strokeStyle = `rgb(${l},${l},${l})`;
      g.lineWidth = Math.max(0.8, w0 * (1 - t0 * 0.85));
      g.beginPath(); g.moveTo(px(t0), py(t0)); g.lineTo(px(t1), py(t1)); g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace; t.flipY = true;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

function tuftGeometry() {
  // three cards crossing at 60 degrees, 1 m wide x 1 m tall (scaled per tuft in the shader), base at y = 0
  const pos = [], uv = [], nrm = [], idx = [];
  for (let k = 0; k < 3; k++) {
    const a = k * Math.PI / 3, cx = Math.cos(a) * 0.5, cz = Math.sin(a) * 0.5;
    const b = pos.length / 3;
    pos.push(-cx, 0, -cz, cx, 0, cz, cx, 1, cz, -cx, 1, -cz);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    for (let v = 0; v < 4; v++) nrm.push(0, 1, 0);
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setIndex(idx);
  g.instanceCount = N * N;
  return g;
}

export const grassUniforms = { uTime: { value: 0 }, uGrassCam: { value: new THREE.Vector2() } };

export class Grass {
  constructor(renderer, terrain) {
    const tu = terrain.uniforms;
    const mat = new THREE.MeshStandardMaterial({
      map: bladeTexture(renderer), alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide,
      roughness: 0.92, metalness: 0,
    });
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, grassUniforms, {
        hTex: tu.hTex, hInfo: tu.hInfo, hSize: tu.hSize, groundMap: tu.groundMap, splatMap: tu.splatMap,
        groundInfo: tu.groundInfo, hiMap: tu.hiMap, hiSlots: tu.hiSlots, hiOn: tu.hiOn, footMask: tu.footMask,
      });
      sh.vertexShader = /* glsl */`
uniform float uTime; uniform vec2 uGrassCam;
uniform sampler2D hTex; uniform vec4 hInfo; uniform vec2 hSize;
uniform sampler2D groundMap; uniform sampler2D splatMap; uniform vec4 groundInfo;
uniform sampler2D hiMap; uniform highp sampler2D hiSlots; uniform float hiOn; uniform sampler2D footMask;
varying vec3 vTuftCol; varying float vTuftV;
${NOISE_GLSL}
float gH(ivec2 p) { p = clamp(p, ivec2(0), ivec2(hSize) - 1); return texelFetch(hTex, p, 0).r; }
float groundY(vec2 xz) {
  vec2 g = (xz - hInfo.xy) / hInfo.z; ivec2 i = ivec2(floor(g)); vec2 f = g - vec2(i);
  float h00 = gH(i), h10 = gH(i + ivec2(1, 0)), h01 = gH(i + ivec2(0, 1)), h11 = gH(i + ivec2(1, 1));
  return f.x >= f.y ? h00 + (h10 - h00) * f.x + (h11 - h10) * f.y : h00 + (h11 - h01) * f.x + (h01 - h00) * f.y;
}
` + sh.vertexShader.replace('#include <begin_vertex>', /* glsl */`
  int iid = gl_InstanceID;
  vec2 wc = floor(uGrassCam / ${CELL.toFixed(3)}) + vec2(float(iid % ${N}), float(iid / ${N})) - ${(N / 2).toFixed(1)};
  vec2 hj = hash22(wc * 1.37 + 0.5);
  vec2 wxz = (wc + hj) * ${CELL.toFixed(3)};
  float dC = length(wxz - uGrassCam);
  // ground class and colour at the tuft
  vec2 guv = (wxz - groundInfo.xy) / groundInfo.zw;
  vec4 sp = textureLod(splatMap, guv, 0.0); sp.a = 1.0 - sp.a; sp /= max(sp.r + sp.g + sp.b + sp.a, 1e-3);
  vec3 gc = textureLod(groundMap, guv, 0.0).rgb;
  vec3 pc = gc;
  if (hiOn > 0.5) {
    ivec2 ht = ivec2(floor(wxz / 100.0)); vec4 st = texelFetch(hiSlots, ht & ivec2(3), 0);
    if (st.b > 0.5 && abs(st.r - float(ht.x)) < 0.5 && abs(st.g - float(ht.y)) < 0.5) {
      vec2 huv = wxz / 400.0;
      vec3 hi = textureLod(hiMap, huv, 1.0).rgb, lo = textureLod(hiMap, huv, 3.4).rgb;
      pc = gc * clamp(hi / max(lo, vec3(0.02)), vec3(0.3), vec3(2.4));
    }
  }
  float L = dot(pc, vec3(0.3333)) + 1e-4;
  float green = clamp(((pc.g - 0.5 * (pc.r + pc.b)) / L) * 4.0, 0.0, 1.0);     // weeds / turf
  float straw = clamp(1.0 - abs(L - 0.32) * 3.0, 0.0, 1.0) * clamp((pc.r - pc.b) / L * 2.5, 0.0, 1.0) * (1.0 - green);
  float soil = clamp((pc.r - pc.g) / L * 6.0, 0.0, 1.0) * (1.0 - green);       // reddish-brown ploughed earth
  float nat = sp.b + sp.a;
  // tufts where the photo shows weeds / turf; dry straw only in clumps on vegetated ground (scattered single
  // tufts on bare fields read as dark dots at eye level)
  float clumpG = smoothstep(0.45, 0.65, vnoise(wxz * 0.9) * 0.6 + vnoise(wxz * 3.1) * 0.4);
  float dens = nat * clamp(sp.b * 1.6 + 0.25, 0.0, 1.0)
             * max(smoothstep(0.15, 0.45, green), straw * 0.5 * clumpG * clamp(sp.b * 2.0, 0.0, 1.0)) * (1.0 - soil * 0.9);
  dens *= smoothstep(0.85, 0.95, nat);                    // no tufts creeping onto paving edges
  float keep = step(hash12(wc + 7.7), dens * 1.15);
  float hgt = (0.16 + 0.38 * green * (0.6 + 0.8 * vnoise(wxz * 0.35)) + 0.1 * hash12(wc + 3.1)) * (0.75 + 0.5 * dens);
  hgt *= 1.0 - smoothstep(30.0, 46.0, dC);                 // shrink away before the edge of the grid
  hgt *= keep;
  hgt *= 1.0 - step(0.5, texelFetch(footMask, clamp(ivec2(floor((wxz - hInfo.xy) / hInfo.z)), ivec2(0), ivec2(hSize) - 1), 0).r);   // retaining-wall cells
  float wdt = hgt * (0.9 + 0.5 * hash12(wc + 1.9));
  float ang = hash12(wc + 5.3) * 6.2832;
  float ca = cos(ang), sa = sin(ang);
  vec3 lp = vec3(ca * position.x - sa * position.z, position.y, sa * position.x + ca * position.z);
  // wind: tips sway, gusts travel across the field
  float gust = sin(uTime * 1.7 + wxz.x * 0.21 + wxz.y * 0.13) * 0.5 + 0.5;
  vec2 sway = vec2(sin(uTime * 2.3 + hj.x * 6.0), cos(uTime * 1.9 + hj.y * 6.0)) * (0.05 + 0.1 * gust) * lp.y * lp.y;
  vec3 transformed = vec3(wxz.x + lp.x * wdt + sway.x * hgt, groundY(wxz) + lp.y * hgt - 0.02, wxz.y + lp.z * wdt + sway.y * hgt);
  // colour: the ground's own colour, greener / lighter towards the tips; straw for dry grass
  vec3 baseC = mix(pc * 0.8, vec3(0.20, 0.24, 0.08), green * 0.35);
  vec3 tipC = mix(mix(pc * 1.35, vec3(0.30, 0.36, 0.10), green * 0.4), vec3(0.62, 0.52, 0.30), straw * 0.6);
  vTuftV = uv.y;
  vTuftCol = mix(baseC, tipC, uv.y);
`).replace('#include <defaultnormal_vertex>', /* glsl */`
  vec3 transformedNormal = normalMatrix * vec3(0.0, 1.0, 0.0);   // lit like the ground it grows on
`);
      sh.fragmentShader = 'varying vec3 vTuftCol; varying float vTuftV;\n' + sh.fragmentShader
        .replace('#include <map_fragment>', /* glsl */`
  vec4 bt = texture2D(map, vMapUv);
  diffuseColor.rgb = vTuftCol * (0.55 + 0.45 * bt.r);
  diffuseColor.a = bt.a;
`)
        .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n  iblIrradiance *= mix(0.55, 1.0, vTuftV);   // the base of a tuft sits in its own shade')
        .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= mix(0.6, 1.0, vTuftV);\n#include <aomap_fragment>');
    };
    mat.customProgramCacheKey = () => 'grass3';
    this.material = mat;
    this.mesh = new THREE.Mesh(tuftGeometry(), mat);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false; this.mesh.receiveShadow = true;
    this.mesh.name = 'grass';
  }

  update(camera, t) {
    grassUniforms.uGrassCam.value.set(camera.position.x, camera.position.z);
    grassUniforms.uTime.value = t;
  }
}
