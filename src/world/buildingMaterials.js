// Procedural facade + roof materials (MeshStandardMaterial extended via onBeforeCompile).
// Facade attributes: uv = (metres along wall edge, metres above building ground ref),
// fex = (edge length, floor height, style + 16*kind, floors + seed), fcol = facade sheet (3 bytes).
// Walls and roofs come packed (buildings.worker.js Pack, which has the formats): their vertex shaders unpack them first.
import * as THREE from 'three';
import { NOISE_GLSL } from '../render/glsl.js';
import { STREET_REFL } from './streetRefl.js';
import { wxShader } from './weatherShader.js';

export const facadeUniforms = {
  uFacadeTex: { value: null },     // facade sheets (buildings.js)
  uNight: { value: 0 },
  uDebug: { value: 0 },
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },   // towards the sun (main.js): shadows inside window reveals
};

const FACADE_PARS_V = /* glsl */`
attribute vec4 fex;
attribute vec4 fcol;
varying vec2 vFUv;
flat varying vec4 vFEx;
flat varying vec4 vFCol;
varying vec3 vFWorld;
varying vec3 vFNrmW;
`;
const FACADE_RAW_V = /* glsl */`
  vFUv = uv; vFEx = fex; vFCol = fcol;
`;
const FACADE_PACK_V = /* glsl */`
  {
    vec2 b = floor(fcol.ba * 255.0 + 0.5);
    vFUv = uv / vec2(224.0, 300.0) - vec2(0.05, 40.0);
    vFEx = vec4((fex.x + (b.y + 0.5) / 256.0) / 224.0, fex.y / 1500.0, b.x, uintBitsToFloat(uint(fex.z + 0.5) | (uint(fex.w + 0.5) << 16u)));
    vFCol = vec4(fcol.rg, 0.0, 1.0);
  }
`;
const FACADE_MAIN_V = /* glsl */`
  vFWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
  vFNrmW = normalize(mat3(modelMatrix) * objectNormal);
`;

const FACADE_PARS_F = /* glsl */`
uniform float uNight;
uniform float uTime;
uniform float uDebug;
uniform vec3 uSunDir;
uniform highp sampler2D uFacadeTex;
varying vec2 vFUv;
flat varying vec4 vFEx;
flat varying vec4 vFCol;
varying vec3 vFWorld;
varying vec3 vFNrmW;
${NOISE_GLSL}
vec3 srgb(vec3 c) { return pow(c, vec3(2.2)); }
vec3 srgb8(ivec3 c) { return pow(vec3(c) / 255.0, vec3(2.2)); }
// ---- facade sheet (tools/mapbuild/FACADES.md): 20 RGBA8 texels per parcel ----
int fdId() { ivec4 c = ivec4(vFCol * 255.0 + 0.5); return c.r + c.g * 256 + c.b * 65536; }
ivec4 fdT(int id, int k) { return ivec4(texelFetch(uFacadeTex, ivec2((id & 255) * 20 + k, id >> 8), 0) * 255.0 + 0.5); }
int nib(ivec4 t, int j) { int b = j < 2 ? t.r : j < 4 ? t.g : j < 6 ? t.b : t.a; return (j & 1) == 0 ? (b & 15) : (b >> 4); }
int w2at0(ivec4 t0) { return (t0.a >> 3) & 15; }
int nibCount(ivec4 t) { int n = 0; for (int j = 0; j < 8; j++) { if (nib(t, j) == 15) break; n++; } return n; }
// wall finishes: 0 render, 1 brick, 2 stone, 3 ceramic tile, 4 concrete, 5 metal panel, 6 glass, 7 corrugated
// fraction of the pixel footprint [x - dx/2, x + dx/2] covered by the lines [k, k + w) (box-filtered pulse train:
// thin joints and mortar fade to their average instead of aliasing into moiré)
float ptrain(float x, float w, float dx) {
  dx = max(dx, 1e-4);
  float a = x - 0.5 * dx, b = x + 0.5 * dx;
  return ((floor(b) * w + min(fract(b), w)) - (floor(a) * w + min(fract(a), w))) / dx;
}
float gridCov(vec2 p, vec2 w) {
  vec2 d = fwidth(p);
  float cx = ptrain(p.x + 0.5 * w.x, w.x, d.x), cy = ptrain(p.y + 0.5 * w.y, w.y, d.y);
  return 1.0 - (1.0 - cx) * (1.0 - cy);
}
vec3 finish(int m, vec3 c, vec2 q, float seed, float aa, inout float rough, inout float metal) {
  if (m == 1) {
    // running-bond brick 24.5 x 7.5 cm, ~1 cm recessed joints in a grey mortar
    vec2 b0 = vec2(q.x / 0.245, q.y / 0.075);
    vec2 db = fwidth(b0);
    vec2 b = b0; b.x += mod(floor(b.y), 2.0) * 0.5;
    float mortar = 1.0 - (1.0 - ptrain(b.x + 0.02, 0.04, db.x)) * (1.0 - ptrain(b.y + 0.065, 0.13, db.y));
    float bd = 1.0 - smoothstep(0.3, 0.7, max(db.x, db.y));
    // handmade facing brick: each brick its own tone, about one in ten darker (over-fired) and a touch redder
    float hb = hash12(floor(b) + seed * 100.0), burnt = step(0.9, hash12(floor(b) * 1.7 + seed * 31.0));
    vec3 bc = c * mix(0.97, (0.8 + 0.38 * hb) * mix(1.0, 0.72, burnt), bd);
    bc = mix(bc, bc * vec3(1.0, 0.86, 0.84), burnt * bd);
    vec3 mo = srgb(vec3(.66,.62,.56));
    return mix(bc, mo, mortar * 0.85);
  }
  if (m == 2) {
    // stone cladding (granite / limestone slabs, 60 x 40 cm, stacked): fine speckle, thin joints, a little sheen
    vec2 sq = vec2(q.x / 0.6, q.y / 0.4);
    float j = gridCov(sq, vec2(0.008, 0.012));
    float slab = 0.95 + 0.1 * hash12(floor(sq) + seed * 7.0);
    float speck = mix(1.0, 0.82 + 0.36 * hash12(floor(q / 0.012)), aa * 0.6) * mix(1.0, 0.9 + 0.2 * vnoise(q * 9.0), aa);
    rough = 0.5;
    return c * slab * speck * (1.0 - j * 0.35);
  }
  if (m == 3) {
    float j = gridCov(q / 0.1, vec2(0.06));
    rough = 0.35;
    float td = 1.0 - smoothstep(0.3, 0.7, max(fwidth(q.x), fwidth(q.y)) / 0.1);
    return c * mix(0.98, 0.9 + 0.16 * hash12(floor(q / 0.1) + seed), td) * (1.0 - j * 0.2);
  }
  if (m == 4) {
    float j = gridCov(vec2(q.x / 2.4, q.y / 1.2), vec2(0.012));
    return c * (0.88 + 0.14 * vnoise(q * 1.5 + seed * 9.0)) * (1.0 - j * 0.18);
  }
  if (m == 5 || m == 7) {
    float rib = m == 7 ? 0.5 + 0.5 * sin(q.x * 6.2832 / 0.18) : step(0.97, fract(q.x / 1.0));
    float pan = step(0.985, fract(q.y / (m == 7 ? 6.0 : 1.2)));
    rough = 0.5; metal = 0.4;
    return c * (m == 7 ? 0.84 + 0.16 * rib : 1.0 - 0.25 * rib * aa) * (1.0 - pan * 0.2);
  }
  if (m == 6) { rough = 0.08; metal = 0.6; float g = step(0.985, fract(q.x / 1.5)) + step(0.98, fract(q.y / 3.0)); return mix(c * 0.5, srgb(vec3(.5)), min(g, 1.0)); }
  // render: soft mottling, painted
  return c * (0.93 + 0.1 * vnoise(q * vec2(1.3, 0.9) + seed * 50.0) + 0.04 * vnoise(q * 6.0 + seed * 20.0));
}
// fake room behind a window (interior mapping in the window cell)
vec3 interior(vec2 cell, vec2 cellSize, vec3 V, vec3 T, vec3 N, float rnd, out float lit) {
  vec3 rd = normalize(vec3(dot(V, T), V.y, max(-dot(V, N), 0.05)));
  rd.x = abs(rd.x) < 1e-3 ? 1e-3 : rd.x;
  rd.y = abs(rd.y) < 1e-3 ? 1e-3 : rd.y;
  vec3 ro = vec3(clamp(cell, vec2(0.0), cellSize), 0.0);
  float depth = 3.6 + rnd * 2.0;
  vec3 tmax = vec3(((rd.x > 0.0 ? cellSize.x : 0.0) - ro.x) / rd.x, ((rd.y > 0.0 ? cellSize.y : 0.0) - ro.y) / rd.y, depth / rd.z);
  tmax = max(tmax, vec3(0.0));
  float t = min(min(tmax.x, tmax.y), tmax.z);
  vec3 hit = ro + rd * t;
  vec3 col;
  float hue = hash11(rnd * 91.7);
  vec3 wallC = mix(vec3(.82,.78,.70), vec3(.70,.74,.78), hue);
  if (t == tmax.z) { col = wallC * 0.95;
    float sofa = step(hit.y, 0.85) * step(0.35, fract(hit.x / cellSize.x * 0.5 + rnd));
    col = mix(col, mix(vec3(.25,.18,.14), vec3(.35,.38,.45), hue), sofa * 0.8); }
  else if (t == tmax.y) col = rd.y > 0.0 ? vec3(.92) : mix(vec3(.45,.30,.20), vec3(.62,.58,.52), hue);
  else col = wallC * 0.8;
  float shade = 0.55 + 0.45 * (1.0 - clamp(hit.z / depth, 0.0, 1.0));
  lit = step(0.55, hash11(rnd * 13.1));
  return srgb(col) * shade;
}
// a room seen lit at night (uNight, from world/weather.js; nothing of this shows by day): about a third of the
// windows, most under warm lamps (2700-3000 K), some under cooler LEDs, a few lit only by a television (blue,
// flickering); net curtains glow evenly in some. Brightest towards the ceiling lamp.
vec3 nightWin(vec3 room, float rnd, vec2 wc, vec2 cs) {
  float h = hash11(rnd * 29.3 + 0.17);
  if (h > 0.34) return vec3(0.0);
  float k = hash11(rnd * 71.3);
  vec3 lamp = k < 0.55 ? vec3(1.0, 0.56, 0.25) : k < 0.85 ? vec3(1.0, 0.7, 0.42) : vec3(0.8, 0.88, 1.0);
  float g = 0.6 + 0.8 * hash11(rnd * 5.1);
  if (h < 0.035) {
    float fl = hash11(floor(uTime * 6.0) * 0.37 + rnd * 31.0);
    lamp = vec3(0.3, 0.45, 1.0) * (0.25 + 0.45 * fl); g = 1.0;
  }
  float y = clamp(wc.y / max(cs.y, 0.5), 0.0, 1.0);
  vec3 c = (room * 2.0 + 0.06) * lamp * g * (0.7 + 0.6 * y);
  float curtain = step(0.6, hash11(rnd * 3.9));
  c = mix(c, lamp * g * 0.55 * (0.85 + 0.3 * vnoise(wc * vec2(9.0, 0.7) + rnd)), curtain * 0.8);
  return c * 0.085;
}
// ground floor slot widths: P portal, G garage, D door, W window, I industrial door fixed; the rest share
float bandF(float v, float a, float b) { float fv = max(fwidth(v), 1e-4); return smoothstep(a - fv, a + fv, v) * (1.0 - smoothstep(b - fv, b + fv, v)); }
float slotFixed(int c) { return c == 3 ? 1.7 : c == 4 ? 2.9 : c == 5 ? 1.2 : c == 6 ? 1.4 : c == 7 ? 4.6 : c == 11 ? 1.9 : 0.0; }
`;

