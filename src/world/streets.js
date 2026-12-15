// Street-level geometry manager: raised sidewalks, curbs, road markings, zebra crossings.
import * as THREE from 'three';
import { clipUniforms, CLIP_GLSL } from './clip.js';
import { gpuOnly, uploadNextFrame, lostGeometry, uploadsWaiting } from './gpuOnly.js';
import { Q } from '../core/quality.js';
import { NOISE_GLSL } from '../render/glsl.js';
import { wxShader } from './weatherShader.js';

const PARS_V = 'attribute float kind; attribute vec3 tint; flat varying float vKind; varying vec3 vSW; varying vec3 vTint;\n';
const PARS_F = 'flat varying float vKind; varying vec3 vSW; varying vec3 vTint;\n' + NOISE_GLSL;

function makeStreetMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, clipUniforms);
    sh.vertexShader = PARS_V + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vKind = kind; vTint = tint * (255.0 / 128.0); vSW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = PARS_F + sh.fragmentShader.replace('#include <map_fragment>', /* glsl */`
  vec3 col; float rough = 0.8;
  vec2 p = vSW.xz;
  // detail fades out once a paver/tile is only a few pixels wide (pixel footprint in metres)
  vec2 fwp = fwidth(p);
  float pix = max(fwp.x, fwp.y);
  float aa = 1.0 - smoothstep(0.012, 0.045, pix);
  if (vKind < 0.5) {
    // grey "panot" pavement 20 x 20 cm, four-circle relief, worn and stained
    vec2 t = p / 0.2; vec2 f = fract(t); vec2 id = floor(t);
    float grout = 1.0 - step(0.035, f.x) * step(0.035, f.y) * step(f.x, 0.965) * step(f.y, 0.965);
    vec2 q = f - 0.5;
    float circ = 0.0;
    for (int i = 0; i < 4; i++) { vec2 c = vec2(i == 0 || i == 3 ? -0.25 : 0.25, i < 2 ? -0.25 : 0.25); circ += 1.0 - smoothstep(0.17, 0.2, length(q - c)); }
    float tv = hash12(id) * 0.12 * aa;
    col = vec3(0.50, 0.49, 0.47) * (0.92 + tv + 0.06 * (1.0 - aa)) * (1.0 - grout * 0.35 * aa - 0.05 * (1.0 - aa)) * (1.0 - circ * 0.06 * aa);
    float stain = smoothstep(0.55, 0.85, fbm(p * 0.35)) * 0.18;
    col *= (1.0 - stain) * vTint;    // pavement colour from the orthophoto (red / ochre / grey panot)
    rough = 0.78;
  } else if (vKind > 4.5 && vKind < 5.5) {
    // single-level paved platform: rectangular concrete pavers 20 x 10 cm, stretcher bond, mixed grey/brown tones
    vec2 t = vec2(p.x / 0.2 + 0.5 * floor(p.y / 0.1), p.y / 0.1);
    vec2 f = fract(t); vec2 id = floor(t);
    float joint = 1.0 - step(0.04, f.x) * step(f.x, 0.96) * step(0.08, f.y) * step(f.y, 0.92);
    float h = hash12(id);
    vec3 tone = h < 0.5 ? vec3(0.52, 0.50, 0.47) : h < 0.85 ? vec3(0.49, 0.46, 0.42) : vec3(0.55, 0.52, 0.48);
    vec3 avg = vec3(0.505, 0.483, 0.450) * 0.95;
    col = mix(avg, tone * (0.94 + 0.12 * hash12(id + 7.1)) * (1.0 - joint * 0.3), aa);
    col *= (1.0 - smoothstep(0.55, 0.85, fbm(p * 0.3)) * 0.15) * vTint;
    rough = 0.8;
  } else if (vKind > 5.5 && vKind < 6.5) {
    // planter under hedges / bushes: dark soil, bark mulch, leaf litter
    float n1 = vnoise(p * 9.0), n2 = vnoise(p * 41.0);
    col = mix(vec3(0.30, 0.24, 0.18), vec3(0.42, 0.33, 0.24), n1 * 0.7 + n2 * 0.3 * aa);
    col = mix(col, vec3(0.36, 0.38, 0.22), smoothstep(0.6, 0.85, vnoise(p * 2.3)) * 0.5);
    rough = 0.97;
  } else if (vKind < 1.5) {
    col = vec3(0.55, 0.54, 0.52) * (0.85 + 0.2 * vnoise(p * 40.0 + vSW.y * 30.0));
    rough = 0.7;
  } else if (vKind < 2.5) {
    col = vec3(0.62, 0.61, 0.59) * (0.85 + 0.25 * vnoise(p * 55.0));
    rough = 0.65;
  } else {
    // road paint, worn: kind 3..3.4 white, 7..7.4 yellow; the fraction above is how fresh it looks on the photo
    bool yel = vKind > 6.5;
    float fresh = clamp((vKind - (yel ? 7.0 : 3.0)) / 0.4, 0.0, 1.0);
    float wear = smoothstep(0.25, 0.65, vnoise(p * 3.0) * 0.6 + vnoise(p * 17.0) * 0.4);
    vec3 pc = yel ? vec3(0.86, 0.70, 0.22) : vec3(0.86);
    col = mix(pc, vec3(0.45, 0.44, 0.42), wear * mix(0.6, 0.15, fresh));
    rough = 0.55;
  }
  diffuseColor.rgb = col * col;   // approx sRGB→linear
  float stRough = rough;
`).replace('#include <roughnessmap_fragment>', 'float roughnessFactor = stRough;');
    sh.fragmentShader = CLIP_GLSL + sh.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  if (landmarkClip(vSW)) discard;');
    // wet: pavements soak and shine, puddles on the paved platforms and in sunken panots, little on the kerbs (they
    // drain), soil darkens most (weatherShader.js; off by day)
    wxShader(sh, { hAbove: '0.0', exposed: '1.0',
      porosity: 'vKind < 0.5 ? 0.42 : vKind < 1.5 ? 0.32 : vKind < 2.5 ? 0.3 : vKind < 4.5 ? 0.15 : vKind < 5.5 ? 0.42 : vKind < 6.5 ? 0.6 : 0.15',
      puddles: 'vKind < 0.5 ? 0.35 : vKind > 4.5 && vKind < 5.5 ? 0.6 : vKind > 2.5 && vKind < 3.5 || vKind > 6.5 ? 0.5 : 0.0' });
  };
  m.userData.wx = true;
  m.customProgramCacheKey = () => 'street7';
  return m;
}

