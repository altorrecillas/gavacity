// Night and rain in the world's materials: the uniforms every lit material reads and the GLSL hooks that put them
// into a MeshStandard / MeshPhysical shader (world/weather.js drives them). Separate from weather.js so the
// material factories (terrain, streets, buildings, cars, trees) can take the hooks without importing the meshes.
// Every hook is behind uWxOn: by day and dry the branch is skipped and the material renders exactly as before.
import * as THREE from 'three';
import { Q } from '../core/quality.js';

export const WX_NL = 12;                 // car lights the materials can take
const v4s = (n) => Array.from({ length: n }, () => new THREE.Vector4());

export const weatherUniforms = {
  uWx: { value: new THREE.Vector4() },          // night, wet, rain, standing water
  uWxOn: { value: 0 },                          // 1 when anything here is active (by day and dry: 0, nothing runs)
  uWxT: { value: 0 },                           // seconds (ripples)
  uWxFlash: { value: 0 },                       // lightning
  uWxLamps: { value: 0 },                       // street lamps on, 0..1 (their lenses glow)
  uWxIbl: { value: 1 },                         // the page's own gain on glossy env reflections (Gavá City: 2.9), undone on wet ground
  // 1: wet ground writes how much of a mirror it is into the alpha it outputs (2.5 + 0.5 x 0..1), for a game's
  // post-process to draw the long reflections of the lights over it (Gava Circuit's post.js). 0 by default: alpha as ever
  uWxReflOut: { value: 0 },
  uLampMap: { value: null },
  uLampInfo: { value: new THREE.Vector4(0, 0, 1 / 512, 0) },   // x0, z0, 1 / width (m), gain
  uWxH: { value: null },                        // terrain heights (terrain.hTex): height above the ground anywhere
  uWxHInfo: { value: new THREE.Vector4(0, 0, 4, 0) },          // x0, z0, step, 0
  uCarLP: { value: v4s(WX_NL) },                // position, range (m)
  uCarLD: { value: v4s(WX_NL) },                // direction (unit), kind (0 headlight, 1 tail glow, 2 round)
  uCarLC: { value: v4s(WX_NL) },                // colour x intensity, beam half-width (tan)
  uCarLN: { value: 0 },
};

// after <common> in the fragment shader
export const WX_PARS = /* glsl */`
uniform vec4 uWx; uniform float uWxOn, uWxT, uWxFlash, uWxLamps, uWxIbl, uWxReflOut;
uniform sampler2D uLampMap; uniform vec4 uLampInfo;
uniform highp sampler2D uWxH; uniform vec4 uWxHInfo;
uniform vec4 uCarLP[${WX_NL}]; uniform vec4 uCarLD[${WX_NL}]; uniform vec4 uCarLC[${WX_NL}]; uniform int uCarLN;
float wxWetK = 0.0;          // how wet this pixel is (set by the wet hook, read by the light hook)
float wxPudK = 0.0;          // and how much of it is standing water
float wxReflA = 0.0;         // how much of a mirror it is, for the ground (see uWxReflOut)
float wxHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float wxNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(wxHash(i), wxHash(i + vec2(1.0, 0.0)), u.x), mix(wxHash(i + vec2(0.0, 1.0)), wxHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
// terrain height at the nearest 4 m node (enough to tell how high above the street a wall pixel is)
float wxGround(vec2 xz) {
  ivec2 s = textureSize(uWxH, 0);
  ivec2 c = clamp(ivec2(floor((xz - uWxHInfo.xy) / uWxHInfo.z + 0.5)), ivec2(0), s - 1);
  return texelFetch(uWxH, c, 0).r;
}
// the lamp light map: rgb = irradiance on the ground, a = sum of luminance x lamp height (a / lum = mean height)
vec4 wxLampAt(vec2 xz) {
  vec2 uv = (xz - uLampInfo.xy) * uLampInfo.z;
  vec2 e = min(uv, 1.0 - uv);
  float edge = smoothstep(0.0, 0.06, min(e.x, e.y));
  return edge > 0.0 ? texture2D(uLampMap, uv) * edge : vec4(0.0);
}
// rain on standing water: one drop per cell and cycle, its ring spreading and fading; slope of the surface (x, z)
vec2 wxRipples(vec2 p, float t) {
  vec2 g = vec2(0.0);
  for (int k = 0; k < 2; k++) {
    vec2 q = p * (k == 0 ? 2.7 : 3.9) + float(k) * vec2(0.37, 0.61);
    vec2 id = floor(q), f = fract(q);
    float h = wxHash(id + float(k) * 13.1);
    float ph = fract(t * (1.1 + 0.6 * h) + h * 7.0);
    vec2 c = 0.32 + 0.36 * vec2(h, wxHash(id + 5.7));
    vec2 d = f - c; float r = length(d);
    float x = (r - ph * 0.3) * 30.0;
    float w = exp(-x * x * 0.5) * (1.0 - ph) * (1.0 - ph);
    g += (r > 1e-4 ? d / r : vec2(0.0)) * sin(x * 2.2) * w;
  }
  return g;
}
// beam of a car light at world point p: irradiance, and the direction towards the light in L
vec3 wxCarLight(int i, vec3 p, out vec3 L) {
  vec4 P = uCarLP[i], D = uCarLD[i], C = uCarLC[i];
  vec3 d = p - P.xyz;
  float d2 = dot(d, d);
  L = -d * inversesqrt(max(d2, 1e-4));
  float fade = 1.0 - smoothstep(P.w * 0.55, P.w, sqrt(d2));
  if (fade <= 0.0) return vec3(0.0);
  float z = dot(d, D.xyz);
  float beam;
  if (D.w < 0.5) {
    // low beam: wider than tall, a sharp cut-off just under the horizon (raised a little to the kerb side), a hot
    // spot below it
    if (z <= 0.05) return vec3(0.0);
    vec3 R = normalize(vec3(-D.z, 0.0, D.x));
    float hx = dot(d, R) / z, vy = d.y / z - 0.012 * max(hx, 0.0);
    // (under the hot spot it falls off fast: the road a few metres ahead gets a little, not a blinding pool)
    float vl = (vy + 0.03) / 0.06;
    beam = exp(-hx * hx / (C.w * C.w)) * smoothstep(0.02, -0.006, vy) * (vy > -0.03 ? 1.0 : 0.06 + 0.94 * exp(-vl * vl)) * smoothstep(-0.9, -0.5, vy);
    beam *= 1.0 + 2.2 * exp(-(hx * hx / 0.012 + (vy + 0.03) * (vy + 0.03) / 0.0016));
  } else if (D.w < 1.5) {
    // the red glow of tail and brake lights: wide, short, behind the car
    beam = smoothstep(-0.2, 0.6, z * inversesqrt(max(d2, 1e-4)));
  } else beam = 1.0;
  vec3 e = C.rgb * beam * fade / (d2 + 0.6);
  // a soft ceiling (~0.9): the car a few metres ahead gets bright, not blinding (the eye closes down for it); the road
  // further on, which gets a few tenths, keeps most of it
  float em = max(e.r, max(e.g, e.b));
  return e * inversesqrt(1.0 + em * em * 1.2);
}
`;