const FACADE_MAP_F = /* glsl */`
  float kind = floor(vFEx.z / 16.0 + 0.001);
  float floors = max(floor(vFEx.w), 1.0);
  float seed = fract(vFEx.w);
  float fh = max(vFEx.y, 2.4);
  float len = vFEx.x;
  float u = vFUv.x, v = vFUv.y;
  vec3 Nw = normalize(vFNrmW);
  vec3 Tw = normalize(cross(vec3(0.0, 1.0, 0.0), Nw) + 1e-5);
  // u runs along +Tw or -Tw depending on the wall's winding: the sign from the screen derivatives (uniform flow)
  float suF = dot(Tw, dFdx(vFWorld)) * dFdx(vFUv.x) + dot(Tw, dFdy(vFWorld)) * dFdy(vFUv.x) < 0.0 ? -1.0 : 1.0;
  vec3 wpos = vFWorld;
  int fid = fdId();
  ivec4 T0 = fdT(fid, 0), T1 = fdT(fid, 1), T2 = fdT(fid, 2), T3 = fdT(fid, 3), T4 = fdT(fid, 4), T5 = fdT(fid, 5), T6 = fdT(fid, 6);
  ivec4 T7 = fdT(fid, 7), T8 = fdT(fid, 8), T9 = fdT(fid, 9), T10 = fdT(fid, 10), T11 = fdT(fid, 11), T12 = fdT(fid, 12), T13 = fdT(fid, 13), T14 = fdT(fid, 14);
  ivec4 T15 = fdT(fid, 15), T16 = fdT(fid, 16), T17 = fdT(fid, 17), T18 = fdT(fid, 18), T19 = fdT(fid, 19);
  vec3 slabC = T15.a > 0 ? srgb8(T15.rgb) : w2at0(T0) == 7 ? srgb8(T1.rgb) : srgb(vec3(.74,.72,.68));
  int parT = T14.a; vec3 parC = srgb8(T16.rgb);
  vec3 wallC = srgb8(T0.rgb); int fmat = T0.a & 7; int w2at = (T0.a >> 3) & 15;
  vec3 wall2C = srgb8(T1.rgb); int fmat2 = T1.a & 7;
  vec3 baseC = srgb8(T2.rgb); float baseH = float(T2.a & 31) / 10.0; int baseMat = T2.a >> 5;
  vec3 shutC = srgb8(T3.rgb); int shutT = T3.a;
  vec3 frameC = srgb8(T4.rgb); int balcT = T4.a & 3; bool cornice = (T4.a & 32) != 0; bool attic = (T4.a & 64) != 0;
  int bkind = T5.a;
  vec3 awnC = srgb8(T6.rgb); bool hasAwn = T6.a > 0;
  int nb = max(T10.a, 1); float bw = max(float(T11.a) / 10.0, 1.2);
  float winW = float(T13.r) / 255.0; float gcap = float(T13.g) / 10.0;
  int ntop = nibCount(T12);
  float rough = 0.88; float metal = 0.0; vec3 emis = vec3(0.0);
  vec2 fw = fwidth(vec2(u, v));
  float pix = max(fw.x, fw.y);                 // metres per pixel on the facade
  float detailAA = 1.0 - smoothstep(0.02, 0.06, pix);
  bool street = kind > 7.5 && kind < 12.5;     // street front (3D balconies near the camera)
  bool party = kind > 12.5 && kind < 13.5;     // party wall (medianera): blank
  bool plainK = kind > 13.5;                   // gable triangle / parapet inner face
  bool balc3d = street && length(wpos - cameraPosition) < 150.0;
  // ---- floors: a ground floor with shops is taller, the others share the rest ----
  float usable = fh * floors;
  float gfh = fh, fhu = fh;
  if (gcap > 0.0 && floors >= 3.0) { gfh = clamp(usable - (floors - 1.0) * 2.85, fh, gcap); fhu = (usable - gfh) / (floors - 1.0); }
  float floorIdx = v < gfh ? 0.0 : 1.0 + floor((v - gfh) / fhu);
  float fv = v < gfh ? v : (v - gfh) - (floorIdx - 1.0) * fhu;
  float curH = floorIdx < 0.5 ? gfh : fhu;
  bool topFloor = floorIdx > floors - 1.5 && floors >= 2.0;
  // ---- bays ----
  float nwin = max(1.0, floor(len / bw + 0.5));
  float Sa = len / nwin;
  float ci = clamp(floor(u / Sa), 0.0, nwin - 1.0);
  float fx = u - ci * Sa;
  // ---- which finish covers this point ----
  bool sec = false;
  if (w2at == 1) sec = floorIdx < 0.5;
  else if (w2at == 2) sec = topFloor;
  else if (w2at == 3) sec = floorIdx > 0.5;
  else if (w2at == 5) sec = floorIdx > 0.5 && (fx < 0.28 || fx > Sa - 0.28);
  else if (w2at == 6) sec = floorIdx > 0.5 && fv < 0.32;
  else if (w2at == 8) sec = len > 2.5 && (u < 0.55 || u > len - 0.55);   // corner pilasters: not on every 2 m step of a stepped front
  else if (w2at == 9) sec = mod(ci, 2.0) > 0.5 && floorIdx > 0.5;
  vec3 wall = finish(sec ? fmat2 : fmat, sec ? wall2C : wallC, vec2(u, v), seed, detailAA, rough, metal);
  // grime: darker near the ground, streaks under the cornice
  wall *= 1.0 - ((1.0 - smoothstep(0.0, 1.4, v)) * 0.18 + vnoise(vec2(u * 3.0, v * 0.25) + seed * 7.0) * 0.07);
  if (baseH >= 2.95) baseH = gfh;     // 3.0 in the sheet = the whole ground floor clad (stone, tile, a second colour)
  if (baseH > 0.0 && v < baseH && !party) {
    float r2 = 0.9, m2 = 0.0;
    wall = finish(baseMat == 1 ? 2 : baseMat == 2 ? 3 : baseMat == 4 ? 1 : 0, baseC, vec2(u, v), seed + 0.3, detailAA, r2, m2);
    if (abs(v - baseH) < 0.025) wall *= 0.7;    // top edge of the plinth
  }
  if (v < 0.0) wall = srgb(vec3(.50,.48,.45));
  vec3 col = wall;
  // roof parapet in its own finish: solid, balustrade (balusters with shaded gaps)
  if (!party && parT > 0 && v > usable + 0.05) {
    col = parC * (0.92 + 0.08 * vnoise(vec2(u, v) * 3.0));
    if (parT == 2) {
      float bq = fract(u / 0.22);
      float gap = step(0.3, bq) * step(bq, 0.7) * step(usable + 0.22, v) * step(v, usable + 0.85);
      col = mix(col, col * 0.3, gap * mix(0.6, 1.0, detailAA));
      col *= 1.0 - 0.25 * (1.0 - step(0.04, abs(v - usable - 0.88)));
    }
  }
  // cornice: a projecting band at the top of the wall
  if (cornice && !party && v > usable - 0.4 && v < usable + 0.1) col = mix(wall, srgb(vec3(.86,.84,.80)), 0.5) * (v < usable - 0.28 ? 0.62 : 1.0);
  // ---- openings ----
  if (!party && !plainK && v > 0.0 && floorIdx < floors) {
    vec3 V = normalize(wpos - cameraPosition);
    int code = 0;                  // upper: 0 X 1 W 2 B 3 C 4 F 5 L 6 T 7 s 8 H 9 G ; ground: 16 + letter
    float x0 = 0.0, x1 = 0.0, y0 = 0.0, y1 = 0.0, cellX = fx, rnd = 0.0;
    int signI = -1;
    // (a short step of a stepped street front, <= 2.5 m, keeps one opening per bay: the slot list is for the whole
    // frontage and would be squeezed onto every step)
    if (floorIdx < 0.5 && floors >= 1.0 && street && len > 2.5) {
      // ground floor: slots laid out along the whole wall
      float sumF = 0.0, nflex = 0.0; int cnt = 0;
      for (int j = 0; j < 8; j++) { int c = nib(T9, j); if (c == 15) break; cnt++; float f = slotFixed(c); sumF += f; nflex += f > 0.0 ? 0.0 : 1.0; }
      float sc = 1.0, flexW = nflex > 0.0 ? (len - sumF) / nflex : 0.0;
      if (flexW < 2.0 && nflex > 0.0) { sc = len / (sumF + 2.0 * nflex); flexW = 2.0 * sc; }
      else if (nflex < 0.5) sc = len / max(sumF, 1e-3);
      float s0 = 0.0; int si = 0;
      for (int j = 0; j < 8; j++) {
        if (j >= cnt) break;
        int c = nib(T9, j); float f = slotFixed(c); float w = f > 0.0 ? f * sc : flexW;
        if (u >= s0 && u < s0 + w || j == cnt - 1) { code = 16 + c; cellX = u - s0; rnd = hash12(vec2(float(j), seed * 97.0));
          float sw = w;
          if (c == 1 || c == 2) { x0 = 0.22; x1 = sw - 0.22; y0 = 0.05; y1 = gfh - 0.85; signI = si; }
          else if (c == 9) { x0 = 0.15; x1 = sw - 0.15; y0 = 0.05; y1 = gfh - 0.45; signI = si; }
          else if (c == 3) { x0 = (sw - 1.35) * 0.5; x1 = x0 + 1.35; y1 = min(2.7, gfh - 0.3); }
          else if (c == 4) { x0 = 0.15; x1 = sw - 0.15; y1 = min(2.5, gfh - 0.45); }
          else if (c == 5) { x0 = (sw - 1.0) * 0.5; x1 = x0 + 1.0; y1 = min(2.25, gfh - 0.45); }
          else if (c == 6) { x0 = (sw - 1.1) * 0.5; x1 = x0 + 1.1; y0 = 1.0; y1 = min(2.3, gfh - 0.4); }
          else if (c == 7) { x0 = 0.2; x1 = sw - 0.2; y1 = min(4.6, gfh - 0.35); }
          else if (c == 8) { x0 = 0.25; x1 = sw - 0.25; y1 = gfh - 0.3; }
          else if (c == 10) { float aw = min(sw - 0.7, 2.5); x0 = (sw - aw) * 0.5; x1 = x0 + aw; y1 = gfh - 0.45; }   // Q arched portal (≤ 2.5 m, brick piers between)
          else if (c == 11) { x0 = (sw - 1.4) * 0.5; x1 = x0 + 1.4; y1 = min(3.3, gfh - 0.4); }   // N arched door
          else if (c == 12) { x0 = sw * 0.22; x1 = sw * 0.78; y0 = 0.45; y1 = gfh - 0.35; }         // K belfry opening
          else if (c == 13) { float d = min(min(sw, gfh) * 0.85, max(0.6, winW * 4.0)); x0 = (sw - d) * 0.5; x1 = x0 + d; y0 = (gfh - d) * 0.5; y1 = y0 + d; }   // O oculus
          break; }
        if (c == 1 || c == 2 || c == 9) si++;
        s0 += w;
      }
    } else {
      // upper floors (and the ground floor of side / back walls): one opening per bay
      bool useTop = topFloor && ntop > 0;
      int k = int(mod(ci, float(useTop ? ntop : nb)));
      code = useTop ? nib(T12, k) : (k < 8 ? nib(T7, k) : nib(T8, k - 8));
      if (code == 15) code = 1;
      if (floorIdx < 0.5) code = (code == 0 || code == 8 || code == 9 || code >= 10) ? code : 1;   // back walls: windows on the ground floor
      if (!street && (code == 2 || code == 3 || code == 6)) code = 4;
      rnd = hash12(vec2(ci, floorIdx) + seed * 311.0 + floor(len * 7.0));
      float wW = clamp(winW * Sa, 0.6, 2.4), dW = clamp(winW * Sa, 0.8, 1.7);
      if (code == 1) { x0 = (Sa - wW) * 0.5; x1 = x0 + wW; y0 = 0.95; y1 = min(y0 + 1.35, curH - 0.35); }
      else if (code >= 2 && code <= 4) { x0 = (Sa - dW) * 0.5; x1 = x0 + dW; y0 = 0.12; y1 = min(2.25, curH - 0.3); }
      else if (code == 5) { x0 = Sa * 0.09; x1 = Sa * 0.91; y0 = 0.0; y1 = curH - 0.3; }
      else if (code == 6) { x0 = Sa * 0.08; x1 = Sa * 0.92; y0 = 0.0; y1 = curH - 0.25; }
      else if (code == 7) { x0 = (Sa - 0.55) * 0.5; x1 = x0 + 0.55; y0 = 1.4; y1 = min(2.15, curH - 0.4); }
      else if (code == 8) { x0 = 0.0; x1 = Sa; y0 = 1.0; y1 = min(1.95, curH - 0.4); }
      else if (code == 9) { x0 = 0.15; x1 = Sa - 0.15; y0 = 0.08; y1 = curH - 0.25; }
      else if (code == 10) { float aw = clamp(winW * Sa * 0.55, 0.45, 1.3); x0 = (Sa - aw) * 0.5; x1 = x0 + aw; y0 = min(0.9, curH * 0.2); y1 = min(curH - 0.2, max(y0 + 1.2, curH - 0.7)); }   // A arched window
      else if (code == 11) { float d = min(min(Sa, curH) * 0.85, max(0.6, winW * 4.0)); x0 = (Sa - d) * 0.5; x1 = x0 + d; y0 = (curH - d) * 0.5; y1 = y0 + d; }   // O oculus (win_w 0.4 → 1.6 m)
      else if (code == 14) { float d = min(min(Sa, curH) * 0.8, max(0.8, winW * 4.0)); x0 = (Sa - d) * 0.5; x1 = x0 + d; y0 = (curH - d) * 0.5; y1 = y0 + d; }    // Z clock face
      else if (code == 12) { x0 = Sa * 0.2; x1 = Sa * 0.8; y0 = 0.5; y1 = curH - 0.35; }                                                       // K belfry opening
      else if (code == 13) { x0 = 0.2; x1 = Sa - 0.2; y0 = 0.15; y1 = curH - 0.3; }                                                            // J louvred laundry screen
    }
    float ww = x1 - x0, wh = y1 - y0;
    vec2 wc = vec2(cellX - x0, fv - y0);
    bool hasOpen = ww > 0.05 && wh > 0.05;
    float inWin = hasOpen ? step(0.0, wc.x) * step(wc.x, ww) * step(0.0, wc.y) * step(wc.y, wh) : 0.0;
    float frW = 0.07;
    float inFrame = hasOpen ? step(-frW, wc.x) * step(wc.x, ww + frW) * step(-frW, wc.y) * step(wc.y, wh + frW) * (1.0 - inWin) : 0.0;
    // round-headed openings (church windows, belfry, arched portals and doors) and the round oculus; the frame
    // becomes a ring of brick / stone voussoirs around the arch
    bool archT = code == 10 || code == 12 || code == 26 || code == 27 || code == 28;
    bool roundO = code == 11 || code == 14 || code == 29;
    float vous = 0.0;
    if (archT && hasOpen) {
      float rA = ww * 0.5, yc = wh - rA, rw = code >= 26 ? 0.38 : 0.16;
      vec2 dA = vec2(wc.x - rA, wc.y - yc);
      float inA = wc.y <= yc ? inWin : step(length(dA), rA) * step(0.0, wc.y);
      float inR = wc.y <= yc ? step(-rw * 0.5, wc.x) * step(wc.x, ww + rw * 0.5) * step(-0.02, wc.y) : step(length(dA), rA + rw);
      inFrame = inR * (1.0 - inA); inWin = inA;
      vous = wc.y > yc ? fract(atan(dA.y, dA.x) / 3.14159 * (rA * 6.0)) : fract(wc.y / 0.3);
    }
    if (roundO && hasOpen) {
      float rO = min(ww, wh) * 0.5; vec2 dO = wc - vec2(ww, wh) * 0.5; float dl = length(dO);
      inWin = step(dl, rO); inFrame = step(dl, rO + clamp(rO * 0.35, 0.1, 0.32)) * (1.0 - inWin);
      vous = fract(atan(dO.y, dO.x) / 3.14159 * 9.0);
    }
    // ---- reveal: the glass / door sits behind the wall face (parallax), the jambs, head and sill show around
    // it at an angle and the head / jamb throw the sun's shadow onto it ----
    float dR = (code == 1 || code == 7 || code == 8 || code == 13 || (code >= 2 && code <= 4)) ? 0.16
             : (code == 6 || code == 9) ? 0.06 : (code >= 17 && code <= 25) ? 0.14 : 0.0;
    bool revealHit = false; vec3 revealCol = vec3(0.0); float glassSh = 1.0;
    if (dR > 0.0 && hasOpen && !archT && !roundO && inWin > 0.5) {
      // facade frame: x along u (sign from the screen derivatives), y up, z out of the wall
      vec3 Vt = vec3(suF * dot(V, Tw), V.y, dot(V, Nw));
      vec3 Lt = vec3(suF * dot(uSunDir, Tw), uSunDir.y, dot(uSunDir, Nw));
      vec2 g = wc + Vt.xy * (dR / max(-Vt.z, 0.06));
      float lf = 0.3 + max(Lt.z, 0.0);
      if (g.x < 0.0 || g.x > ww || g.y < 0.0 || g.y > wh) {
        // which reveal face the ray meets first (the one it crosses at the smallest depth)
        vec2 tq = vec2(g.x < 0.0 ? wc.x / max(-Vt.x, 1e-4) : g.x > ww ? (ww - wc.x) / max(Vt.x, 1e-4) : 1e9,
                       g.y < 0.0 ? wc.y / max(-Vt.y, 1e-4) : g.y > wh ? (wh - wc.y) / max(Vt.y, 1e-4) : 1e9);
        vec3 nj = tq.x < tq.y ? vec3(g.x < 0.0 ? 1.0 : -1.0, 0.0, 0.0) : vec3(0.0, g.y < 0.0 ? 1.0 : -1.0, 0.0);
        float f = clamp((0.3 + max(dot(nj, Lt), 0.0) * 0.9) / lf, 0.3, 2.2);
        // the head soffit also loses most of the sky; the sill is a light stone / tile slab
        if (nj.y < -0.5) f *= 0.7;
        revealCol = (nj.y > 0.5 ? mix(wall, srgb(vec3(.80,.78,.74)), 0.6) : wall) * f;
        revealHit = true;
      } else {
        // sun shadow of the reveal on the glass (only on a facade that faces the sun)
        if (Lt.z > 0.03) {
          vec2 s = g + Lt.xy * (dR / Lt.z);
          float px = max(pix, 0.004);
          float inL = smoothstep(-px, px, s.x) * smoothstep(-px, px, ww - s.x) * smoothstep(-px, px, s.y) * smoothstep(-px, px, wh - s.y);
          glassSh = mix(0.3 / lf, 1.0, inL);
        }
        wc = g;
      }
    }
    // painted / stone surround in the second finish
    if (w2at == 4 && hasOpen && code < 16) {
      float sw = 0.16;
      float inS = step(-sw, wc.x) * step(wc.x, ww + sw) * step(-sw - 0.04, wc.y) * step(wc.y, wh + sw) * (1.0 - inWin);
      if (inS > 0.5) col = finish(fmat2, wall2C, vec2(u, v), seed, detailAA, rough, metal);
    }
    float ledge = (code == 1 || code == 7 || code == 22) ? step(-0.12, wc.x) * step(wc.x, ww + 0.12) * step(-0.06, wc.y) * step(wc.y, 0.0) : 0.0;
    if (inWin > 0.5) {
      if (code == 14) {
        // clock face: off-white dial, hour ticks, hands at ten past ten
        vec2 dO = (wc - vec2(ww, wh) * 0.5) / (min(ww, wh) * 0.5); float rr = length(dO), an = atan(dO.x, dO.y);
        col = srgb(vec3(.86,.85,.80));
        float tick = step(0.74, rr) * step(rr, 0.9) * (1.0 - step(0.07, abs(fract(an / 6.2832 * 12.0 + 0.5) - 0.5)));
        vec2 dh = vec2(sin(5.32), cos(5.32)), dm = vec2(sin(1.047), cos(1.047));
        float hands = max(1.0 - step(0.06, length(dO - dh * clamp(dot(dO, dh), 0.0, 0.5))), 1.0 - step(0.04, length(dO - dm * clamp(dot(dO, dm), 0.0, 0.78))));
        col = mix(col, srgb(vec3(.05,.05,.05)), max(tick, hands) * mix(0.5, 1.0, detailAA));
        rough = 0.4;
      } else if (code == 10 || code == 11 || code == 29) {
        // leaded church glass: dark, a little sky in it, lead cames (a grid; radial and ring for the oculus)
        col = srgb(vec3(.07,.07,.075)) + srgb(vec3(.28,.30,.33)) * 0.22 * smoothstep(0.0, wh, wc.y);
        float lead;
        if (code != 10) { vec2 dO = wc - vec2(ww, wh) * 0.5; float dl = length(dO);
          lead = max(1.0 - step(0.025, abs(fract(atan(dO.y, dO.x) / 6.2832 * 12.0) - 0.5) * dl * 0.52), 1.0 - step(0.03, abs(dl - ww * 0.22))); }
        else lead = max(1.0 - step(0.02, abs(fract(wc.x / (ww / 3.0)) - 0.5) * ww / 3.0), 1.0 - step(0.02, abs(fract(wc.y / 0.42) - 0.5) * 0.42));
        col = mix(col, srgb(vec3(.05,.05,.05)), lead * detailAA * 0.8);
        rough = 0.45; metal = 0.0;
      } else if (code == 12 || code == 28) {
        // open belfry: deep shade, a bell hinted in the dark
        col = srgb(vec3(.05,.045,.04)) * (0.8 + 0.4 * smoothstep(wh, 0.0, wc.y));
        float bell = step(length((wc - vec2(ww * 0.5, wh * 0.55)) / vec2(ww * 0.22, wh * 0.18)), 1.0);
        col = mix(col, srgb(vec3(.18,.14,.08)), bell * 0.6);
      } else if (code == 26) {
        // arched portico: the porch behind in soft shade, an iron gate across its lower part
        // (the porch inside is rendered in a light beige, in shade)
        col = srgb(vec3(.62,.55,.45)) * 0.5 * (0.7 + 0.3 * smoothstep(0.0, wh, wc.y));
        float gateH = min(2.3, wh * 0.5);
        if (wc.y < gateH) {
          float g = 1.0 - step(0.016, abs(fract(wc.x / 0.13) - 0.5) * 0.13);
          g = max(g, bandF(wc.y, gateH - 0.08, gateH) + bandF(wc.y, 0.12, 0.18) + bandF(wc.y, gateH * 0.55, gateH * 0.55 + 0.05));
          g = max(g, (1.0 - step(0.04, abs(fract(wc.x / (ww / 2.0)) - 0.5) * ww / 2.0)));
          col = mix(col, srgb(vec3(.05,.05,.06)), clamp(g, 0.0, 1.0) * mix(0.6, 1.0, detailAA));
          if (g > 0.5) { rough = 0.5; metal = 0.4; }
        }
      } else if (code == 13) {
        // louvred laundry screen (tendedero): slanted slats in a light frame colour, dark gaps, clothes hinted behind
        float sl = fract(wc.y / 0.07);
        col = mix(srgb(vec3(.06,.06,.06)), mix(wall, frameC, 0.5) * (0.75 + 0.35 * smoothstep(0.0, 0.7, sl)), step(0.22, sl) * detailAA + (1.0 - detailAA) * 0.78);
        col = mix(col, frameC, 1.0 - step(0.05, min(min(wc.x, ww - wc.x), min(wc.y, wh - wc.y))));
        rough = 0.6;
      } else if (code == 27) {
        // arched wooden door: vertical boards, two leaves
        col = srgb(vec3(.30,.18,.10)) * (0.85 + 0.15 * step(0.5, fract(wc.x / 0.16)) * detailAA) * (1.0 - 0.5 * (1.0 - step(0.03, abs(wc.x - ww * 0.5))));
        rough = 0.6;
      } else if (code == 20 || code == 23) {
        // garage / industrial door: ribbed metal, painted or grey
        float rib = 0.5 + 0.5 * sin(wc.y * 6.2832 / (code == 23 ? 0.2 : 0.1));
        float pc = hash11(rnd * 51.0);
        vec3 gc = pc < 0.55 ? vec3(.60,.62,.63) : pc < 0.7 ? vec3(.30,.42,.36) : pc < 0.85 ? vec3(.42,.32,.24) : vec3(.84,.84,.82);
        col = (T17.a > 0 ? srgb8(T17.rgb) : srgb(gc)) * (0.78 + 0.22 * rib * detailAA + 0.11 * (1.0 - detailAA)) * (0.88 + 0.2 * vnoise(wc * 2.0 + rnd * 9.0));
        col *= 1.0 - (1.0 - smoothstep(0.0, 0.5, wc.y)) * 0.25;
        rough = 0.45; metal = 0.55;
      } else if (code == 21) {
        // front door: varnished wood or dark metal with a barred glass top
        float pc = hash11(rnd * 23.0);
        bool wood = pc < 0.6;
        col = srgb(wood ? mix(vec3(.36,.22,.13), vec3(.52,.36,.22), hash11(rnd * 5.0)) : mix(vec3(.12,.13,.14), vec3(.33,.42,.35), step(0.85, pc)));
        if (T17.a > 0) col = srgb8(T17.rgb);
        if (wood) col *= 0.88 + 0.12 * step(0.5, fract(wc.x / 0.14)) * detailAA;
        if (wc.y > wh * 0.62 && wc.x > 0.12 && wc.x < ww - 0.12 && wc.y < wh - 0.1) {
          col = mix(srgb(vec3(.10,.12,.13)), srgb(vec3(.08)), (1.0 - step(0.025, abs(fract(wc.x / 0.11) - 0.5) * 0.11)) * detailAA); rough = 0.1;
        } else { rough = wood ? 0.6 : 0.4; metal = wood ? 0.0 : 0.4; }
        col = mix(col, srgb(vec3(.75,.68,.45)), step(abs(wc.x - ww * 0.85), 0.03) * step(abs(wc.y - 1.05), 0.03));
      } else if (code == 19) {
        // building entrance: glass in a dark metal frame, glass transom
        float bar = 1.0 - step(0.06, min(min(wc.x, ww - wc.x), min(wc.y, wh - wc.y)));
        bar = max(bar, 1.0 - step(0.035, abs(wc.x - ww * 0.5)));
        bar = max(bar, 1.0 - step(0.035, abs(wc.y - min(2.2, wh - 0.3))));
        float lit; vec3 room = interior(wc, vec2(ww, wh), V, Tw, Nw, rnd, lit);
        col = mix(room * 0.45, srgb(vec3(.16,.16,.17)), bar); rough = bar > 0.5 ? 0.4 : 0.06; metal = bar > 0.5 ? 0.5 : 0.0;
        emis = nightWin(room, rnd + 0.31, wc, vec2(ww, wh)) * uNight * (1.0 - bar) * 1.3;      // the hall light
      } else if (code == 17 || code == 25 || (code == 18 && rnd > 2.0)) {
        // shop front: lit glass, mullions, a low panel
        float lit;
        col = interior(wc, vec2(ww, wh), V, Tw, Nw, rnd, lit) * 1.15;
        // lit by day; at night most shops are shut (dark), the rest lit by cold LED panels
        emis = col * 0.4 * mix(1.0, step(0.55, hash11(rnd * 17.7)) * 0.16, uNight); rough = 0.06; metal = 0.0;
        float mul = 1.0 - step(0.04, abs(fract(wc.x / (ww / max(1.0, floor(ww / 1.6)))) - 0.5) * 2.0 * (ww / max(1.0, floor(ww / 1.6))));
        mul = max(mul, 1.0 - step(0.05, min(wc.y, wh - wc.y)));
        col = mix(col, srgb(vec3(.18,.18,.19)), mul);
        if (mul > 0.5) { rough = 0.4; metal = 0.5; emis = vec3(0.0); }
      } else if (code == 18) {
        // shop closed by a metal roller shutter (persiana metálica), sometimes with graffiti
        float rib = 0.5 + 0.5 * sin(wc.y * 6.2832 / 0.09);
        col = (T18.a > 0 ? srgb8(T18.rgb) : srgb(vec3(.60,.62,.63))) * (0.75 + 0.25 * rib * detailAA + 0.12 * (1.0 - detailAA)) * (0.85 + 0.3 * vnoise(wc * 2.0 + rnd * 10.0));
        float g = smoothstep(0.66, 0.72, fbm(wc * 1.6 + rnd * 40.0)) * step(0.55, hash11(rnd * 3.3));
        col = mix(col, srgb(mix(vec3(.2,.2,.25), vec3(.55,.25,.3), hash11(rnd * 7.0))), g * 0.55);
        rough = 0.5; metal = 0.6;
      } else if (code == 24) {
        col = srgb(vec3(.07,.07,.07)) * (0.6 + 0.4 * smoothstep(0.0, wh, wc.y));   // arcade: deep shade
      } else if (code == 22 || code == 1 || code == 7 || (code >= 2 && code <= 4) || code == 8) {
        // window / balcony door: roller shutter in the sheet colour, lowered by a random amount, else glass
        float shut = shutT == 0 ? 0.0 : (rnd < 0.22 ? 1.0 : rnd < 0.5 ? 0.0 : fract(rnd * 7.3));
        if (code == 8) shut = 0.0;
        if (shutT == 2) {
          // folding louvred shutters (librillo): two leaves either closed or folded at the sides
          bool open = rnd > 0.45;
          float leaf = open ? step(wc.x, ww * 0.18) + step(ww * 0.82, wc.x) : 1.0;
          if (leaf > 0.5) {
            float slat = 0.5 + 0.5 * sin(wc.y * 6.2832 / 0.06);
            col = shutC * (0.78 + 0.22 * slat * detailAA + 0.1 * (1.0 - detailAA));
            col *= 1.0 - (1.0 - step(0.02, abs(wc.x - ww * 0.5))) * 0.4 * (open ? 0.0 : 1.0);
            rough = 0.7;
          } else {
            float lit; vec3 room = interior(wc, vec2(ww, wh), V, Tw, Nw, rnd, lit);
            col = room * 0.55; emis = nightWin(room, rnd, wc, vec2(ww, wh)) * uNight; rough = 0.05;
          }
        } else if (wc.y > wh * (1.0 - shut)) {
          float slat = 0.5 + 0.5 * sin(fv * 6.2832 / 0.05);
          col = shutC * (0.8 + 0.2 * slat * detailAA + 0.1 * (1.0 - detailAA));
          rough = 0.7;
        } else {
          float lit; vec3 room = interior(wc, vec2(ww, wh), V, Tw, Nw, rnd, lit);
          col = room * 0.55; emis = nightWin(room, rnd, wc, vec2(ww, wh)) * uNight; rough = 0.05; metal = 0.0;
          float bar = 1.0 - step(0.035, abs(wc.x - ww * 0.5));
          if (code == 8) bar = 1.0 - step(0.03, abs(fract(wc.x / 1.2) - 0.5) * 1.2 - 0.57);
          bar = max(bar, 1.0 - step(0.05, min(wc.x, ww - wc.x)));
          bar = max(bar, 1.0 - step(0.05, min(wc.y, wh - wc.y)));
          col = mix(col, frameC, bar);
          if (bar > 0.5) { rough = 0.4; metal = 0.3; }
        }
        // iron grille on ground floor windows
        if (code == 22 || (floorIdx < 0.5 && code == 1)) {
          float pat = hash11(seed * 19.0 + rnd);
          float g;
          if (pat < 0.5) g = 1.0 - step(0.018, abs(fract(wc.x / 0.12) - 0.5) * 0.12);
          else { vec2 dq = vec2(wc.x + wc.y, wc.x - wc.y) / 0.21; g = 1.0 - step(0.022, min(abs(fract(dq.x) - 0.5), abs(fract(dq.y) - 0.5)) * 0.21); }
          g = max(g, 1.0 - step(0.03, min(min(wc.x, ww - wc.x), min(wc.y, wh - wc.y))));
          col = mix(col, srgb(vec3(.09,.09,.1)), g * mix(0.55, 1.0, detailAA));
          if (g > 0.5) { rough = 0.6; metal = 0.3; }
        }
        // awning (toldo) over a balcony door or a window, painted beyond the range of the 3D ones
        // (buildings.worker.js awningsOfFloor: same hash, so the same windows carry one)
        int awF = T19.a; int awPl = (awF & 128) != 0 ? (awF >> 2) & 3 : 0;
        bool awHere = (code >= 2 && code <= 4) ? (awPl == 0 || awPl == 2) : (code == 1 && floorIdx > 0.5 && (awPl == 1 || awPl == 2));
        if (hasAwn && !balc3d && awHere && hash11(rnd * 37.0 + seed) < 0.7) {
          float ah = wh * (0.35 + 0.4 * hash11(rnd * 3.7));
          if (wc.y > wh - ah) {
            int pat = (awF & 128) != 0 ? awF & 3 : 1;
            vec3 c2 = (awF & 128) != 0 ? srgb8(T19.rgb) : srgb(vec3(.90,.88,.82));
            float sw = 0.085 + 0.04 * hash11(seed * 41.0);
            float stp = pat == 1 ? step(0.5, fract(wc.x / (2.0 * sw))) : pat == 2 ? step(0.1, min(wc.x, ww - wc.x)) * (1.0 - step(0.32, min(wc.x, ww - wc.x))) : 0.0;
            col = mix(awnC, c2, stp * detailAA + (pat == 1 ? 0.5 : 0.15) * (1.0 - detailAA));
            col *= 0.75 + 0.25 * smoothstep(wh - ah, wh, wc.y);
            rough = 0.85; metal = 0.0; emis = vec3(0.0);
          }
        }
      } else if (code == 5) {
        // recessed loggia: shaded back wall with a door and window
        float lit; vec3 room = interior(wc, vec2(ww, wh), V, Tw, Nw, rnd, lit);
        col = mix(wall * 0.35, room * 0.4, step(ww * 0.3, wc.x) * step(wc.x, ww * 0.7) * step(wc.y, min(2.2, wh)));
      } else if (code == 6 || code == 9) {
        // glazed tribune / full-height glazing: frames every ~1.2 m
        float lit; vec3 room = interior(wc, vec2(ww, wh), V, Tw, Nw, rnd, lit);
        col = room * 0.5; emis = nightWin(room, rnd, wc, vec2(ww, wh)) * uNight; rough = 0.05; metal = 0.1;
        float nq = max(1.0, floor(ww / 1.1));
        float bar = 1.0 - step(0.035, abs(fract(wc.x / (ww / nq)) - 0.5) * (ww / nq) * 2.0 - (ww / nq) + 0.07);
        bar = max(bar, 1.0 - step(0.05, min(min(wc.x, ww - wc.x), min(wc.y, wh - wc.y))));
        bar = max(bar, 1.0 - step(0.03, abs(wc.y - 1.0)));
        col = mix(col, frameC, bar);
        if (bar > 0.5) { rough = 0.4; metal = 0.4; }
      }
    } else if (inFrame > 0.5 && (archT || roundO)) {
      // voussoirs: the wall material a shade darker, with joints
      // (an oculus is ringed in the frame colour: brick round a rendered panel)
      col = (code == 14 ? wall * 1.12 : roundO ? frameC : wall) * (0.84 + 0.08 * step(0.5, fract(vous * 3.0))) * (1.0 - 0.25 * (1.0 - step(0.06, abs(fract(vous) - 0.5) * 2.0)) * detailAA);
    } else if (inFrame > 0.5 && code < 16) {
      col = col * 0.62;
    } else if (ledge > 0.5) {
      col = srgb(vec3(.82,.80,.76));
    }
    // rain runoff: dirt washed off each window sill streaks the wall below it, most at the sill ends, fading
    // over ~0.8 m and broken into vertical runs; older blocks carry more (Street View, Gavà's 1960s-80s blocks)
    if ((code == 1 || code == 7 || code == 22) && hasOpen && inWin < 0.5 && inFrame < 0.5 && ledge < 0.5 && !party && !revealHit) {
      float dn = -wc.y - 0.06;
      if (dn > 0.0 && dn < 1.8) {
        // (squared by hand: pow() of a negative number is undefined in GLSL, and some GPUs give NaN)
        float e0 = (wc.x + 0.06) / 0.1, e1 = (wc.x - ww - 0.06) / 0.1;
        float ends = max(exp(-e0 * e0), exp(-e1 * e1));
        float sheet = smoothstep(-0.12, 0.0, wc.x) * smoothstep(-0.12, 0.0, ww - wc.x);
        float runs = mix(0.5, vnoise(vec2(u * 11.0, v * 0.6) + seed * 13.0 + floorIdx * 3.1), detailAA);   // no shimmer far away
        float age = 0.45 + 0.55 * hash11(seed * 53.0 + 0.7);
        float s = (0.25 * sheet + 0.9 * ends) * (0.3 + runs) * exp(-dn / 0.8);
        col *= 1.0 - 0.55 * age * min(s, 1.0);
      }
    }
    if (revealHit) { col = revealCol; rough = 0.9; metal = 0.0; emis = vec3(0.0); }
    else if (inWin > 0.5) { col *= glassSh; emis *= mix(1.0, glassSh, 0.5); }
    // shop sign band above the shop front
    if (signI >= 0 && street && fv > y1 + 0.1 && fv < gfh - 0.15 && cellX > x0 && cellX < x1) {
      ivec3 scI = signI == 0 ? T10.rgb : signI == 1 ? T11.rgb : T14.rgb;
      bool none = scI == ivec3(0);
      if (!none) {
        vec3 sc = srgb8(scI);
        float mid = 0.5 * (y1 + gfh);
        float lum = dot(vec3(scI) / 255.0, vec3(0.3, 0.59, 0.11));
        vec3 tc = lum > 0.6 ? srgb(vec3(.12,.14,.2)) : srgb(vec3(.96,.95,.92));
        float letters = step(abs(fv - mid), 0.11) * step(0.35, hash12(floor(vec2(cellX / 0.14, float(signI) * 7.0 + seed * 50.0)))) * step(0.5, cellX - x0) * step(0.5, x1 - cellX);
        col = mix(sc, tc, letters * detailAA * 0.9);
        emis += col * uNight * 0.07 * step(0.3, hash11(seed * 61.0 + float(signI))); rough = 0.35; metal = 0.0;   // backlit signs
      }
    }
    // flush railing of a French window / loggia, and the painted balcony beyond the 3D range
    if ((code == 4 || code == 5) && inWin > 0.5 && wc.y < 1.0 && wc.y > 0.0) {
      float bars = 1.0 - step(0.25, fract(wc.x / 0.12));
      float topR = step(0.94, wc.y);
      col = mix(col, srgb8(T5.rgb), max(bars, topR) * mix(0.5, 0.92, detailAA));
    }
    if ((code == 2 || code == 3) && !balc3d) {
      float bx0 = code == 3 ? -0.2 : x0 - 0.35, bx1 = code == 3 ? Sa + 0.2 : x1 + 0.35;
      float inB = step(bx0, cellX) * step(cellX, bx1);
      if (inB > 0.5 && fv < 1.15) {
        int rl = (T4.a >> 2) & 7;
        vec3 rc = srgb8(T5.rgb);
        if (fv < 0.16) col = slabC;
        else if (rl == 3 || rl == 4) col = w2at == 7 ? wall2C : wall * 0.96;
        else if (rl == 2) col = mix(col, srgb(vec3(.58,.66,.68)), 0.45);
        else if (rl == 5) col = rc;
        else col = mix(col, rc, max(step(0.6, fract(cellX / 0.12)), step(1.1, fv)) * 0.9);
      }
    }
  }
  // utility cables stapled along older facades, just above the ground floor
  if (street && (bkind == 1 || bkind == 0) && floors <= 5.0 && detailAA > 0.05) {
    float cy = gfh + 0.18 + 0.05 * sin(u * 0.7 + seed * 20.0);
    float cab = 1.0 - smoothstep(0.008, 0.016, abs(v - cy));
    cab = max(cab, (1.0 - smoothstep(0.006, 0.013, abs(v - cy - 0.07))) * step(0.5, fract(seed * 3.0)));
    col = mix(col, srgb(vec3(.06,.06,.06)), cab * detailAA * 0.9);
  }
  if (plainK) col = wall * 0.9;
  if (party) col = finish(fmat == 1 ? 1 : 0, fmat == 1 ? wallC : mix(wallC, srgb(vec3(.80,.78,.74)), 0.5), vec2(u, v), seed, detailAA, rough, metal) * 0.92;
  diffuseColor.rgb = col;
  float facadeRough = rough; float facadeMetal = metal; vec3 facadeEmis = emis;
`;