// Walls and fences (tools/mapbuild step_walls): kind = part*4096 + type*256 + variant;
// type 0 wall, 1 tàpia, 2 retaining, 3 fence, 4 railing, 5 guard rail, 6 hedge, 7 jersey; part 0 face, 1 top, 2 end cap.
// wc: the facade sheet's yard wall (rgb colour, a = material 1 render 2 stone 3 brick 4 block 5 concrete | fence << 3 | 64 colour given)
const WALL_V = 'attribute float kind; attribute vec2 wv; attribute vec4 wc; flat varying float vK; flat varying vec4 vWc; varying vec2 vWv; varying vec2 vWu; varying vec3 vWp;\n';
const WALL_F = 'flat varying float vK; flat varying vec4 vWc; varying vec2 vWv; varying vec2 vWu; varying vec3 vWp;\n' + NOISE_GLSL + /* glsl */`
// box-filtered pulse train: fraction of the pixel footprint covered by the lines [k, k + w) (joints without moiré)
float ptrain(float x, float w, float dx) {
  dx = max(dx, 1e-4);
  float a = x - 0.5 * dx, b = x + 0.5 * dx;
  return ((floor(b) * w + min(fract(b), w)) - (floor(a) * w + min(fract(a), w))) / dx;
}
// rubble masonry (maçoneria): irregular stones (warped Voronoi cells, wider than tall, of mixed sizes) in a
// recessed lime mortar; returns the mortar amount, h = the stone's id hash, edge = distance to its border
float rubble(vec2 p, out float h, out float edge) {
  vec2 w = p + 0.07 * vec2(vnoise(p * 2.3), vnoise(p * 2.3 + 17.0));
  vec2 q = vec2(w.x / 0.31, w.y / 0.21);
  vec2 ip = floor(q), fp = fract(q);
  float d1 = 8.0, d2 = 8.0; vec2 id = ip;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j)), o = 0.06 + 0.88 * hash22(ip + g);
    vec2 r = g + o - fp; float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; id = ip + g; } else if (d < d2) d2 = d;
  }
  edge = sqrt(d2) - sqrt(d1);
  h = hash12(id);
  return 1.0 - smoothstep(0.03, 0.10, edge + 0.07 * (vnoise(p * 21.0) - 0.5));
}
float coverBars(float x, float bw) {      // filtered coverage of bars of relative width bw at integer x
  float fx = max(fwidth(x), 1e-4);
  float x0 = x - fx * 0.5 - 0.5 + bw * 0.5, x1 = x + fx * 0.5 - 0.5 + bw * 0.5;
  float F0 = floor(x0) * bw + clamp(fract(x0), 0.0, bw), F1 = floor(x1) * bw + clamp(fract(x1), 0.0, bw);
  return clamp((F1 - F0) / fx, 0.0, 1.0);
}
float band(float v, float a, float b) { float fv = max(fwidth(v), 1e-4); return smoothstep(a - fv, a + fv, v) * (1.0 - smoothstep(b - fv, b + fv, v)); }
`;
function decodeWall() {
  return /* glsl */`
  float part = floor(vK / 4096.0 + 0.001); float rem = vK - part * 4096.0;
  float type = floor(rem / 256.0 + 0.001); float variant = rem - type * 256.0;
  float r = fract(variant * 0.6180339 + 0.137);
  float r2 = fract(variant * 0.3819660 + 0.71);
  vec2 p = vec2(vWu.x, vWu.y);
  float above = vWv.x, hh = vWv.y;
  vec2 fw = fwidth(p); float pix = max(fw.x, fw.y);
  float aa = 1.0 - smoothstep(0.012, 0.05, pix);
  float ycode = floor(vWc.a * 255.0 + 0.5);
  float ymat = mod(ycode, 8.0), yfence = mod(floor(ycode / 8.0), 8.0), ycol = step(63.5, ycode);
`;
}
function makeWallMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = WALL_V + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vK = kind; vWc = wc; vWv = wv; vWu = uv; vWp = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = WALL_F + sh.fragmentShader.replace('#include <map_fragment>', decodeWall() + /* glsl */`
  vec3 col; float rough = 0.9; float hedgeH = 0.0; float bumpH = 0.0, bumpS = 0.0;
  if (type > 5.5 && type < 6.5) {
    // clipped hedge (pittosporum / privet / photinia): leaf clusters with dark gaps, a lighter sunlit skin, some
    // reddish new growth, and a leafy relief (bump) so the box does not read as a painted solid
    // faces: (metres along the hedge, height); top: plan position — the leaf pattern is never stretched
    vec2 hq = part > 0.5 && part < 1.5 ? vWp.xz : vec2(vWu.x, vWp.y);
    vec2 q1 = hq * 4.0, q2 = hq * 13.0 + 7.3, q3 = hq * 37.0 - 3.1;
    float n1 = vnoise(q1), n2 = vnoise(q2), n3 = vnoise(q3);
    hedgeH = n1 * 0.45 + n2 * 0.35 + n3 * 0.2;
    bumpH = hedgeH; bumpS = 0.06;
    float gap = smoothstep(0.42, 0.25, hedgeH);
    col = mix(vec3(0.28, 0.33, 0.10), vec3(0.53, 0.56, 0.18), smoothstep(0.3, 0.8, hedgeH));
    col = mix(col, vec3(0.50, 0.36, 0.22), smoothstep(0.72, 0.9, vnoise(hq * 2.1)) * 0.3);
    col *= mix(1.0, 0.5, gap) * (part > 0.5 ? 1.1 : 1.0) * mix(0.7, 1.0, smoothstep(0.0, 0.45, above));
    rough = 1.0;
  } else if (part > 0.5 && part < 1.5) {
    // coping: concrete or ceramic tiles
    col = r2 < 0.6 ? vec3(0.70, 0.69, 0.66) : r2 < 0.85 ? vec3(0.60, 0.33, 0.24) : vec3(0.80, 0.79, 0.75);
    col *= 0.9 + 0.1 * vnoise(p * 9.0);
    rough = 0.75;
  } else {
    // masonry finish
    float st;   // 0 white render, 1 cream render, 2 concrete block, 3 brick, 4 stone, 5 formwork concrete, 6 earth render, 7 precast panels
    if (ymat > 0.5 && type < 1.5) st = ymat < 1.5 ? 0.0 : ymat < 2.5 ? 4.0 : ymat < 3.5 ? 3.0 : ymat < 4.5 ? 2.0 : 5.0;
    else if (type < 0.5) st = r < 0.36 ? 0.0 : r < 0.54 ? 1.0 : r < 0.76 ? 2.0 : r < 0.9 ? 3.0 : 4.0;
    else if (type < 1.5) st = 6.0;
    else if (type < 2.5) st = ymat > 5.5 ? 7.0 : r < 0.55 ? 5.0 : 4.0;    // 7: precast panels (motorway / railway)
    else st = 5.0;
    if (st < 0.5) col = vec3(0.86, 0.85, 0.81);
    else if (st < 1.5) col = r2 < 0.5 ? vec3(0.87, 0.80, 0.64) : vec3(0.85, 0.74, 0.60);
    else if (st < 5.5 && st > 4.5) col = vec3(0.62, 0.61, 0.58);
    else if (st > 5.5 && st < 6.5) col = vec3(0.74, 0.62, 0.46);
    vec3 ycolor = vWc.rgb;
    if (ycol > 0.5 && (st < 0.5 || (st > 4.5 && st < 6.5))) col = ycolor;
    if (st < 1.5 || (st > 5.5 && st < 6.5)) {
      col *= 0.93 + 0.07 * fbm(p * vec2(1.3, 1.3)) + 0.03 * vnoise(p * 37.0) * aa;
    } else if (st < 2.5) {
      // concrete block 40 x 20, stretcher bond
      vec2 b = vec2(p.x / 0.4 + 0.5 * mod(floor(p.y / 0.2), 2.0), p.y / 0.2); vec2 db = fwidth(vec2(p.x / 0.4, p.y / 0.2));
      float mortar = 1.0 - (1.0 - ptrain(b.x + 0.0125, 0.025, db.x)) * (1.0 - ptrain(b.y + 0.025, 0.05, db.y));
      float bd = 1.0 - smoothstep(0.3, 0.7, max(db.x, db.y));
      col = (ycol > 0.5 ? ycolor : vec3(0.60, 0.60, 0.58)) * mix(0.98, 0.92 + 0.12 * hash12(floor(b)), bd) * (1.0 - mortar * 0.25);
    } else if (st < 3.5) {
      vec2 b = vec2(p.x / 0.245 + 0.5 * mod(floor(p.y / 0.075), 2.0), p.y / 0.075); vec2 db = fwidth(vec2(p.x / 0.245, p.y / 0.075));
      float mortar = 1.0 - (1.0 - ptrain(b.x + 0.02, 0.04, db.x)) * (1.0 - ptrain(b.y + 0.07, 0.14, db.y));
      vec3 b0 = ycol > 0.5 ? ycolor : vec3(0.60, 0.32, 0.22);
      float bd = 1.0 - smoothstep(0.3, 0.7, max(db.x, db.y));
      vec3 bc = b0 * mix(0.975, 0.85 + 0.25 * hash12(floor(b)), bd);
      col = mix(bc, vec3(0.62, 0.60, 0.56), mortar * 0.85);
    } else if (st < 4.5) {
      // rubble stone (maçoneria): Garraf limestone, ochre sandstone and dark slate (llicorella) in a grey lime
      // mortar sunk between them; each stone domed towards its middle (bump), split faces mottled
      float h, edge;
      float mortar = rubble(p, h, edge);
      vec3 s0 = ycol > 0.5 ? ycolor : vec3(0.56, 0.51, 0.44);
      float k = fract(h * 7.31);
      vec3 sc = k < 0.4 ? s0 * vec3(1.02, 1.0, 0.98) : k < 0.65 ? s0 * vec3(1.10, 0.98, 0.82) : k < 0.85 ? s0 * vec3(0.72, 0.70, 0.69) : s0 * vec3(0.86, 0.80, 0.74);
      sc *= mix(0.80, 1.14, fract(h * 3.7)) * (0.84 + 0.22 * vnoise(p * 13.0 + h * 9.0) + 0.08 * vnoise(p * 53.0) * aa);
      vec3 mc = vec3(0.50, 0.49, 0.46) * 0.55;               // recessed joints: in their own shadow
      col = mix(s0 * 0.9, mix(sc, mc, mortar), aa);
      bumpH = (smoothstep(0.0, 0.35, edge) * 0.8 + 0.2 * vnoise(p * 9.0 + h * 5.0)) * aa;
      bumpS = 0.035;
      rough = 0.95;
    } else if (st > 6.5) {
      // precast concrete panel retaining wall (C-32 / C-31 embankments, rail cuttings): cream panels in ~2.4 m
      // columns, each column's horizontal joints at its own height and spacing, faint tone per panel, dark recessed
      // joints, grey water streaks hanging from the joints and the top
      float colW = 2.4;
      float ci = floor(p.x / colW);
      float ph = 1.7 + 1.1 * hash12(vec2(ci, 3.7));
      float yo = p.y + hash12(vec2(ci, 9.1)) * ph;
      float ri = floor(yo / ph);
      vec2 db = fwidth(vec2(p.x / colW, yo / ph));
      float jt = 1.0 - (1.0 - ptrain(p.x / colW + 0.006, 0.012, db.x)) * (1.0 - ptrain(yo / ph + 0.006 * 2.4 / ph, 0.012 * 2.4 / ph, db.y));
      float bd = 1.0 - smoothstep(0.3, 0.7, max(db.x, db.y));
      float pr = hash12(vec2(ci, ri) + 0.5);
      col = vec3(0.94, 0.88, 0.76) * mix(1.0, 0.94 + 0.10 * pr, bd);   // warm cream: shaded faces read 200,189,167 in Street View
      col *= 0.95 + 0.05 * fbm(p * vec2(0.9, 1.6)) + 0.02 * vnoise(p * 31.0) * aa;
      // streaks: narrow vertical runs below joints and the coping, fading downwards
      float fy = fract(yo / ph);
      float run = smoothstep(0.55, 0.85, vnoise(vec2(p.x * 3.1, ci * 1.7))) * smoothstep(0.0, 1.0, fy);
      col *= 1.0 - 0.12 * run * aa - 0.10 * smoothstep(0.6, 0.95, vnoise(vec2(p.x * 1.3, 0.5))) * smoothstep(hh - 2.5, hh, above);
      col = mix(col, vec3(0.42, 0.41, 0.38), jt * 0.8 * bd);
      bumpH = (1.0 - jt) * bd; bumpS = 0.012;
      rough = 0.88;
    } else {
      // board-formed concrete
      float boards = 0.04 * (hash12(vec2(floor(p.y / 0.2), 1.0)) - 0.5) - 0.06 * (1.0 - step(0.03, fract(p.y / 0.2))) * aa;
      col *= 0.95 + boards + 0.06 * fbm(p * 2.1);
    }
    // weathering: dirt and splash at the foot, rain streaks from the top
    col *= mix(0.72, 1.0, smoothstep(0.0, 0.45, above));
    col *= 1.0 - 0.10 * smoothstep(0.55, 0.9, vnoise(vec2(p.x * 2.7, p.y * 0.35))) * smoothstep(hh - 1.2, hh, above);
  }
  diffuseColor.rgb = col * col;
  float wRough = rough;
`).replace('#include <roughnessmap_fragment>', 'float roughnessFactor = wRough;').replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    // bump from the leaf / stone relief (screen-space derivatives, as three's perturbNormalArb); uniform flow
    vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
    float bh = bumpH * bumpS;
    float bx = dFdx(bh), by = dFdy(bh);
    vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
    float det = dot(dpx, r1);
    vec3 grad = sign(det) * (bx * r1 + by * r2);
    if (bumpS > 0.0 && abs(det) > 1e-12) normal = normalize(abs(det) * normal - grad);
  }`);
    wxShader(sh, { hAbove: 'vWv.x', porosity: 'type > 5.5 && type < 6.5 ? 0.2 : 0.38' });     // hedges: leaves, little
  };
  m.userData.wx = true;
  m.customProgramCacheKey = () => 'wall8';
  return m;
}
function makeFenceMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = WALL_V + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vK = kind; vWc = wc; vWv = wv; vWu = uv; vWp = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = WALL_F + sh.fragmentShader.replace('#include <map_fragment>', decodeWall() + /* glsl */`
  vec3 col; float rough = 0.55, metal = 0.4; float cov;
  float fromTop = hh - above;
  if (type < 3.5) {
    // fence: posts every 2.5 m; torsion mesh, vertical bars or welded panels; some on a low concrete plinth
    float plinth = yfence > 0.5 ? 0.0 : r2 < 0.4 ? 0.35 : 0.0;
    float post = coverBars(p.x / 2.5, 0.06 / 2.5);
    float fill;
    float sty = yfence < 0.5 ? r : yfence < 1.5 ? 0.6 : yfence < 2.5 ? 0.2 : 0.9;
    if (yfence > 2.5) {
      // solid panels (sheet metal / boards) between posts
      fill = 1.0;
      col = r2 < 0.5 ? vec3(0.20, 0.30, 0.23) : vec3(0.24, 0.24, 0.25);
      col *= 0.92 + 0.08 * coverBars(p.x / 0.15, 0.5);
    } else if (sty < 0.45) {
      vec2 d = vec2(p.x + above, p.x - above) / 0.07;           // rhombic chain-link, 5 cm wire spacing
      fill = max(coverBars(d.x, 0.07), coverBars(d.y, 0.07));
      fill = max(fill, band(fromTop, 0.0, 0.03));
      col = r2 < 0.75 ? vec3(0.20, 0.36, 0.22) : vec3(0.66, 0.68, 0.68);
    } else if (sty < 0.75) {
      fill = max(coverBars(p.x / 0.12, 0.022 / 0.12), max(band(fromTop, 0.03, 0.08), band(above, plinth + 0.06, plinth + 0.11)));
      col = r2 < 0.5 ? vec3(0.12, 0.13, 0.13) : vec3(0.18, 0.28, 0.21);
    } else {
      fill = max(coverBars(p.x / 0.2, 0.012), coverBars(above / 0.05, 0.08));
      fill = max(fill, band(fract(above / 0.9), 0.0, 0.03));
      col = vec3(0.18, 0.30, 0.22);
    }
    cov = max(fill, post);
    if (above < plinth) { cov = 1.0; col = vec3(0.64, 0.63, 0.60) * (0.9 + 0.1 * vnoise(p * 7.0)); metal = 0.0; rough = 0.9; }
  } else if (type < 4.5) {
    // railing: 11 cm balusters, handrail, bottom rail
    cov = max(coverBars(p.x / 0.11, 0.02 / 0.11), max(band(fromTop, 0.0, 0.05), band(above, 0.08, 0.12)));
    cov = max(cov, coverBars(p.x / 1.8, 0.05 / 1.8));
    col = r < 0.5 ? vec3(0.13, 0.13, 0.14) : r < 0.8 ? vec3(0.66, 0.68, 0.69) : vec3(0.17, 0.27, 0.21);
  } else {
    // guard rail: galvanised W-beam on posts every 2 m
    float beam = band(above, hh - 0.32, hh - 0.02);
    float post = coverBars(p.x / 2.0, 0.1 / 2.0) * (1.0 - step(hh - 0.04, above));
    cov = max(beam, post);
    float w = 0.5 + 0.5 * cos((above - (hh - 0.32)) / 0.3 * 6.2832 * 1.5);
    col = vec3(0.62, 0.64, 0.65) * (0.75 + 0.3 * w) * (beam > 0.5 ? 1.0 : 0.85);
    metal = 0.7; rough = 0.45;
  }
  float dith = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (cov < max(dith, 0.02)) discard;
  diffuseColor.rgb = col * col;
  float fRough = rough, fMetal = metal;
