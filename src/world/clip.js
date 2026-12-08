// Ground clipped under hand-modelled landmarks (landmarks.js): a stair or escalator cut into a slope sits below
// the game's terrain, which is a 4 m grid that knows nothing of the cut. Each region is an oriented box in plan
// (origin, unit direction T, s and w ranges, w along N = (-Tz, Tx)) with a ceiling: the escalator's nosing
// profile, a stair line, or a flat level. Terrain and paving fragments inside a region and above its ceiling are
// discarded; the model's own walls and treads take their place. Regions exist only while the model is built.
import * as THREE from 'three';

export const MAX_CLIP = 6;
export const clipUniforms = {
  uClipN: { value: 0 },
  uClipA: { value: Array.from({ length: MAX_CLIP }, () => new THREE.Vector4()) },   // Ox, Oz, Tx, Tz
  uClipB: { value: Array.from({ length: MAX_CLIP }, () => new THREE.Vector4()) },   // s0, s1, w0, w1
  uClipC: { value: Array.from({ length: MAX_CLIP }, () => new THREE.Vector4()) },   // yb, yt, incline start, top transition start
  uClipD: { value: Array.from({ length: MAX_CLIP }, () => new THREE.Vector4()) },   // stair start, stair run (0: none)
};

export const CLIP_GLSL = /* glsl */`
uniform int uClipN; uniform vec4 uClipA[${MAX_CLIP}]; uniform vec4 uClipB[${MAX_CLIP}]; uniform vec4 uClipC[${MAX_CLIP}]; uniform vec4 uClipD[${MAX_CLIP}];
float clipProfile(float s, vec4 C) {
  float yb = C.x, yt = C.y, sb = C.z, s2 = C.w;
  if (s2 <= sb) return yb;
  float tn = (yt - yb) / (s2 - sb);
  if (s <= sb) return yb;
  if (s <= sb + 1.0) return yb + tn * (s - sb) * (s - sb) * 0.5;
  if (s <= s2) return yb + tn * (s - sb - 0.5);
  if (s <= s2 + 1.0) { float r = s2 + 1.0 - s; return yt - tn * r * r * 0.5; }
  return yt;
}
bool landmarkClip(vec3 p) {
  for (int i = 0; i < ${MAX_CLIP}; i++) {
    if (i >= uClipN) break;
    vec4 A = uClipA[i], B = uClipB[i];
    vec2 d = p.xz - A.xy;
    float s = dot(d, A.zw), w = -d.x * A.w + d.y * A.z;
    if (s < B.x || s > B.y || w < B.z || w > B.w) continue;
    vec4 C = uClipC[i], D = uClipD[i];
    float y = clipProfile(s, C);
    if (D.y > 0.0) y = min(y, C.x + (C.y - C.x) * clamp((s - D.x) / D.y, 0.0, 1.0));
    if (p.y > y - 0.04) return true;
  }
  return false;
}
`;

// regions: [{ o: [x, z], t: [tx, tz], s: [s0, s1], w: [w0, w1], c: [yb, yt, sb, s2], d: [stair0, run] }]
export function setClipRegions(regions) {
  const n = Math.min(regions.length, MAX_CLIP);
  for (let i = 0; i < n; i++) {
    const r = regions[i];
    clipUniforms.uClipA.value[i].set(r.o[0], r.o[1], r.t[0], r.t[1]);
    clipUniforms.uClipB.value[i].set(r.s[0], r.s[1], r.w[0], r.w[1]);
    clipUniforms.uClipC.value[i].set(...r.c);
    clipUniforms.uClipD.value[i].set(...(r.d || [0, 0]), 0, 0);
  }
  clipUniforms.uClipN.value = n;
}