export function makeFacadeMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.0 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, facadeUniforms);
    sh.vertexShader = FACADE_PARS_V + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n' + FACADE_PACK_V + FACADE_MAIN_V);
    sh.fragmentShader = FACADE_PARS_F + sh.fragmentShader
      .replace('#include <map_fragment>', FACADE_MAP_F)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = facadeRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = facadeMetal;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += facadeEmis;')
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + STREET_REFL)
      .replace('#include <dithering_fragment>', '#include <dithering_fragment>\n if (uDebug > 0.5) gl_FragColor = vec4(uDebug > 1.5 ? vec3(facadeRough, facadeMetal, 0.0) : sqrt(diffuseColor.rgb), 1.0);');
    // rain darkens the render and the brick, not the glass; lamps light the walls up to about their own height
    wxShader(sh, { hAbove: 'vFUv.y', porosity: 'facadeRough > 0.3 ? 0.3 : 0.0', occlude: false, lampOffset: '0.8' });
  };
  m.userData.wx = true;
  m.customProgramCacheKey = () => 'facade16';
  return m;
}

// 3D balconies (street facades, near the camera): same attributes as the facade.
// kind 12 slab / coping, 11 masonry parapet, 10 glass, 9 iron railing (alpha-tested bars).
const BALC_MAP_F = /* glsl */`
  float kind = floor(vFEx.z / 16.0 + 0.001);
  float seed = fract(vFEx.w);
  float u = vFUv.x, v = vFUv.y;
  int fid = fdId();
  ivec4 T0 = fdT(fid, 0), T1 = fdT(fid, 1), T5 = fdT(fid, 5);
  vec3 wallC = srgb8(T0.rgb); int fmat = T0.a & 7; int w2at = (T0.a >> 3) & 15;
  vec3 railC = srgb8(T5.rgb);
  vec3 Nw = normalize(vFNrmW);
  vec2 fw = fwidth(vFUv); float pix = max(fw.x, fw.y);
  float detailAA = 1.0 - smoothstep(0.02, 0.06, pix);
  float rough = 0.85; float metal = 0.0;
  vec3 col;
  if (kind > 14.5) {
    // awning canvas (toldo): solid, stripes or edge bands from the sheet; u across (m), v down from the roller
    // (100+ = valance below the front bar); vFEx.x = 20·length + random, vFEx.y = 100·width + valance height
    ivec4 T6 = fdT(fid, 6), T19 = fdT(fid, 19);
    vec3 c1 = srgb8(T6.rgb), c2 = srgb8(T19.rgb);
    int fl = T19.a; int pat = (fl & 128) != 0 ? fl & 3 : (hash11(seed * 5.0) < 0.5 ? 1 : 0);
    if ((fl & 128) == 0) c2 = dot(c1, vec3(0.33)) > 0.45 ? c1 * 0.62 : srgb(vec3(.93,.92,.88));
    float ar = fract(vFEx.x), Lf = max(floor(vFEx.x) / 20.0, 0.3);
    float wdt = floor(vFEx.y) / 100.0, hv = fract(vFEx.y);
    bool val = v > 99.0; float vv = val ? v - 100.0 : v;
    float sw = 0.085 + 0.04 * hash11(seed * 41.0);              // stripe width, per building
    float fx = max(fwidth(u), 1e-4);
    float m = 0.0;
    if (pat == 1) {
      if (hash11(seed * 13.0) < 0.65) {
        // even block stripes, box-filtered square wave
        float x = u / (2.0 * sw), dx = fx / (2.0 * sw);
        float F0 = floor(x - dx * 0.5) * 0.5 + max(fract(x - dx * 0.5) - 0.5, 0.0), F1 = floor(x + dx * 0.5) * 0.5 + max(fract(x + dx * 0.5) - 0.5, 0.0);
        m = clamp((F1 - F0) / max(dx, 1e-4), 0.0, 1.0);
      } else {
        // wide stripe + two pinstripes
        float f = fract(u / (3.0 * sw));
        m = step(0.5, f) * (1.0 - step(0.78, f)) + step(0.84, f) * (1.0 - step(0.9, f));
        m = mix(m, 0.36, smoothstep(0.01, 0.03, fx));
      }
    } else if (pat == 2) {
      // a band of the second colour near each end, with a thin one inside it
      float e = min(u, wdt - u);
      m = step(0.1, e) * (1.0 - step(0.32, e)) + step(0.38, e) * (1.0 - step(0.42, e));
    }
    col = mix(c1, c2, m);
    // weathering: sun-bleached on top, water streaks and grime towards the bar, a darker hem at the bar
    vec3 Vd = normalize(vFWorld - cameraPosition);
    bool under = dot(Vd, Nw) > 0.0;
    float lumC = dot(col, vec3(0.3, 0.59, 0.11));
    if (!under) col = mix(col, vec3(lumC) * 1.08 + 0.02, 0.16 + 0.12 * ar);
    float streak = vnoise(vec2(u * 7.0 + ar * 30.0, vv * 0.8)) * vnoise(vec2(u * 2.3, 3.0 + ar * 9.0));
    col *= 1.0 - 0.16 * streak * smoothstep(0.2, 1.0, val ? 1.0 : vv / Lf) - 0.05 * vnoise(vec2(u, vv) * 3.0 + ar * 17.0);
    col *= 1.0 + 0.035 * sin(u * 900.0) * sin(vv * 900.0) * (1.0 - smoothstep(0.0012, 0.003, fx));     // weave, up close
    if (val) {
      // valance: hem along the top, straight or scalloped lower edge with a light binding
      bool scal = (fl & 32) != 0;
      float edge = hv;
      if (scal) { float q = fract(u / 0.24) * 2.0 - 1.0; edge = hv - 0.055 + 0.055 * sqrt(max(1.0 - q * q, 0.0)); }
      if (vv > edge) discard;
      col *= 1.0 - 0.12 * (1.0 - step(0.012, vv));
      if (scal || hash11(ar * 7.0) < 0.35) col = mix(col, c2 == c1 ? srgb(vec3(.93,.92,.88)) : mix(c2, vec3(0.9), 0.2), (1.0 - step(0.018, edge - vv)) * 0.9);
    }
    gAwnTrans = 0.25 + 0.4 * lumC;
    rough = 0.92;
  } else if (kind > 5.5 && kind < 6.5) {
    // awning hardware: roller box, front bar, arms (lacquered aluminium: white, grey, bronze or matched)
    float h = hash11(fract(vFEx.x) * 61.0 + seed);
    ivec4 T6 = fdT(fid, 6);
    col = h < 0.55 ? srgb(vec3(.90,.90,.87)) : h < 0.8 ? srgb(vec3(.70,.72,.73)) : h < 0.9 ? srgb(vec3(.25,.22,.19)) : srgb8(T6.rgb) * 0.85;
    col *= 0.94 + 0.06 * vnoise(vec2(u, v) * 5.0);
    if (Nw.y < -0.5) col *= 0.8;
    rough = 0.45; metal = h >= 0.55 && h < 0.8 ? 0.6 : 0.15;
  } else if (kind < 9.5 || kind > 13.5) {
    // wrought iron: vertical bars every 12 cm (kind 14: roof-terrace railing in the parapet colour), handrail, bottom rail; coverage-filtered + dithered at range
    float sp = 0.12, bw = 0.022 / 0.12;
    float x = u / sp; float fx = max(fwidth(x), 1e-4);
    float x0 = x - fx * 0.5 - 0.5 + bw * 0.5, x1 = x + fx * 0.5 - 0.5 + bw * 0.5;
    float F0 = floor(x0) * bw + clamp(fract(x0), 0.0, bw), F1 = floor(x1) * bw + clamp(fract(x1), 0.0, bw);
    float bars = clamp((F1 - F0) / fx, 0.0, 1.0);
    float fv = max(fwidth(v), 1e-4);
    float hand = smoothstep(0.935 - fv, 0.935 + fv, v);
    float low = 1.0 - smoothstep(0.06 - fv, 0.06 + fv, v);
    float mid = (1.0 - smoothstep(0.012, 0.012 + fv, abs(v - 0.16))) * step(0.5, fract(seed * 17.0));
    float cov = max(max(bars, hand), max(low, mid));
    float dith = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    if (cov < max(dith, 0.02)) discard;
    if (kind > 13.5) railC = srgb8(fdT(fid, 16).rgb);
    col = railC; rough = 0.55; metal = dot(railC, vec3(0.33)) < 0.1 ? 0.5 : 0.1;
  } else if (kind < 10.5) {
    // tempered glass in an aluminium frame
    float fr = step(0.94, v) + step(v, 0.05) + step(fract(u / 1.2), 0.03);
    col = mix(mix(wallC, srgb(vec3(.66,.74,.76)), 0.6), railC, min(fr, 1.0));
    rough = fr > 0.5 ? 0.4 : 0.05; metal = fr > 0.5 ? 0.6 : 0.35;
  } else if (kind < 11.5) {
    // masonry parapet in the facade finish (or the balcony finish of the sheet)
    float r2 = 0.85, m2 = 0.0;
    col = w2at == 7 ? finish(T1.a & 7, srgb8(T1.rgb), vec2(u, v), seed, detailAA, r2, m2)
                    : finish(fmat, wallC, vec2(u, v), seed, detailAA, r2, m2);
  } else if (kind < 12.5) {
    // concrete slab / coping, darker and dirtier underneath
    ivec4 T15 = fdT(fid, 15);
    col = (T15.a > 0 ? srgb8(T15.rgb) : w2at == 7 ? srgb8(T1.rgb) : srgb(vec3(.76,.74,.70))) * (0.9 + 0.1 * vnoise(vec2(u, v) * 3.0 + seed * 9.0));
    if (Nw.y < -0.5) col *= 0.72;
    else if (Nw.y < 0.5) col *= 0.92;
  } else {
    // solid sheet / frosted panel railing in the rail colour
    float fr = step(0.94, v) + step(v, 0.05);
    col = railC * (0.92 + 0.08 * vnoise(vec2(u, v) * 2.0)) * (1.0 - min(fr, 1.0) * 0.2);
    rough = 0.45; metal = 0.3;
  }
  diffuseColor.rgb = col;
  float facadeRough = rough; float facadeMetal = metal; vec3 facadeEmis = vec3(0.0);
`;