// the hooks; s = { hAbove, porosity, exposed, puddles, lampOffset, vertical }: GLSL expressions in terms of wxP
// (world position), wxN (world normal) and whatever the material has in scope
function wetCode(s) {
  return /* glsl */`
  if (uWxOn > 0.5 && uWx.y > 0.001) {
    vec3 wxP = cameraPosition + (vec4(-vViewPosition, 0.0) * viewMatrix).xyz;
    vec3 wxN = inverseTransformDirection(normal, viewMatrix);
    float wxExpo = ${s.exposed || 'mix(0.55, 1.0, smoothstep(0.2, 0.9, wxN.y))'};
    float wxW = uWx.y * wxExpo;
    wxWetK = wxW;
    float wxPor = ${s.porosity || '0.4'};
    // water fills the pores: darker and glossier (Lagarde, "Water drop 2"), unevenly (a film here, drier there)
    float wxVar = wxNoise(wxP.xz * 0.45 + wxP.y * 0.3) * 0.6 + wxNoise(wxP.xz * 2.3) * 0.4;
    diffuseColor.rgb *= 1.0 - wxW * wxPor * mix(0.8, 1.1, wxVar);
    roughnessFactor = mix(roughnessFactor, min(roughnessFactor, mix(0.16, 0.5, wxVar)), wxW * min(1.0, 0.35 + wxPor * 1.5));
${s.puddles ? `    {
      // standing water: patches where the surface allows it (the material's say), growing with the rain
      float wxPn = ${s.puddles};
      float wxN1 = wxNoise(wxP.xz * 0.31) * 0.55 + wxNoise(wxP.xz * 0.97 + 3.1) * 0.3 + wxNoise(wxP.xz * 3.3) * 0.15;
      float wxTh = 0.84 - 0.15 * uWx.w;
      float wxPm = wxPn * smoothstep(wxTh, wxTh + 0.06, wxN1) * smoothstep(0.96, 0.993, wxN.y) * step(0.001, uWx.w);
      vec2 wxFw = fwidth(wxP.xz);
      float wxNear = 1.0 - smoothstep(0.02, 0.09, max(wxFw.x, wxFw.y));      // ripples fade once a ring is a few pixels
      vec2 wxG = wxRipples(wxP.xz, uWxT) * uWx.z * wxNear;
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.7, wxPm);
      roughnessFactor = mix(roughnessFactor, 0.02, wxPm);
      metalnessFactor = mix(metalnessFactor, 0.0, wxPm);
      float wxA = mix(0.07, 0.2, wxPm);
      vec3 wxNv = normalize((viewMatrix * vec4(normalize(vec3(-wxG.x * wxA, 1.0, -wxG.y * wxA)), 0.0)).xyz);
      normal = normalize(mix(normal, wxNv, max(wxPm, 0.35 * wxW * wxNear * uWx.z)));
      wxWetK = max(wxWetK, wxPm); wxPudK = wxPm;
      wxReflA = wxW * smoothstep(0.85, 0.97, wxN.y) * mix(0.55, 1.0, wxPm);
    }
