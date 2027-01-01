// Night and rain for the map. One state — night 0..1, rain 0..1, how wet the surfaces are, how much water stands in
// the puddles, lightning — read by every world material through weatherUniforms, plus what only exists in that
// weather: the street lamps' light on the ground and the walls, their glowing heads and their reflections on a wet
// road, the rain itself and its splashes, and lightning. By day and dry nothing here runs: every hook in the
// materials sits behind uWxOn (a uniform branch), the meshes are hidden and the sky keeps its calibrated look.
//
//   const weather = new Weather(renderer, scene, { atmo, terrain, props, autoExp });
//   weather.set({ night: 1, rain: 0.8, lightning: true });     // eases there; { instant: true } jumps
//   weather.update(dt, camera);                                // every frame, before rendering
//   weather.setCarLights([...])  weather.setGlints([...])      // a game's own lights (headlights, tail lights)
//   weather.patch(material, opts)                              // any other lit material (a game's cars)
//
// Street lamps: 21 500 of them (props: lamp_pole, lamp_rambla, lamp_wall). Their light is not three.js lights (a
// forward renderer pays every light on every pixel): it is drawn from above into a light map around the camera,
// each lamp an additive splat of the irradiance it casts on the ground (inverse square, cosine, a little longer
// along the road than across it). Materials read the map where they are — the ground directly, a wall a little in
// front of itself and up to about the lamps' height — and add it as one more light. The map is redrawn only when
// the camera has moved an eighth of its width. The heads are camera-facing glow sprites, and on a wet road each lamp
// also draws a streak on the ground where its mirror image would be seen: the long shimmering reflections of a
// rainy street at night, without rendering the scene twice.
// A game's car lights (up to WX_NL spots: headlights, the glow of tail lights) are evaluated per pixel in the same
// hook, as real lights with their beam pattern (sharp cut-off above the horizon, wider than tall).
import * as THREE from 'three';
import { Q } from '../core/quality.js';
import { ADITIVO } from '../render/mezcla.js';
import { weatherUniforms, WX_NL, wxShader } from './weatherShader.js';
import { facadeUniforms } from './buildingMaterials.js';
export { weatherUniforms, WX_NL, wxShader };