// sunlight through an awning's canvas: seen from below, a sunlit toldo glows in its own colour
const AWN_LIGHT = /* glsl */`
float gAwnTrans = 0.0;
void RE_Direct_Awn( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
  RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  if ( gAwnTrans > 0.0 ) reflectedLight.directDiffuse += gAwnTrans * saturate( -dot( geometryNormal, directLight.direction ) ) * directLight.color * BRDF_Lambert( material.diffuseColor );
}
#undef RE_Direct
#define RE_Direct RE_Direct_Awn
`;

export function makeBalconyMaterial(bars) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.0, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, facadeUniforms);
    sh.vertexShader = FACADE_PARS_V + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n' + FACADE_RAW_V + FACADE_MAIN_V);
    sh.fragmentShader = FACADE_PARS_F + sh.fragmentShader
      .replace('#include <lights_physical_pars_fragment>', '#include <lights_physical_pars_fragment>\n' + AWN_LIGHT)
      .replace('#include <map_fragment>', BALC_MAP_F)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = facadeRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = facadeMetal;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += facadeEmis;')
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + STREET_REFL);
    wxShader(sh, { hAbove: 'vFUv.y', porosity: 'facadeMetal > 0.2 || facadeRough < 0.3 ? 0.05 : 0.3', occlude: false, lampOffset: '0.8' });
  };
  m.userData.wx = true;
  m.customProgramCacheKey = () => 'balc6' + (bars ? 'b' : 's');
  return m;
}