` : ''}  }
`;
}
function lightCode(s) {
  return /* glsl */`
  if (uWxOn > 0.5) {
    vec3 wxP = cameraPosition + (vec4(-vViewPosition, 0.0) * viewMatrix).xyz;
    vec3 wxN = inverseTransformDirection(geometryNormal, viewMatrix);
${s.occlude === false ? '' : `    // a wet street does not mirror the open sky low down: facades, cars and trees stand there (streetRefl.js does
    // the same for glass and paint)
    #if defined( RE_IndirectSpecular )
    if (wxWetK > 0.0) {
      vec3 wxR = inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix);
      // (standing water is a better mirror than a wet film: less of the low sky is lost, and part of the page's gain stays)
      float wxOc = mix(mix(0.45, 0.85, wxPudK), 1.0, smoothstep(0.0, 0.35, wxR.y)), wxIb = mix(uWxIbl, sqrt(uWxIbl), wxPudK);
      radiance *= mix(1.0, wxOc / mix(wxIb, 1.0, smoothstep(0.3, 0.7, material.roughness)), wxWetK);
    }
    #endif
`}    if (uLampInfo.w > 0.0) {
      float wxHA = max(${s.hAbove || 'wxP.y - wxGround(wxP.xz)'}, 0.0);
      vec4 wxT = wxLampAt(wxP.xz + wxN.xz * ${s.lampOffset || '1.6'});
      float wxLum = dot(wxT.rgb, vec3(0.2126, 0.7152, 0.0722));
      if (wxLum > 1e-5) {
        float wxHL = 20.0 * wxT.a / wxLum;                            // mean height of the lamps that light here
        // up a wall: brighter towards the lamps' height (nearer them), dark above it (cut-off luminaires)
        float wxHF = mix(0.55, 1.15, smoothstep(0.0, wxHL * 0.8, wxHA)) * (1.0 - smoothstep(wxHL * 0.75, wxHL + 1.5, wxHA));
        // towards the lamps: up, and out of a wall (the lamps stand in the street in front of it)
        vec3 wxLd = normalize(vec3(wxN.x, 0.0, wxN.z) * 0.9 + vec3(0.0, clamp((wxHL - wxHA) * 0.2, 0.15, 1.0), 0.0));
        vec3 wxE = wxT.rgb * uLampInfo.w * wxHF * mix(${s.vertical || '0.45'}, 1.0, wxN.y * wxN.y) * ${s.gain || '1.0'};
        IncidentLight wxIL; wxIL.direction = normalize((viewMatrix * vec4(wxLd, 0.0)).xyz); wxIL.color = wxE;
        #ifdef WX_CHEAP
          reflectedLight.directDiffuse += saturate(dot(geometryNormal, wxIL.direction)) * wxE * BRDF_Lambert(material.diffuseContribution);
        #else
          RE_Direct(wxIL, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
        #endif
      }
    }
    for (int i = 0; i < ${WX_NL}; i++) {
      if (i >= uCarLN) break;
      vec3 wxL; vec3 wxE = wxCarLight(i, wxP, wxL);
      if (wxE.r + wxE.g + wxE.b < 1e-5) continue;
      IncidentLight wxIL; wxIL.direction = normalize((viewMatrix * vec4(wxL, 0.0)).xyz); wxIL.color = wxE;
      #ifdef WX_CHEAP
      // (cheap tiers: the first two lights, the player's headlights, in full; the rest diffuse only)
      if (i >= 2) { reflectedLight.directDiffuse += saturate(dot(geometryNormal, wxIL.direction)) * wxE * BRDF_Lambert(material.diffuseContribution); continue; }
      #endif
      RE_Direct(wxIL, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
    }
  }
`;
}

// Add the weather hooks to a MeshStandard / MeshPhysical shader, inside the material's onBeforeCompile after its own
// replacements. o: { wet (default true), lit (default true), hAbove, porosity, exposed, puddles, lampOffset,
// vertical (share of the lamp light a wall gets, default 0.45), gain (on the lamp light, default 1), occlude
// (default true) }.
export function wxShader(sh, o = {}) {
  Object.assign(sh.uniforms, weatherUniforms);
  let f = sh.fragmentShader;
  const defs = (Q.tier === 'high' || Q.tier === 'ultra') ? '' : '#define WX_CHEAP\n';
  f = f.replace('#include <common>', '#include <common>\n' + defs + WX_PARS);
  if (o.wet !== false) f = f.replace('#include <lights_physical_fragment>', wetCode(o) + '#include <lights_physical_fragment>');
  if (o.lit !== false) f = f.replace('#include <lights_fragment_end>', lightCode(o) + '#include <lights_fragment_end>');
  if (o.wet !== false && o.puddles) f = f.replace('#include <opaque_fragment>', '#include <opaque_fragment>\n  if (uWxReflOut > 0.5 && uWxOn > 0.5 && wxReflA > 0.002) gl_FragColor.a = 2.5 + 0.5 * min(wxReflA, 1.0);');
  sh.fragmentShader = f;
  return sh;
}
