// Shop glass with a room behind it (interior mapping): the room is a box in the facade frame, behind the facade
// line; the ray from the eye through the glass is followed into it and lands on the back wall (a painted
// texture), the side walls, floor or ceiling, or first on a furniture card standing at mid depth. The room is
// emissive (its own lights, not the sun); the glass on top keeps the scene's reflections with their Fresnel.
import * as THREE from 'three';
import { facadeUniforms } from '../buildingMaterials.js';

export function interiorGlass(frame, room, { back, card, open = false, gain = 0.16 }) {
  const m = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: open ? 1 : 0.04, metalness: 0, envMapIntensity: open ? 0 : 1 });
  const T = frame.userData.T, N = frame.userData.N;
  const u = {
    uO: { value: frame.position.clone() }, uT: { value: T.clone() }, uN: { value: N.clone() },
    uRoom: { value: new THREE.Vector4(room.u0, room.u1, room.floor, room.ceil) },
    uDepth: { value: room.depth }, uCardW: { value: room.card },
    uBack: { value: back }, uCard: { value: card }, uGain: { value: gain }, uOpen: { value: open ? 1 : 0 },
    uNight: facadeUniforms.uNight,
  };
  m.userData.noShadow = true;
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = 'varying vec3 vIWP;\n' + sh.vertexShader.replace('#include <project_vertex>',
      '#include <project_vertex>\n  vIWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = `varying vec3 vIWP;
uniform vec3 uO, uT, uN; uniform vec4 uRoom; uniform float uDepth, uCardW, uGain, uOpen, uNight;
uniform sampler2D uBack, uCard;
vec3 roomColor() {
  vec3 r = vIWP - uO;
  vec3 p = vec3(dot(r, uT), r.y, dot(r, uN));
  vec3 V = normalize(vIWP - cameraPosition);
  vec3 d = vec3(dot(V, uT), V.y, min(dot(V, uN), -1e-3));
  d.x = abs(d.x) < 1e-4 ? 1e-4 : d.x; d.y = abs(d.y) < 1e-4 ? 1e-4 : d.y;
  float tB = (-uDepth - p.z) / d.z;
  float tS = ((d.x > 0.0 ? uRoom.y : uRoom.x) - p.x) / d.x;
  float tF = ((d.y > 0.0 ? uRoom.w : uRoom.z) - p.y) / d.y;
  float t = max(min(tB, min(tS, tF)), 0.0);
  vec3 h = p + d * t;
  float rw = uRoom.y - uRoom.x, rh = uRoom.w - uRoom.z;
  vec3 col;
  if (t == tB) col = texture2D(uBack, vec2((h.x - uRoom.x) / rw, (h.y - uRoom.z) / rh)).rgb;
  else if (t == tS) col = h.y - uRoom.z < 1.05 ? vec3(0.13, 0.055, 0.02) : vec3(0.5, 0.38, 0.22);
  else if (d.y < 0.0) {
    vec2 q = floor(vec2(h.x, h.z) / 0.33);
    col = mix(vec3(0.33, 0.16, 0.09), vec3(0.27, 0.13, 0.08), mod(q.x + q.y, 2.0));
  } else {
    col = vec3(0.7, 0.66, 0.6);
    vec2 lp = vec2(fract((h.x - uRoom.x) / 1.3) - 0.5, fract(-h.z / 1.6) - 0.5);
    col += vec3(6.0, 4.6, 3.0) * smoothstep(0.09, 0.03, length(lp * vec2(1.3, 1.6)));
  }
  float tc = (-uCardW - p.z) / d.z;
  if (tc < t) {
    vec3 c = p + d * tc;
    vec2 cu = vec2((c.x - uRoom.x) / rw, (c.y - uRoom.z) / rh);
    if (cu.x > 0.0 && cu.x < 1.0 && cu.y > 0.0 && cu.y < 1.0) {
      vec4 k = texture2D(uCard, cu);
      if (k.a > 0.5) { col = k.rgb; h = c; }
    }
  }
  // warm light from the ceiling: brighter high up and near the glass, the back of the room dimmer
  float depthF = clamp(-h.z / uDepth, 0.0, 1.0);
  float lift = 0.75 + 0.35 * clamp((h.y - uRoom.z) / rh, 0.0, 1.0);
  return col * vec3(1.0, 0.84, 0.64) * mix(1.0, 0.5, depthF) * lift;
}
` + sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
  {
    vec3 room = roomColor() * uGain * mix(1.0, 3.0, uNight);
    float nv = clamp(dot(normalize(vNormal), normalize(vViewPosition)), 0.0, 1.0);
    float fr = uOpen > 0.5 ? 0.0 : 0.04 + 0.96 * pow(1.0 - nv, 5.0);
    totalEmissiveRadiance += room * (1.0 - fr);
  }`);
  };
  m.customProgramCacheKey = () => 'interiorGlass1';
  return m;
}