const ROOF_PARS_V = /* glsl */`
attribute vec4 fex;
varying vec2 vRUv; flat varying vec4 vREx; varying vec3 vRWorld;
`;
const ROOF_MAIN_V = /* glsl */`
  vRWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
  vREx = vec4(fex.rgb / 255.0, mod(fex.a, 16.0));
  vRUv = fex.a > 15.5 ? vRWorld.xz : uv / 204.0 - 160.0;      // (flat roofs: the world's x, z)
`;
const ROOF_PARS_F = /* glsl */`
varying vec2 vRUv; flat varying vec4 vREx; varying vec3 vRWorld;
${NOISE_GLSL}
`;
const ROOF_MAP_F = /* glsl */`
  vec3 rc = pow(vREx.rgb, vec3(2.2));
  float kind = vREx.a;
  vec2 p = vRUv;
  float rough = 0.85, metal = 0.0;
  vec3 col = rc;
  float n = vnoise(vRWorld.xz * 0.8) * 0.5 + vnoise(vRWorld.xz * 3.1) * 0.5;
  if (kind < 0.5) {
    // walkable terrace: square tiles + photo colour, desaturated a bit
    vec2 t = fract(p / 0.33);
    float grout = 1.0 - step(0.05, t.x) * step(0.05, t.y);
    float l = dot(rc, vec3(0.299, 0.587, 0.114));
    col = mix(rc, vec3(l), 0.35) * (0.9 + 0.2 * hash12(floor(p / 0.33)));
    col *= 1.0 - grout * 0.25;
    col *= 0.9 + 0.2 * n;
  } else if (kind < 1.5) {
    // curved clay tiles (teja árabe) running down the slope
    float cx = fract(p.x / 0.2);
    float curve = sin(cx * 3.14159);
    float row = fract(p.y / 0.38);
    float overlap = smoothstep(0.0, 0.12, row);
    float tv = hash12(floor(vec2(p.x / 0.2, p.y / 0.38)));
    col = rc * (0.68 + 0.42 * curve) * (0.75 + 0.25 * overlap) * (0.85 + 0.3 * tv);
    rough = 0.75;
  } else if (kind < 2.5) {
    // industrial metal sheet / flat roof membrane
    float rib = 0.5 + 0.5 * sin(p.x * 6.2832 / 0.3);
    col = rc * (0.85 + 0.15 * rib) * (0.9 + 0.2 * n);
    rough = 0.5; metal = 0.25;
  } else {
    col = rc * (0.9 + 0.1 * n);
  }
  diffuseColor.rgb = col;
  float roofRough = rough; float roofMetal = metal;
`;

export function makeRoofMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = ROOF_PARS_V + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n' + ROOF_MAIN_V);
    sh.fragmentShader = ROOF_PARS_F + sh.fragmentShader
      .replace('#include <map_fragment>', ROOF_MAP_F)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roofRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = roofMetal;');
    wxShader(sh, { porosity: 'roofMetal > 0.1 ? 0.05 : 0.35', exposed: '1.0' });
  };
  m.userData.wx = true;
  m.customProgramCacheKey = () => 'roof2';
  return m;
}