// ------------------------------------------------------------------------------------------- lamps from the props
const LAMPS = {
  // head offset in the prop's frame (x over the street, y up), pool centre irradiance, splat radius, glow size
  lamp_pole: { off: [1.75, 10.05], e0: 1.0, r: 24, size: 0.55, stretch: 1.3 },
  lamp_rambla: { off: [0, 5.99], e0: 0.75, r: 15, size: 0.42, stretch: 1.0 },
  lamp_wall: { off: [1.0, 6.05], e0: 0.6, r: 14, size: 0.40, stretch: 1.25 },
};
// colour temperatures: high-pressure sodium (still a good part of the metropolitan area), neutral and warm LED
const SODIUM = [1.0, 0.55, 0.2], LED_N = [1.0, 0.9, 0.76], LED_W = [1.0, 0.78, 0.55];
const hashI = (a, b) => { let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

function lampList(props) {
  const T = props.types, st = props.meta.stride, D = props.data, N = D.length / st;
  const out = [];
  for (let i = 0; i < N; i++) {
    const o = i * st, L = LAMPS[T[D[o + 3] | 0]];
    if (!L) continue;
    const x = D[o], z = D[o + 1], hd = D[o + 2], gy = props.y[i];
    const c = Math.cos(hd), s = Math.sin(hd);
    const hx = x + L.off[0] * c, hz = z + L.off[0] * s, hy = gy + L.off[1];
    const ix = Math.floor(x), iz = Math.floor(z), area = hashI(Math.floor(x / 190), Math.floor(z / 190)), own = hashI(ix, iz);
    if (own < 0.012) { props.col.fill(0, i * 3, i * 3 + 3); continue; }   // a dead lamp here and there (dark lens)
    const col = L === LAMPS.lamp_rambla ? LED_W : L === LAMPS.lamp_wall ? (area < 0.5 ? SODIUM : LED_W) : (area < 0.42 ? SODIUM : LED_N);
    // the lens glows in the lamp's colour (props.js: the instance colour, which the lamp bodies do not use)
    props.col[i * 3] = col[0]; props.col[i * 3 + 1] = col[1]; props.col[i * 3 + 2] = col[2];
    const k = L.e0 * (0.88 + 0.24 * hashI(iz, ix));
    out.push({ i, hx, hy, hz, gy, col, k, R: L.r, size: L.size, ax: c, az: s, stretch: L.stretch });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------- the meshes
const QUAD = (() => {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
})();
const quadWith = (attrs, count) => {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', QUAD.attributes.position); g.setIndex(QUAD.index);
  for (const [k, a] of Object.entries(attrs)) g.setAttribute(k, a);
  g.instanceCount = count;
  return g;
};

const SPLAT_VERT = /* glsl */`
attribute vec4 aA; attribute vec4 aB; attribute vec4 aC;
varying vec2 vD; varying float vH; varying vec3 vCol; varying float vR;
void main() {
  float h = max(aA.y - aA.w, 1.0);
  vec2 ax = aC.xy, al = vec2(-ax.y, ax.x);                        // over the street / along it
  vec2 off = (ax * position.x + al * position.y * aC.z) * aB.w;   // a little longer along the street
  vD = vec2(dot(off, ax), dot(off, al) / aC.z);
  vH = h; vCol = aB.rgb; vR = aB.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(aA.x + off.x, 0.0, aA.z + off.y, 1.0);
}`;
const SPLAT_FRAG = /* glsl */`
varying vec2 vD; varying float vH; varying vec3 vCol; varying float vR;
uniform float uScale;
void main() {
  float r2 = dot(vD, vD), h2 = vH * vH;
  // on a horizontal plane, normalised to 1 under the lamp: inverse square and cosine (cos^3) with the luminaire's
  // own fall-off towards its cut-off on top (cos^4.4 in all): pools under each lamp, darker between them, as the
  // photos of Gavà's streets at night show
  float e = pow(h2 / (r2 + h2), 2.2);
  e *= 1.0 - smoothstep(vR * 0.55, vR, sqrt(r2));
  vec3 c = vCol * e * uScale;
  gl_FragColor = vec4(c, dot(c, vec3(0.2126, 0.7152, 0.0722)) * vH * 0.05);   // (height / 20: fits 8 bits too)
}`;

// glowing heads: camera-facing sprites, never smaller than ~1.4 px (energy kept), seen best from below
const HALO_VERT = /* glsl */`
attribute vec4 aA; attribute vec4 aB; attribute vec4 aC;
uniform float uPx, uGain, uFog;
varying vec2 vUv; varying vec3 vCol; varying float vCore;
void main() {
  vec3 head = aA.xyz;
  vec4 mv = viewMatrix * vec4(head, 1.0);
  float dist = -mv.z;
  float size = aC.w * (1.0 + uFog * 0.25);
  float minS = uPx * dist * 1.4;
  float s = max(size * 2.6, minS * 2.6);
  float k = min(1.0, (size * size) / (minS * minS));            // a far lamp: smaller than a pixel, keep its energy
  // from above, the lens (facing down) hides behind the head
  vec3 toCam = normalize(cameraPosition - head);
  float below = smoothstep(0.05, -0.25, toCam.y);
  vCore = mix(0.18, 1.0, below);
  vCol = aB.rgb * uGain * k * mix(0.35, 1.0, below) * (1.0 - smoothstep(2500.0, 4000.0, dist));
  vUv = position.xy;
  mv.xyz += normalize(-mv.xyz) * min(0.6, dist * 0.05);           // a little towards the camera: clear of the head
  mv.xy += position.xy * s * 0.5;
  gl_Position = projectionMatrix * mv;
  if (uGain <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const HALO_FRAG = /* glsl */`
varying vec2 vUv; varying vec3 vCol; varying float vCore;
uniform float uFog;
void main() {
  float q = length(vUv), r = q * 2.6;
  float core = exp(-r * r * 5.0) * 3.0 * vCore;
  float halo = (exp(-r * 1.6) - 0.016) * (0.25 + 0.35 * uFog);
  float a = (core + max(halo, 0.0)) * (1.0 - smoothstep(0.7, 1.0, q));
  if (a < 0.002) discard;
  gl_FragColor = vec4(vCol * a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// reflections on a wet road: the lamp's mirror image seen where the eye ray hits the ground, stretched towards the
// viewer by the wet asphalt's roughness, shimmering with the rain
const GLINT_VERT = /* glsl */`
attribute vec4 aA; attribute vec4 aB; attribute vec4 aC;
uniform highp sampler2D uWxH; uniform vec4 uWxHInfo;
uniform float uGain, uT, uPx;
varying vec2 vUv; varying vec3 vCol; varying float vFade; varying vec2 vW;
float gH(vec2 xz) {
  ivec2 s = textureSize(uWxH, 0);
  vec2 g = (xz - uWxHInfo.xy) / uWxHInfo.z;
  ivec2 c = clamp(ivec2(floor(g)), ivec2(0), s - 2); vec2 f = clamp(g - vec2(c), 0.0, 1.0);
  float a = texelFetch(uWxH, c, 0).r, b = texelFetch(uWxH, c + ivec2(1, 0), 0).r, d = texelFetch(uWxH, c + ivec2(0, 1), 0).r, e = texelFetch(uWxH, c + ivec2(1, 1), 0).r;
  return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}
void main() {
  vec3 C = cameraPosition, H = aA.xyz;
  float g = aA.w;
  vec3 M = vec3(H.x, 2.0 * g - H.y, H.z);                     // mirror image under the road
  float t = (C.y - g) / max(C.y - M.y, 1e-3);
  vec3 P = C + (M - C) * t;                                    // where the eye sees it on the road
  vec2 toC = C.xz - P.xz; float dC = length(toC);
  vec2 v = dC > 1e-3 ? toC / dC : vec2(1.0, 0.0), w = vec2(-v.y, v.x);
  float dist = length(C - P);
  float len = clamp(dist * 0.75, 1.0, 110.0) * aC.z;
  float wid = max(aC.w * 0.45 + dist * 0.003, uPx * dist * 1.5);
  vec2 xz = P.xz + v * position.y * len * mix(0.08, 1.0, step(0.0, position.y)) + w * position.x * wid * (1.0 + max(position.y, 0.0) * 0.6);
  float y = gH(xz) + 0.035;
  vUv = position.xy; vW = vec2(wid, len);
  float ok = step(g + 0.3, C.y) * step(0.0, t) * step(t, 1.0) * (1.0 - smoothstep(180.0, 320.0, dist));
  vFade = ok;
  vCol = aB.rgb * uGain * min(1.0, aC.w * aC.w / (wid * wid) * 4.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(xz.x, y, xz.y, 1.0);
  if (ok <= 0.0 || uGain <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const GLINT_FRAG = /* glsl */`
varying vec2 vUv; varying vec3 vCol; varying float vFade; varying vec2 vW;
uniform float uT;
float h1(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
void main() {
  float across = exp(-vUv.x * vUv.x * 7.0) * 0.6 + exp(-vUv.x * vUv.x * 40.0) * 0.4;
  // brightest where the mirror image is, fading towards the viewer
  // (a long tail: on wet asphalt a light's reflection reaches most of the way to the viewer)
  float along = vUv.y >= 0.0 ? (exp(-vUv.y * 4.0) * 0.6 + exp(-vUv.y * 1.3) * 0.4) * (1.0 - vUv.y * vUv.y) : 1.0 + vUv.y;
  along = clamp(along, 0.0, 1.0);
  // broken up by the ripples: bands that move
  float n = 0.65 + 0.35 * sin(vUv.y * vW.y * 6.0 + uT * 9.0 + h1(floor(vUv.y * vW.y * 2.0)) * 6.28);
  float a = across * along * n * vFade;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vCol * a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// rain: streaks in a box that follows the camera (each drop wraps around it), stretched by the drop's fall and a
// little by the eye's own motion (all of it would turn fast driving into a warp tunnel: here the streaks stay nearly
// parallel and lean with the speed). Hair-thin (about a pixel, antialiased, fainter when a drop is smaller than a
// pixel) and added light: a drop shows where something lights it — a lamp, a car's beam, the sky behind it — and
// hardly at all against the dark
const RAIN_VERT = /* glsl */`
attribute vec4 aR;
uniform vec3 uBox, uVel, uCamVel; uniform float uT, uLen, uAmount, uPx, uWidth;
uniform vec3 uAmb;
uniform sampler2D uLampMap; uniform vec4 uLampInfo;
uniform vec4 uCarLP[${WX_NL}]; uniform vec4 uCarLD[${WX_NL}]; uniform vec4 uCarLC[${WX_NL}]; uniform int uCarLN;
varying vec2 vUv; varying vec3 vCol; varying float vA;
void main() {
  vec3 C = cameraPosition;
  vec3 w = aR.xyz * uBox + uVel * uT;
  vec3 p = C + mod(w - C + uBox * 0.5, uBox) - uBox * 0.5;
  vec3 rel = uVel - uCamVel;
  float rl = length(rel);
  float sLen = min(rl * uLen, 0.5);
  vec3 seg = rel * (sLen / max(rl, 1e-3));
  vec3 a = p, b = p - seg;
  vec4 va = viewMatrix * vec4(a, 1.0), vb = viewMatrix * vec4(b, 1.0);
  // across the streak on screen: the perpendicular of its direction in the picture (from the view-space ends, divided
  // by their depth), as an offset in view space parallel to the picture
  vec2 sa = va.xy / max(-va.z, 0.05), sb = vb.xy / max(-vb.z, 0.05), sab = sb - sa;
  float sl = length(sab);
  vec3 across = vec3(sl > 1e-7 ? vec2(-sab.y, sab.x) / sl : vec2(1.0, 0.0), 0.0);
  float depth = max(-0.5 * (va.z + vb.z), 0.1);
  // the quad two pixels wide (the fragment shader draws a one-pixel line in it); the drop's own width in pixels
  // sets how much of that pixel it covers
  float px = uPx * depth, wid = px;
  float cover = min(1.0, uWidth / px);
  vec3 q = mix(va.xyz, vb.xyz, position.y * 0.5 + 0.5) + across * position.x * wid;
  vUv = position.xy;
  float r = length(p - C);
  vA = cover * smoothstep(1.2, 3.0, depth) * (1.0 - smoothstep(uBox.x * 0.32, uBox.x * 0.5, r)) * step(aR.w, uAmount);
  vA *= clamp(0.3 / max(sLen, 0.01), 0.45, 1.0);         // a longer streak: the same light, spread thinner
  // light: sky and lightning, the lamps around (light map), the car lights shining through the rain
  vec3 col = uAmb;
  vec2 luv = (p.xz - uLampInfo.xy) * uLampInfo.z;
  if (uLampInfo.w > 0.0 && all(greaterThan(luv, vec2(0.0))) && all(lessThan(luv, vec2(1.0)))) {
    vec4 lt = textureLod(uLampMap, luv, 0.0);
    float lum = dot(lt.rgb, vec3(0.2126, 0.7152, 0.0722));
    float hl = lum > 1e-5 ? 20.0 * lt.a / lum : 0.0;
    col += lt.rgb * uLampInfo.w * 1.8 * (1.0 - smoothstep(hl * 0.8, hl + 2.5, p.y - (C.y - 1.6)));     // (the street ~1.6 m under the eye)
  }
  for (int i = 0; i < ${WX_NL}; i++) {
    if (i >= uCarLN) break;
    vec4 P = uCarLP[i], D = uCarLD[i];
    if (D.w > 0.5) continue;
    vec3 d = p - P.xyz; float d2 = dot(d, d); float z = dot(d, D.xyz);
    if (z <= 0.1 || d2 > P.w * P.w) continue;
    vec3 R = normalize(vec3(-D.z, 0.0, D.x));
    float hx = dot(d, R) / z, vy = d.y / z;
    float beam = exp(-hx * hx / (uCarLC[i].w * uCarLC[i].w)) * smoothstep(0.08, 0.0, vy) * smoothstep(-0.6, -0.05, vy);
    // (a drop in a beam lights up: what makes rain show in front of a car at night)
    col += uCarLC[i].rgb * beam * 0.08 / (d2 + 2.0);
  }
  vCol = col;
  gl_Position = projectionMatrix * vec4(q, 1.0);
  if (vA <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const RAIN_FRAG = /* glsl */`
varying vec2 vUv; varying vec3 vCol; varying float vA;
uniform float uOpacity;
void main() {
  // a line one pixel wide across the two-pixel quad (half-width 0.5 px: |x| = 0.5), soft ends
  float a = exp(-vUv.x * vUv.x * 2.8) * (1.0 - vUv.y * vUv.y) * vA * uOpacity;
  if (a < 0.002) discard;
  gl_FragColor = vec4(vCol * a, 0.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;
// splashes: each one lands somewhere new every cycle around the camera, a little crown of droplets
const SPLASH_VERT = /* glsl */`
attribute vec4 aR;
uniform float uT, uAmount, uRadius;
uniform highp sampler2D uWxH; uniform vec4 uWxHInfo;
uniform vec3 uAmb;
uniform sampler2D uLampMap; uniform vec4 uLampInfo;
varying vec2 vUv; varying float vPh; varying vec3 vCol; varying float vA;
float h2(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  float rate = 2.4 + aR.z;
  float cyc = floor(uT * rate + aR.w * 7.0);
  vPh = fract(uT * rate + aR.w * 7.0);
  vec2 rnd = vec2(h2(aR.xy * 91.0 + cyc), h2(aR.yx * 57.0 + cyc * 1.37));
  float ang = rnd.x * 6.2832, rad = sqrt(rnd.y) * uRadius;
  vec3 C = cameraPosition;
  vec2 xz = C.xz + vec2(cos(ang), sin(ang)) * rad;
  ivec2 s = textureSize(uWxH, 0);
  vec2 g = (xz - uWxHInfo.xy) / uWxHInfo.z;
  ivec2 c = clamp(ivec2(floor(g)), ivec2(0), s - 2); vec2 f = clamp(g - vec2(c), 0.0, 1.0);
  float y = mix(mix(texelFetch(uWxH, c, 0).r, texelFetch(uWxH, c + ivec2(1, 0), 0).r, f.x), mix(texelFetch(uWxH, c + ivec2(0, 1), 0).r, texelFetch(uWxH, c + ivec2(1, 1), 0).r, f.x), f.y);
  vec3 P = vec3(xz.x, y + 0.01, xz.y);
  vec4 mv = viewMatrix * vec4(P, 1.0);
  float size = 0.07 + 0.06 * aR.z;
  mv.xy += vec2(position.x, position.y * 0.5 + 0.5) * size * vec2(1.0, 0.8);
  vUv = position.xy;
  vec3 col = uAmb;
  vec2 luv = (xz - uLampInfo.xy) * uLampInfo.z;
  if (uLampInfo.w > 0.0 && all(greaterThan(luv, vec2(0.0))) && all(lessThan(luv, vec2(1.0)))) col += textureLod(uLampMap, luv, 0.0).rgb * uLampInfo.w * 1.5;
  vCol = col;
  vA = step(aR.w, uAmount) * (1.0 - smoothstep(uRadius * 0.6, uRadius, rad)) * smoothstep(1.0, 2.5, -mv.z);
  gl_Position = projectionMatrix * mv;
  if (vA <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const SPLASH_FRAG = /* glsl */`
varying vec2 vUv; varying float vPh; varying vec3 vCol; varying float vA;
uniform float uOpacity;
void main() {
  // a crown: droplets thrown up and out on arcs, and the ring where the drop hit
  vec2 p = vec2(vUv.x, vUv.y * 0.5 + 0.5);
  float t = vPh;
  float a = 0.0;
  for (int i = 0; i < 5; i++) {
    float fi = float(i) - 2.0;
    vec2 c = vec2(fi * 0.22 * t * 1.6, (1.0 - (2.0 * t - 1.0) * (2.0 * t - 1.0)) * (0.55 - abs(fi) * 0.12));
    a += smoothstep(0.11, 0.0, length(p - c));
  }
  a += smoothstep(0.08, 0.0, abs(length(vec2(p.x, p.y * 5.0)) - t * 0.8)) * 0.6 * step(p.y, 0.15);
  a *= (1.0 - t) * vA * uOpacity;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vCol * 1.3, min(a, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;
// lightning bolt: a tall quad far away, a jagged branching line drawn in it
const BOLT_FRAG = /* glsl */`
varying vec2 vUv;
uniform float uFlash, uSeed;
float bh(float p) { p = fract(p * 0.1031 + uSeed); p *= p + 33.33; p *= p + p; return fract(p); }
float bn(float x) { float i = floor(x), f = fract(x); return mix(bh(i), bh(i + 1.0), f * f * (3.0 - 2.0 * f)); }
void main() {
  float y = vUv.y;                                   // 0 bottom, 1 top
  float x = vUv.x - 0.5;
  float path = (bn(y * 9.0) - 0.5) * 0.25 + (bn(y * 31.0 + 7.0) - 0.5) * 0.08;
  float d = abs(x - path);
  float core = smoothstep(0.012, 0.0, d), glow = exp(-d * 30.0) * 0.25;
  // one branch
  float by = 0.55 + 0.2 * bh(3.0);
  float bp = path + (by - y) * (bh(5.0) > 0.5 ? 0.6 : -0.6) + (bn(y * 23.0 + 3.0) - 0.5) * 0.05;
  float bd = abs(x - bp) + step(by, y) * 9.0 + step(y, by - 0.3) * 9.0;
  core += smoothstep(0.008, 0.0, bd) * 0.6;
  float a = (core + glow) * uFlash * smoothstep(0.0, 0.08, y);
  if (a < 0.003) discard;
  gl_FragColor = vec4(vec3(0.85, 0.88, 1.0) * a * 40.0, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class Weather {
  // o: { atmo (sky.js), terrain, props, autoExp (render/exposure.js), quality (core/quality.js tier, default Q) }
  constructor(renderer, scene, o = {}) {
    this.renderer = renderer; this.scene = scene;
    this.atmo = o.atmo; this.terrain = o.terrain; this.autoExp = o.autoExp || null;
    const tier = Q.tier;
    this.low = tier === 'low'; this.mid = tier === 'medium';
    // the state now and where it is going
    this.cur = { night: 0, rain: 0, wet: 0, puddle: 0 };
    this.goal = { night: 0, rain: 0, wet: 0, puddle: 0 };
    this.lightning = false;
    this.flash = 0; this._strikeIn = 8; this._seq = [];
    this.onLightning = null;                  // (seconds until the thunder, strength 0..1)
    this.t = 0;
    const U = weatherUniforms;
    if (o.terrain && o.terrain.hTex) { U.uWxH.value = o.terrain.hTex; const n = o.terrain.near; U.uWxHInfo.value.set(n.x0, n.z0, n.step, 0); }
    this.group = new THREE.Group(); this.group.name = 'weather';
    scene.add(this.group);

    // ---- street lamps
    const lamps = o.props && o.props.data ? lampList(o.props) : [];
    if (o.props && o.props._last) o.props._last.set(1e9, 0, 0);           // instance colours: copied again
    this.lampCount = lamps.length;
    const n = Math.max(1, lamps.length);
    const A = new Float32Array(n * 4), B = new Float32Array(n * 4), Cc = new Float32Array(n * 4);
    lamps.forEach((l, i) => {
      A.set([l.hx, l.hy, l.hz, l.gy], i * 4);
      B.set([l.col[0] * l.k, l.col[1] * l.k, l.col[2] * l.k, l.R], i * 4);
      Cc.set([l.ax, l.az, l.stretch, l.size], i * 4);
    });
    this._lampProp = Int32Array.from(lamps, (l) => l.i); this._lampOut = new Map();      // (setLamp)
    const aA = new THREE.InstancedBufferAttribute(A, 4), aB = this._lampB = new THREE.InstancedBufferAttribute(B, 4), aC = new THREE.InstancedBufferAttribute(Cc, 4);
    // the light map: width W m, N texels, recentred when the camera has moved W / 8
    this.mapW = this.low ? 320 : this.mid ? 420 : 520;
    this.mapN = this.low ? 256 : this.mid ? 384 : 512;
    const gl = renderer.getContext();
    const half = this._half = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    this.mapRT = new THREE.WebGLRenderTarget(this.mapN, this.mapN, { type: half ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
    this.mapScale = half ? 1 : 0.25;          // 8-bit fallback: stored at a quarter, read back up
    this.mapCam = new THREE.OrthographicCamera(-this.mapW / 2, this.mapW / 2, this.mapW / 2, -this.mapW / 2, -10, 10);
    this.mapScene = new THREE.Scene();
    const splatMat = new THREE.ShaderMaterial({ vertexShader: SPLAT_VERT, fragmentShader: SPLAT_FRAG, depthTest: false, depthWrite: false,
      uniforms: { uScale: { value: this.mapScale } },
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor, transparent: true, toneMapped: false, side: THREE.DoubleSide });
    const splat = new THREE.Mesh(quadWith({ aA, aB, aC }, lamps.length), splatMat);
    splat.frustumCulled = false;
    this.mapScene.add(splat);
    this._mapAt = new THREE.Vector2(Infinity, Infinity); this._mapDirty = true;
    U.uLampMap.value = this.mapRT.texture;

    // glowing heads
    this.haloMat = new THREE.ShaderMaterial({ vertexShader: HALO_VERT, fragmentShader: HALO_FRAG, depthWrite: false, transparent: true,
      ...ADITIVO, uniforms: { uPx: { value: 0.001 }, uGain: { value: 0 }, uFog: { value: 0 } }, fog: false });
    this.halos = new THREE.Mesh(quadWith({ aA, aB, aC }, lamps.length), this.haloMat);
    this.halos.frustumCulled = false; this.halos.renderOrder = 6; this.halos.visible = false; this.halos.name = 'lampHalos';
    this.group.add(this.halos);
    // reflections on the wet road: the lamps' and the game's own (setGlints)
    const glintU = () => ({ uWxH: U.uWxH, uWxHInfo: U.uWxHInfo, uGain: { value: 0 }, uT: U.uWxT, uPx: this.haloMat.uniforms.uPx });
    this.glintMat = new THREE.ShaderMaterial({ vertexShader: GLINT_VERT, fragmentShader: GLINT_FRAG, depthWrite: false, transparent: true,
      ...ADITIVO, uniforms: glintU(), fog: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    this.glints = new THREE.Mesh(quadWith({ aA, aB, aC }, lamps.length), this.glintMat);
    this.glints.frustumCulled = false; this.glints.renderOrder = 5; this.glints.visible = false; this.glints.name = 'lampGlints';
    this.group.add(this.glints);
    const MAXG = 48;
    this.dynA = new THREE.InstancedBufferAttribute(new Float32Array(MAXG * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.dynB = new THREE.InstancedBufferAttribute(new Float32Array(MAXG * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.dynC = new THREE.InstancedBufferAttribute(new Float32Array(MAXG * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.dynMat = this.glintMat.clone(); this.dynMat.uniforms = glintU();
    this.dynGlints = new THREE.Mesh(quadWith({ aA: this.dynA, aB: this.dynB, aC: this.dynC }, 0), this.dynMat);
    this.dynGlints.frustumCulled = false; this.dynGlints.renderOrder = 5; this.dynGlints.visible = false; this.dynGlints.name = 'carGlints';
    this.group.add(this.dynGlints);
    this.maxGlints = MAXG; this.nGlints = 0;

    // rain
    const NR = this.low ? 2200 : this.mid ? 5000 : 9000;
    const rnd = new Float32Array(NR * 4);
    let s = 12345; const r = () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9 | 0) >>> 0) / 4294967296;
    for (let i = 0; i < NR * 4; i++) rnd[i] = r();
    const rainU = {
      uBox: { value: new THREE.Vector3(34, 20, 34) }, uVel: { value: new THREE.Vector3(1.2, -8.5, 0.6) }, uCamVel: { value: new THREE.Vector3() },
      uT: U.uWxT, uLen: { value: 0.045 }, uAmount: { value: 0 }, uPx: this.haloMat.uniforms.uPx, uWidth: { value: 0.0035 },
      uAmb: { value: new THREE.Vector3(0.1, 0.1, 0.1) }, uOpacity: { value: 0.38 },
      uLampMap: U.uLampMap, uLampInfo: U.uLampInfo, uCarLP: U.uCarLP, uCarLD: U.uCarLD, uCarLC: U.uCarLC, uCarLN: U.uCarLN,
    };
    // (both faces: which way round a streak's quad turns depends on where it falls across the picture)
    // (added light; the alpha of what is behind is left as it was)
    this.rainMat = new THREE.ShaderMaterial({ vertexShader: RAIN_VERT, fragmentShader: RAIN_FRAG, uniforms: rainU, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
    this.rain = new THREE.Mesh(quadWith({ aR: new THREE.InstancedBufferAttribute(rnd, 4) }, NR), this.rainMat);
    this.rain.frustumCulled = false; this.rain.renderOrder = 7; this.rain.visible = false; this.rain.name = 'rain';
    this.group.add(this.rain);
    const NS = this.low ? 0 : this.mid ? 260 : 600;
    this.splashMat = new THREE.ShaderMaterial({ vertexShader: SPLASH_VERT, fragmentShader: SPLASH_FRAG, transparent: true, depthWrite: false, fog: false,
      uniforms: { uT: U.uWxT, uAmount: { value: 0 }, uRadius: { value: 16 }, uWxH: U.uWxH, uWxHInfo: U.uWxHInfo, uAmb: rainU.uAmb, uOpacity: { value: 0.5 }, uLampMap: U.uLampMap, uLampInfo: U.uLampInfo } });
    this.splash = new THREE.Mesh(quadWith({ aR: new THREE.InstancedBufferAttribute(rnd.slice(0, Math.max(1, NS) * 4), 4) }, NS), this.splashMat);
    this.splash.frustumCulled = false; this.splash.renderOrder = 7; this.splash.visible = false; this.splash.name = 'splashes';
    this.group.add(this.splash);
    // lightning bolt
    const boltGeo = new THREE.PlaneGeometry(1, 1); boltGeo.translate(0, 0.5, 0);
    this.boltMat = new THREE.ShaderMaterial({ vertexShader: /* glsl */`varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: BOLT_FRAG, uniforms: { uFlash: { value: 0 }, uSeed: { value: 0 } }, transparent: true, depthWrite: false, ...ADITIVO, fog: false });
    this.bolt = new THREE.Mesh(boltGeo, this.boltMat);
    this.bolt.frustumCulled = false; this.bolt.visible = false; this.bolt.renderOrder = -900; this.bolt.name = 'bolt';
    this.group.add(this.bolt);
    // hidden until needed: a page that compiles its shaders ahead (renderer.compile only sees visible objects) shows
    // the ones marked so while it compiles (forCompile)
    for (const m of [this.halos, this.glints, this.dynGlints, this.rain, this.splash, this.bolt]) m.userData.compilar = true;

    this._camPrev = new THREE.Vector3(); this._camVel = new THREE.Vector3(); this._hasPrev = false;
    this._v = new THREE.Vector3();
    this.carLights = 0;
    // multipliers for tuning (lamp light, glowing heads, wet reflections, rain)
    this.gain = { lamps: 1, halos: 1, glints: 1, rain: 1 };
    // a lost WebGL context empties the light map
    renderer.domElement.addEventListener('webglcontextrestored', () => { this._mapDirty = true; });
  }

  // a page that boosts glossy env reflections (Gavá City's main.js: x2.9) says so here: wet ground undoes it
  set iblGain(v) { weatherUniforms.uWxIbl.value = v; }
  // a page with a post-process that draws the lights' long reflections on wet ground (Gava Circuit's post.js) asks the
  // ground to say in its alpha how much of a mirror it is (weatherShader.js, uWxReflOut)
  set reflOut(v) { weatherUniforms.uWxReflOut.value = v ? 1 : 0; }

  get night() { return this.cur.night; }
  get rainK() { return this.cur.rain; }
  get wet() { return this.cur.wet; }
  get active() { return weatherUniforms.uWxOn.value > 0.5; }

  // o: { night, rain, wet (default: follows rain), puddle (default: follows wet), lightning, instant }
  set(o = {}) {
    const g = this.goal;
    if (o.night !== undefined) g.night = clamp01(+o.night || 0);
    if (o.rain !== undefined) g.rain = clamp01(+o.rain || 0);
    // the ground: soaked while it rains, drying (slowly) when it stops; standing water with it
    if (o.wet !== undefined) g.wet = clamp01(+o.wet || 0);
    else if (o.rain !== undefined) g.wet = g.rain > 0 ? Math.min(1, 0.55 + g.rain) : 0;
    if (o.puddle !== undefined) g.puddle = clamp01(+o.puddle || 0);
    else if (o.wet !== undefined || o.rain !== undefined) g.puddle = Math.min(1, g.wet * (0.35 + 0.65 * g.rain));
    if (o.lightning !== undefined) this.lightning = !!o.lightning;
    if (o.instant) { Object.assign(this.cur, g); this._apply(true); }
    return this;
  }

  // the game's car lights, at most WX_NL: [{ x, y, z, dx, dy, dz, r, g, b (colour × intensity), range, kind (0 head,
  // 1 tail glow, 2 round), spread (tan of the beam's half width) }]
  setCarLights(list) {
    const U = weatherUniforms, n = Math.min(list ? list.length : 0, WX_NL);
    for (let i = 0; i < n; i++) {
      const l = list[i];
      U.uCarLP.value[i].set(l.x, l.y, l.z, l.range || 60);
      U.uCarLD.value[i].set(l.dx, l.dy || 0, l.dz, l.kind || 0);
      U.uCarLC.value[i].set(l.r, l.g, l.b, l.spread || 0.42);
    }
    U.uCarLN.value = n; this.carLights = n;
  }
  // reflections of the game's own lights on the wet road: [{ x, y, z, gy (ground height), r, g, b, size, len }]
  setGlints(list) {
    const n = Math.min(list ? list.length : 0, this.maxGlints), A = this.dynA.array, B = this.dynB.array, C = this.dynC.array;
    for (let i = 0; i < n; i++) {
      const l = list[i];
      A[i * 4] = l.x; A[i * 4 + 1] = l.y; A[i * 4 + 2] = l.z; A[i * 4 + 3] = l.gy;
      B[i * 4] = l.r; B[i * 4 + 1] = l.g; B[i * 4 + 2] = l.b; B[i * 4 + 3] = 0;
      C[i * 4] = 1; C[i * 4 + 1] = 0; C[i * 4 + 2] = l.len || 1; C[i * 4 + 3] = l.size || 0.2;
    }
    this.nGlints = n;
    this.dynGlints.geometry.instanceCount = n;
    for (const a of [this.dynA, this.dynB, this.dynC]) { a.clearUpdateRanges(); a.addUpdateRange(0, Math.max(1, n) * 4); a.needsUpdate = true; }
  }

  // every lit material under root that the map's own factories did not hook (landmarks, bark, grass, bridges...)
  patchScene(root, o = {}) {
    let n = 0;
    root.traverse((ob) => {
      if (!ob.material || ob.isPoints || ob.isLine || ob.isSprite) return;
      for (const m of Array.isArray(ob.material) ? ob.material : [ob.material])
        if (m && m.isMeshStandardMaterial && !m.userData.wx) { this.patch(m, o); n++; }
    });
    return n;
  }

  // the weather hooks on a material that is not the map's own (a game's cars): lamp light, car lights, wet surface
  patch(m, o = {}) {
    if (!m || m.userData.wx) return m;
    m.userData.wx = true;
    const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
    m.onBeforeCompile = function (sh, r) { if (prev) prev.call(this, sh, r); wxShader(sh, o); };
    m.customProgramCacheKey = function () { return (prevKey ? prevKey.call(this) : '') + '|wx' + (o.key || ''); };
    m.needsUpdate = true;
    return m;
  }

  // from the state to the lights, the sky, the exposure and the meshes
  _apply(force = false) {
    const c = this.cur, U = weatherUniforms, atmo = this.atmo;
    U.uWx.value.set(c.night, c.wet, c.rain, c.puddle);
    const on = c.night > 0.001 || c.wet > 0.001 || c.rain > 0.001 || this.carLights > 0 || this.flash > 0.001;
    U.uWxOn.value = on ? 1 : 0;
    if (atmo && atmo.setWeather) atmo.setWeather({ night: c.night, overcast: Math.min(1, c.rain * 1.6 + (c.wet > c.rain ? (c.wet - c.rain) * 0.4 : 0)), rain: c.rain }, force);
    // exposure: a night photo is darker than a day one, and an overcast one a little; the meter is held in a range
    const ae = this.autoExp;
    if (ae) {
      if (ae._dayMin === undefined) { ae._dayMin = ae.min; ae._dayMax = ae.max; }
      ae.targetMul = lerp(lerp(1, 0.82, c.rain), 0.32, c.night);
      // at night the meter is held close to the exposure for the lit street (a dark frame would otherwise be pushed
      // up to day brightness)
      ae.min = lerp(ae._dayMin, 0.5, c.night); ae.max = lerp(ae._dayMax, 1.35, c.night);
    }
  }

  update(dt, camera) {
    this.t += dt;
    const U = weatherUniforms, c = this.cur, g = this.goal;
    U.uWxT.value = this.t;
    // ease towards the goal: night and rain in a few seconds, the ground soaks in ~20 s and dries in ~60 s,
    // puddles fill in ~40 s
    const ease = (k, rate) => { const d = g[k] - c[k]; if (Math.abs(d) < 1e-4) { c[k] = g[k]; return false; } c[k] += d * Math.min(1, dt * rate); return true; };
    let moved = ease('night', 0.8) | ease('rain', 0.7) | ease('wet', g.wet > c.wet ? 0.12 : 0.03) | ease('puddle', g.puddle > c.puddle ? 0.05 : 0.02);
    this._lightning(dt);
    if (moved) this._apply();
    else U.uWxOn.value = (c.night > 0.001 || c.wet > 0.001 || c.rain > 0.001 || this.carLights > 0 || this.flash > 0.001) ? 1 : 0;
    const night = c.night, rain = c.rain, wet = c.wet;
    // pixel size at 1 m (rain, halos and glints never go thinner than a pixel)
    const H = this.renderer.domElement.height || 720;
    this.haloMat.uniforms.uPx.value = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov || 50) / 2) / H;
    // the lamps: on from dusk (night 0.35 → fully at 0.75)
    const lampsOn = THREE.MathUtils.smoothstep(night, 0.3, 0.75);
    U.uLampInfo.value.w = lampsOn * this.gain.lamps / this.mapScale;
    U.uWxLamps.value = lampsOn;
    facadeUniforms.uNight.value = THREE.MathUtils.smoothstep(night, 0.25, 0.8);     // lit windows, shop signs
    if (lampsOn > 0 && this.lampCount) this._lampMap(camera);
    const fog = clamp01(rain * 1.2);
    this.halos.visible = lampsOn > 0;
    this.haloMat.uniforms.uGain.value = lampsOn * 2.2 * this.gain.halos; this.haloMat.uniforms.uFog.value = fog;
    const glintK = lampsOn * THREE.MathUtils.smoothstep(wet, 0.15, 0.7);
    this.glints.visible = glintK > 0 && this.lampCount > 0;
    this.glintMat.uniforms.uGain.value = glintK * 0.12 * this.gain.glints;
    this.dynGlints.visible = THREE.MathUtils.smoothstep(wet, 0.15, 0.7) > 0 && this.nGlints > 0;
    this.dynMat.uniforms.uGain.value = THREE.MathUtils.smoothstep(wet, 0.15, 0.7) * 0.14;
    // rain and splashes follow the camera; their streaks lean with its motion
    const cp = camera.position;
    if (this._hasPrev && dt > 0) { this._v.subVectors(cp, this._camPrev).divideScalar(dt); if (this._v.lengthSq() > 4e4) this._v.set(0, 0, 0); this._camVel.lerp(this._v, Math.min(1, dt * 8)); }
    this._camPrev.copy(cp); this._hasPrev = true;
    this.rain.visible = rain > 0.01;
    if (this.rain.visible) {
      const ru = this.rainMat.uniforms;
      // (only a fifth of the eye's own motion: the full one turns fast driving into a warp tunnel of streaks)
      ru.uAmount.value = rain; ru.uCamVel.value.copy(this._camVel).multiplyScalar(0.2);
      // what lights a drop: the sky (grey by day, dark at night), the lightning
      const atmo = this.atmo, amb = ru.uAmb.value;
      const sky = atmo && atmo.hemi ? atmo.hemi.intensity * 0.9 : 0.1;
      // a drop refracts the sky behind the eye: brighter than what it falls in front of
      // (at night a drop shows where a lamp or a car light catches it, hardly against the sky glow)
      amb.set(0.55, 0.58, 0.62).multiplyScalar((sky * 1.6 * (1.0 - 0.7 * this.cur.night) + this.flash * 1.5) * this.gain.rain);
      this.splash.visible = this.splash.geometry.instanceCount > 0 && rain > 0.15;
      this.splashMat.uniforms.uAmount.value = rain;
    } else this.splash.visible = false;
    // the bolt, far away towards where the flash is
    this.bolt.visible = this.flash > 0.02 && this._boltOn;
    if (this.bolt.visible) {
      this.boltMat.uniforms.uFlash.value = this.flash;
      this.bolt.position.set(cp.x + this._boltDir.x * 2600, this.terrain ? this.terrain.heightAt(cp.x, cp.z) - 40 : -40, cp.z + this._boltDir.z * 2600);
      this.bolt.scale.set(700, 1500, 1);
      this.bolt.lookAt(cp.x, this.bolt.position.y, cp.z);
    }
  }

  // a strike every 6–25 s in heavy rain: two or three flickers, then the thunder (sound travels ~340 m/s)
  _lightning(dt) {
    const atmo = this.atmo;
    if (!this.lightning || this.cur.rain < 0.45) { if (this.flash > 0) { this.flash = 0; if (atmo && atmo.setFlash) atmo.setFlash(0); } return; }
    this._strikeIn -= dt;
    if (this._strikeIn <= 0) {
      this._strikeIn = 6 + Math.random() * 19;
      const dist = 600 + Math.random() * 4200, k = 1 - (dist - 600) / 4200 * 0.75;
      this._seq = [[0, 0.9 * k], [0.07, 0.15 * k], [0.13, 1.0 * k], [0.22, 0.35 * k], [0.32 + Math.random() * 0.12, 0.7 * k]];
      this._seqT = 0;
      const a = Math.random() * Math.PI * 2;
      this._boltDir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      this._boltOn = dist < 3200;
      this.boltMat.uniforms.uSeed.value = Math.random() * 100;
      if (this.onLightning) this.onLightning(dist / 340, k);
    }
    let f = 0;
    if (this._seq.length) {
      this._seqT += dt;
      for (const [t0, a] of this._seq) { const x = this._seqT - t0; if (x >= 0) f = Math.max(f, a * Math.exp(-x * 22)); }
      if (this._seqT > 1.2) this._seq = [];
    }
    this.flash = f;
    weatherUniforms.uWxFlash.value = f;
    if (atmo && atmo.setFlash) atmo.setFlash(f);
  }

  // A street lamp (its index in the props) put out, or lit again: a car knocked its post down. Its pool of light, its
  // glowing head and its reflection share one colour.
  setLamp(k, on) {
    const P = this._lampProp, out = this._lampOut, B = this._lampB.array;
    if (on === !out.has(k)) return;
    let a = 0, b = P.length - 1;                       // (in the order of the props)
    while (a < b) { const m = (a + b) >> 1; if (P[m] < k) a = m + 1; else b = m; }
    if (P[a] !== k) return;                            // not a lamp, or a dead one
    const o = a * 4;
    if (on) { B.set(out.get(k), o); out.delete(k); } else { out.set(k, B.slice(o, o + 3)); B.fill(0, o, o + 3); }
    this._lampB.addUpdateRange(o, 4); this._lampB.needsUpdate = true;
    this._mapDirty = true;
  }

  _lampMap(camera) {
    // centred a little ahead of the camera (what is seen), snapped to texels so the pools do not crawl
    const cp = camera.position, W = this.mapW;
    camera.getWorldDirection(this._v); this._v.y = 0;
    const l = this._v.length(); if (l > 1e-3) this._v.multiplyScalar(W * 0.22 / l);
    const tx = W / this.mapN * 8;
    const cx = Math.round((cp.x + this._v.x) / tx) * tx, cz = Math.round((cp.z + this._v.z) / tx) * tx;
    if (!this._mapDirty && Math.abs(cx - this._mapAt.x) < W / 8 && Math.abs(cz - this._mapAt.y) < W / 8) return;
    this._mapDirty = false; this._mapAt.set(cx, cz);
    const cam = this.mapCam;
    // seen from below with +z up: the texture's u runs east (+x) and v south (+z), as the materials read it
    cam.position.set(cx, -5, cz); cam.up.set(0, 0, 1); cam.lookAt(cx, 0, cz); cam.updateMatrixWorld(true);
    weatherUniforms.uLampInfo.value.x = cx - W / 2; weatherUniforms.uLampInfo.value.y = cz - W / 2; weatherUniforms.uLampInfo.value.z = 1 / W;
    const r = this.renderer, prev = r.getRenderTarget(), auto = r.autoClear, sh = r.shadowMap.autoUpdate;
    const cc = r.getClearColor(new THREE.Color()), ca = r.getClearAlpha();
    r.shadowMap.autoUpdate = false;
    r.setRenderTarget(this.mapRT); r.setClearColor(0x000000, 0); r.autoClear = true;
    r.render(this.mapScene, cam);
    r.setRenderTarget(prev); r.setClearColor(cc, ca); r.autoClear = auto; r.shadowMap.autoUpdate = sh;
    this.mapRenders = (this.mapRenders || 0) + 1;
  }

  // debugging: the light map's mean and peak (rgb) and how many texels are lit
  mapStats() {
    const N = this.mapN, buf = this.mapRT.texture.type === THREE.HalfFloatType ? new Uint16Array(N * N * 4) : new Uint8Array(N * N * 4);
    this.renderer.readRenderTargetPixels(this.mapRT, 0, 0, N, N, buf);
    const f = buf instanceof Uint16Array ? THREE.DataUtils.fromHalfFloat : (v) => v / 255;
    let s = 0, mx = 0, lit = 0, hs = 0;
    for (let i = 0; i < N * N; i++) {
      const g = f(buf[i * 4 + 1]); s += g; if (g > mx) mx = g;
      if (g > 0.05) { lit++; const l = 0.2126 * f(buf[i * 4]) + 0.7152 * g + 0.0722 * f(buf[i * 4 + 2]); hs += 20 * f(buf[i * 4 + 3]) / l; }
    }
    return { mean: s / (N * N), max: mx, lit: lit / (N * N), meanH: hs / Math.max(lit, 1), at: [this._mapAt.x, this._mapAt.y], renders: this.mapRenders };
  }

  dispose() {
    this.group.removeFromParent();
    this.mapRT.dispose();
    for (const m of [this.haloMat, this.glintMat, this.dynMat, this.rainMat, this.splashMat, this.boltMat]) m.dispose();
  }
}
