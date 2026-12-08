// Mediterranean sea: depth-aware colour from the real bathymetry, shore foam, animated normals,
// sky reflections via the PMREM environment (MeshPhysicalMaterial + onBeforeCompile).
import * as THREE from 'three';
import { NOISE_GLSL } from '../render/glsl.js';

export class Water {
  constructor(terrain) {
    this.uniforms = {
      uTime: { value: 0 },
      hTex: { value: terrain.hTex },
      hInfo: { value: new THREE.Vector4(terrain.near.x0, terrain.near.z0, terrain.near.step, 0) },
      hSize: { value: new THREE.Vector2(terrain.near.nx, terrain.near.nz) },
    };
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0x0b3b52, roughness: 0.06, metalness: 0.0, transparent: true, opacity: 1,
      ior: 1.333, specularIntensity: 1.0, envMapIntensity: 1.0,
    });
    const U = this.uniforms;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = 'varying vec3 vWW;\n' + sh.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vWW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = /* glsl */`
uniform float uTime; uniform sampler2D hTex; uniform vec4 hInfo; uniform vec2 hSize;
varying vec3 vWW;
${NOISE_GLSL}
float hSample(vec2 xz) {
  vec2 g = (xz - hInfo.xy) / hInfo.z;
  if (g.x < 0.0 || g.y < 0.0 || g.x > hSize.x - 1.0 || g.y > hSize.y - 1.0) return -20.0;
  ivec2 i = ivec2(floor(g)); vec2 f = fract(g);
  float a = texelFetch(hTex, i, 0).r, b = texelFetch(hTex, i + ivec2(1, 0), 0).r;
  float c = texelFetch(hTex, i + ivec2(0, 1), 0).r, d = texelFetch(hTex, i + ivec2(1, 1), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
vec2 waveGrad(vec2 p, float t) {
  vec2 g = vec2(0.0);
  float e = 0.15;
  for (int i = 0; i < 3; i++) {
    float s = 0.08 * pow(2.1, float(i));
    vec2 q = p * s + vec2(t * 0.05 * (1.0 + float(i)), t * 0.031 * (1.0 + float(i) * 0.7));
    float h0 = vnoise(q), hx = vnoise(q + vec2(e, 0.0)), hz = vnoise(q + vec2(0.0, e));
    g += vec2(hx - h0, hz - h0) / e * s * (0.9 / (1.0 + float(i)));
  }
  return g;
}
` + sh.fragmentShader
        .replace('#include <map_fragment>', /* glsl */`
  float ground = hSample(vWW.xz);
  float depth = max(0.0, -ground);
  vec3 deep = vec3(0.012, 0.075, 0.12);
  vec3 mid = vec3(0.02, 0.20, 0.26);
  vec3 shallow = vec3(0.12, 0.42, 0.40);
  vec3 wc = mix(shallow, mid, smoothstep(0.3, 3.0, depth));
  wc = mix(wc, deep, smoothstep(3.0, 14.0, depth));
  diffuseColor.rgb = wc;
  float foamN = vnoise(vWW.xz * 0.9 + vec2(uTime * 0.25, 0.0)) * 0.6 + vnoise(vWW.xz * 3.0 - uTime * 0.4) * 0.4;
  float shore = 1.0 - smoothstep(0.0, 0.7, depth);
  float wavesIn = 0.5 + 0.5 * sin(depth * 9.0 - uTime * 1.6 + foamN * 3.0);
  float foam = clamp(shore * (0.55 + 0.45 * wavesIn) * smoothstep(0.35, 0.65, foamN + shore * 0.4), 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92), foam * 0.85);
  diffuseColor.a = mix(0.55, 1.0, smoothstep(0.0, 2.5, depth));
  diffuseColor.a = max(diffuseColor.a, foam);
`)
        .replace('#include <normal_fragment_maps>', /* glsl */`
  vec2 wg = waveGrad(vWW.xz, uTime);
  float fadeN = 1.0 - smoothstep(200.0, 3000.0, length(vViewPosition));
  vec3 wn = normalize(vec3(-wg.x * (0.35 + 0.65 * fadeN), 1.0, -wg.y * (0.35 + 0.65 * fadeN)));
  normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
`)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(0.04, 0.5, foam);');
    };
    mat.customProgramCacheKey = () => 'sea1';
    this.material = mat;
    const g = new THREE.PlaneGeometry(26000, 26000, 1, 1);
    g.rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.position.y = 0.0;
    this.mesh.renderOrder = 2;
    this.mesh.receiveShadow = false;
    this.mesh.name = 'sea';
  }
  update(t) { this.uniforms.uTime.value = t; }
}