`).replace('#include <roughnessmap_fragment>', 'float roughnessFactor = fRough;').replace('#include <metalnessmap_fragment>', 'float metalnessFactor = fMetal;');
    wxShader(sh, { hAbove: 'vWv.x', porosity: 'fMetal > 0.2 ? 0.05 : 0.35' });
  };
  m.userData.wx = true;
  m.customProgramCacheKey = () => 'fence2';
  return m;
}

export class Streets {
  constructor(heightfield, sidewalkPack, vectorPack, wallPack = null, markPack = null, orthoMarkPack = null) {
    this.hf = heightfield; this.sw = sidewalkPack; this.vec = vectorPack; this.walls = wallPack; this.marks = markPack; this.omarks = orthoMarkPack;
    this.wallMat = makeWallMaterial();
    this.fenceMat = makeFenceMaterial();
    this.group = new THREE.Group(); this.group.name = 'streets';
    this.mat = makeStreetMaterial();
    this.markMat = makeStreetMaterial();
    this.markMat.polygonOffset = true; this.markMat.polygonOffsetFactor = -2; this.markMat.polygonOffsetUnits = -4;
    this.chunks = new Map(); this.queue = []; this.busy = false; this.pend = new Set();
    // streaming: a chunk's sidewalks, curbs, markings, walls and fences exist only within buildDist m of the
    // camera (horizontal distance to the chunk square) and are freed beyond dropDist; the orthophoto carries
    // the street pattern further out (a 15 cm curb is under a pixel past ~400 m at eye height)
    this.buildDist = 600 * Q.ds; this.dropDist = 750 * Q.ds;
    this._sx = Infinity; this._sz = Infinity; this._cx = 0; this._cz = 0;
    const c = sidewalkPack.meta.chunk;
    this.total = c.nx * c.nz;
  }
  init() {
    return new Promise((resolve) => {
      this.worker = new Worker(new URL('./streets.worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev) => {
        const m = ev.data;
        if (m.type === 'ready') resolve();
        else if (m.type === 'chunk') this._chunk(m);
        else if (m.type === 'batchDone') { this.busy = false; this._pump(); }
      };
      const hf = this.hf;
      this.worker.postMessage({
        type: 'init',
        height: { x0: hf.x0, z0: hf.z0, step: hf.step, nx: hf.nx, nz: hf.nz, h: hf.h.slice(), feet: hf.feetArr ? hf.feetArr.slice() : null },
        sidewalks: { meta: this.sw.meta, arrays: { tris: this.sw.arrays.tris.slice(), kind: this.sw.arrays.kind ? this.sw.arrays.kind.slice() : null, tint: this.sw.arrays.tint ? this.sw.arrays.tint.slice() : null, chunkFirst: this.sw.arrays.chunkFirst.slice(), chunkCount: this.sw.arrays.chunkCount.slice() } },
        vectors: { meta: this.vec.meta, arrays: Object.fromEntries(Object.entries(this.vec.arrays).map(([k, v]) => [k, v.slice()])) },
        omarks: this.omarks ? { meta: this.omarks.meta, arrays: Object.fromEntries(Object.entries(this.omarks.arrays).map(([k, v]) => [k, v.slice()])) } : null,
        marks: this.marks ? { meta: this.marks.meta, arrays: { pts: this.marks.arrays.pts.slice(), lines: this.marks.arrays.lines.slice() } } : null,
        walls: this.walls ? { meta: this.walls.meta, arrays: { pts: this.walls.arrays.pts.slice(), walls: this.walls.arrays.walls.slice(), pm: this.walls.arrays.pm ? this.walls.arrays.pm.slice() : null } } : null,
      });
      // the worker has its own copies: the main thread keeps only the chunk grid (pack buffers are freed)
      for (const p of [this.sw, this.vec, this.walls, this.marks, this.omarks]) if (p) p.arrays = null;
    });
  }
  _geo(d) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(d.nrm, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(d.uv, 2));
    g.setAttribute('kind', new THREE.BufferAttribute(d.kind, 1));
    if (d.wv) g.setAttribute('wv', new THREE.BufferAttribute(d.wv, 2));
    if (d.wc) g.setAttribute('wc', new THREE.BufferAttribute(d.wc, 4, true));
    if (d.tint) g.setAttribute('tint', new THREE.BufferAttribute(d.tint, 3, true));
    g.setIndex(new THREE.BufferAttribute(d.idx, 1));
    g.computeBoundingSphere();
    return gpuOnly(g);
  }
  _chunk(m) {
    this.pend.delete(m.chunk);
    if (this._dist(m.chunk, this._cx, this._cz) > this.dropDist) return;   // the camera moved on while it was being built
    const e = {};
    // (spread: shown as the per-frame upload budget allows, see gpuOnly.js; walls and fences are toggled by _vis)
    const add = (d, mat, name, shadow, spread = true) => {
      if (!d.idx.length) return null;
      const mesh = new THREE.Mesh(this._geo(d), mat);
      mesh.receiveShadow = true; mesh.castShadow = shadow; mesh.name = name; mesh.matrixAutoUpdate = false;
      uploadNextFrame(mesh, { spread });
      this.group.add(mesh); return mesh;
    };
    e.side = add(m.side, this.mat, 'sidewalk' + m.chunk, false);
    e.curb = add(m.curb, this.mat, 'curb' + m.chunk, false);
    e.mark = add(m.mark, this.markMat, 'marks' + m.chunk, false);
    e.wall = add(m.wall, this.wallMat, 'walls' + m.chunk, true, false);
    e.fence = add(m.fence, this.fenceMat, 'fences' + m.chunk, false, false);
    const c = this.sw.meta.chunk, i = m.chunk % c.nx, j = Math.floor(m.chunk / c.nx);
    e.cx = c.x0 + (i + 0.5) * c.size; e.cz = c.z0 + (j + 0.5) * c.size;
    if (this._cam) this._vis(e);
    this.chunks.set(m.chunk, e);
  }
  _dist(id, x, z) {
    const c = this.sw.meta.chunk, i = id % c.nx, j = (id / c.nx) | 0, h = c.size / 2;
    const dx = Math.max(Math.abs(x - (c.x0 + (i + 0.5) * c.size)) - h, 0), dz = Math.max(Math.abs(z - (c.z0 + (j + 0.5) * c.size)) - h, 0);
    return Math.hypot(dx, dz);
  }
  _drop(id, dispose = true) {
    const e = this.chunks.get(id);
    for (const k of ['side', 'curb', 'mark', 'wall', 'fence']) if (e[k]) { this.group.remove(e[k]); if (dispose) e[k].geometry.dispose(); }
    this.chunks.delete(id);
  }
  // free the chunks left behind and queue the missing ones around (x, z), nearest first
  requestAll(x, z) {
    this._sx = this._cx = x; this._sz = this._cz = z;
    const c = this.sw.meta.chunk, list = [];
    for (let id = 0; id < c.nx * c.nz; id++) {
      const d = this._dist(id, x, z);
      if (this.chunks.has(id)) { if (d > this.dropDist) this._drop(id); continue; }
      if (d < this.buildDist && !this.pend.has(id)) list.push([d, id]);
    }
    list.sort((a, b) => a[0] - b[0]);
    this.queue = list.map(v => v[1]);
    this._pump();
  }
  _pump() {
    if (this.busy || !this.queue.length) return;
    this.busy = true;
    const ids = this.queue.splice(0, 8);
    for (const id of ids) this.pend.add(id);
    this.worker.postMessage({ type: 'build', chunks: ids });
  }
  // walls and fences are small: draw them only in chunks near the camera
  _vis(e) {
    const d = Math.max(0, Math.hypot(e.cx - this._cam.x, e.cz - this._cam.z) - 181);
    if (e.wall) e.wall.visible = d < 420 * Q.ds;
    if (e.fence) e.fence.visible = d < 220 * Q.ds;
  }
  update(camera) {
    const p = this._cam = camera.position;
    this._cx = p.x; this._cz = p.z;
    if (Math.hypot(p.x - this._sx, p.z - this._sz) > 16) this.requestAll(p.x, p.z);
    for (const e of this.chunks.values()) this._vis(e);
  }
  // after a WebGL context loss: free the chunks whose arrays were dropped and rebuild them (see Buildings)
  rebuildLost() {
    let n = 0;
    for (const [id, e] of [...this.chunks]) {
      if (!['side', 'curb', 'mark', 'wall', 'fence'].some((k) => e[k] && lostGeometry(e[k].geometry))) continue;
      this._drop(id, false); n++;      // its GL buffers died with the old context
    }
    this._sx = Infinity;
    return n;
  }
  // true once every chunk the camera at its current position needs is built (render harness waits on this)
  idle(camera) {
    if (camera) this.requestAll(camera.position.x, camera.position.z);
    return !this.busy && !this.queue.length && !uploadsWaiting();
  }
  get done() { return !this.busy && !this.queue.length && this._sx !== Infinity && !uploadsWaiting(); }
}
