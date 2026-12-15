// Materials for the generic car models (slots named in tools/blender/build_cars.py).
// Paint is white so per-instance colour (instanceColor) gives each parked car its own colour.
import * as THREE from 'three';
import { wxShader } from './weatherShader.js';
import { STREET_REFL } from './streetRefl.js';

export function makeCarMaterials() {
  const M = {};
  M.paint = new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.35, roughness: 0.42, clearcoat: 0.9, clearcoatRoughness: 0.08, name: 'paint' });
  M.glass = new THREE.MeshPhysicalMaterial({ color: 0x0c1116, metalness: 0.2, roughness: 0.04, clearcoat: 1.0, clearcoatRoughness: 0.02, name: 'glass' });
  M.trim = new THREE.MeshStandardMaterial({ color: 0x141516, roughness: 0.75, name: 'trim' });
  M.chrome = new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: 1.0, roughness: 0.22, name: 'chrome' });
  M.tyre = new THREE.MeshStandardMaterial({ color: 0x121212, roughness: 0.92, name: 'tyre' });
  M.rim = new THREE.MeshStandardMaterial({ color: 0x8e9298, metalness: 0.9, roughness: 0.32, name: 'rim' });
  M.headlight = new THREE.MeshPhysicalMaterial({ color: 0xcfd6dc, metalness: 0.5, roughness: 0.08, clearcoat: 1, emissive: 0x000000, name: 'headlight' });
  M.taillight = new THREE.MeshPhysicalMaterial({ color: 0x7a0a0c, metalness: 0.1, roughness: 0.15, clearcoat: 1, emissive: 0x000000, name: 'taillight' });
  M.plate = new THREE.MeshStandardMaterial({ color: 0xe6e6e0, roughness: 0.45, name: 'plate' });
  M.plateblue = new THREE.MeshStandardMaterial({ color: 0x1d3f9a, roughness: 0.45, name: 'plateblue' });
  M.platetext = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.5, name: 'platetext' });
  return M;
}

// Typical colour mix of cars parked in Spain (white and greys dominate)
export const CAR_COLOURS = [
  [0xf1f1ef, 24], [0x1b1c1e, 14], [0x8b9096, 16], [0xc9cbce, 14], [0x3a3e44, 9], [0x1f3e78, 6],
  [0xa5161f, 6], [0x5c6b78, 3], [0x7a1f22, 2], [0xc8b89a, 2], [0x2f5d3a, 1], [0xd96a1b, 1], [0x6e8fb3, 2],
];

// Single-material version for the game: every slot becomes per-vertex colour + PBR values, so one
// type/LOD is a single draw call. aPbr = (paint mask, roughness, metalness, clearcoat).
export const CAR_PBR = {
  paint: [0xffffff, 1, 0.36, 0.15, 1.0],
  glass: [0x10171c, 0, 0.04, 0.1, 1.0],
  trim: [0x18191a, 0, 0.72, 0.0, 0.0],
  chrome: [0xc4c8ce, 0, 0.2, 1.0, 0.0],
  tyre: [0x161616, 0, 0.92, 0.0, 0.0],
  rim: [0xa2a6ac, 0, 0.32, 0.85, 0.0],
  headlight: [0xd8dee4, 0, 0.06, 0.6, 1.0],
  taillight: [0x8c0d10, 0, 0.12, 0.1, 1.0],
  plate: [0xe8e8e2, 0, 0.45, 0.0, 0.3],
  plateblue: [0x1d3f9a, 0, 0.45, 0.0, 0.3],
  platetext: [0x1a1a1a, 0, 0.5, 0.0, 0.0],
};

export function makeCarMaterial() {
  const m = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.06, name: 'car' });
  m.onBeforeCompile = (sh) => {
    // aPbr.x: paint mask (0 / 1: the instance colour tints the part), or 2 for a street lamp's lens (props.js), whose
    // instance colour is then the lamp's light, glowing at night (world/weather.js)
    sh.vertexShader = 'attribute vec4 aPbr;\nvarying vec4 vPbr;\nvarying vec3 vGlow;\n' + sh.vertexShader.replace('#include <color_vertex>', /* glsl */`#include <color_vertex>
  vPbr = aPbr; vGlow = vec3(0.0);
#ifdef USE_INSTANCING_COLOR
  vColor.rgb = color.rgb * mix(vec3(1.0), instanceColor.rgb, aPbr.x > 1.5 ? 0.0 : aPbr.x);
  if (aPbr.x > 1.5) vGlow = instanceColor.rgb;
#endif`);
    sh.fragmentShader = 'varying vec4 vPbr;\nvarying vec3 vGlow;\n' + sh.fragmentShader
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vPbr.y;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vPbr.z;')
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\n  material.clearcoat *= vPbr.w;\n#endif')
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n' + STREET_REFL)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  if (uWxOn > 0.5) totalEmissiveRadiance += vGlow * uWxLamps * 6.0;');
    // rain: matt parts (concrete, wood, tyres) soak; paint, glass and metal only shine (weatherShader.js)
    wxShader(sh, { porosity: 'vPbr.y > 0.7 && vPbr.z < 0.2 ? 0.3 : 0.0', occlude: false });
  };
  m.userData.wx = true;
  m.customProgramCacheKey = () => 'carpbr2';
  return m;
}

// Street furniture slots (tools/blender/build_props.py) in the same per-vertex PBR form.
export const PROP_PBR = {
  galv: [0xa7abae, 0, 0.42, 0.85, 0],
  darkmetal: [0x2b2d2f, 0, 0.5, 0.6, 0],
  paintgrey: [0x6c7074, 0, 0.5, 0.3, 0],
  plastic: [0x5d6164, 0, 0.6, 0.0, 0],
  lid: [0xffffff, 1, 0.55, 0.0, 0],
  wood: [0x7a5233, 0, 0.78, 0.0, 0],
  lens: [0xe6eaee, 0, 0.25, 0.0, 0],
  concrete: [0xa49e94, 0, 0.9, 0.0, 0],
  black: [0x151515, 0, 0.85, 0.0, 0],
  white: [0xe4e4e0, 0, 0.6, 0.0, 0],
  tlblack: [0x141516, 0, 0.45, 0.0, 0],      // traffic signal heads (polycarbonate)
  cabinet: [0x9b9d99, 0, 0.62, 0.15, 0],     // signal controller cabinet
  shelter: [0x7b8083, 0, 0.42, 0.55, 0],     // AMB bus shelter frame (grey steel)
  amb_yellow: [0xe9ae06, 0, 0.42, 0.0, 0],   // AMB shelter fascia and seats
  name_plate: [0xe8e6e0, 0, 0.4, 0.0, 0],    // street-name plate rim and edges (enamelled)
};
// container lids: rest (grey), organic (brown), packaging (yellow), paper (blue), glass (green)
export const LID_COLOURS = [0x5b6064, 0x6b4a2e, 0xd8b01e, 0x1f4f9c, 0x2e7d3a];
