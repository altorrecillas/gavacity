// Photographic grade: the camera's tone curve and colour response, applied inside every material's own tone-mapping
// step (three's CustomToneMapping slot), so it costs a few ALU per pixel and no extra pass or render target.
//
// base curve (ACES filmic as before, or AgX / Khronos neutral), then on the display-linear luminance l (hue kept):
//   - contrast: an S around a mid-grey pivot: a power toe below the pivot, the mirrored shoulder above; derivative at
//     the pivot = contrast, 0 and 1 stay fixed
//   - toe: deepens the shadows below toeEnd, l - toe * l * (1 - l / toeEnd)^2: slope 1 - toe at black, back to the
//     identity with the same slope at toeEnd (C1: no band where it joins)
//   - shoulder: compresses the highlights above shStart, l - shoulder * (1 - l) * ((l - shStart) / (1 - shStart))^2:
//     white stays white, C1 at shStart (a camera JPEG's soft shoulder)
//   - sat: saturation around the new luminance
//   - sh / hi: colour balance of the shadows and the highlights (weights (1-l)^2 and l^2), the split toning a camera's
//     white balance and a photo lab leave
// Every parameter is compiled in as a constant: calibration sets them from the URL (&grade=toe:0.5,toeEnd:0.4,
// sh:1/1/0.97,...) before any shader compiles; the defaults are the values measured against Street View.
import * as THREE from 'three';

// measured 2026-12-08 against Street View (261 poses, every 4th of the tour; scripts/lightsweep.py + gradefit.py), with
// the auto exposure target 0.21 and the dome x1.08 (sky.js): ground / building luminance p10..p90
// 63 98 137 167 190 vs SV 65 97 137 164 186 (|dlum| 2.0; the plain ACES look: 79 109 141 166 193, |dlum| 7.7: its
// shadows were the problem, too light). Colour: the sunlit surfaces were slightly cool (chroma b 0.933 vs SV 0.922,
// all 1044 tour poses); hi fixes them on every pose set. The shade (darkest 30 % of each frame, mostly material
// colour) disagrees between sets: cool on the full tour (b 0.911 vs 0.887), right on the 261 subset (0.890 vs 0.892),
// so sh is half of the full-tour fit. Identity: &grade=toe:0,shoulder:0,sh:1/1/1,hi:1/1/1
export const GRADE = { base: 'ACESFilmic', contrast: 1, pivot: 0.2, toe: 0.6, toeEnd: 0.45, shoulder: 0.6, shStart: 0.3, sat: 1, sh: [1.015, 1, 0.97], hi: [1.03, 1, 0.97] };

// the luminance curve of the shader below, in JS (display-linear luminance in, graded luminance out)
export function gradeCurve(l, g = GRADE) {
  const P = g.pivot, K = g.contrast;
  let lc = l < P ? P * Math.pow(l / P, K) : 1 - (1 - P) * Math.pow(Math.max(1 - l, 0) / (1 - P), K);
  if (lc < g.toeEnd) { const u = 1 - lc / g.toeEnd; lc -= g.toe * lc * u * u; }
  if (lc > g.shStart) { const u = (lc - g.shStart) / (1 - g.shStart); lc -= g.shoulder * (1 - lc) * u * u; }
  return Math.max(lc, 1e-5);
}

// its inverse as a lookup table (n entries over graded luminance 0..1, interpolated): the auto exposure meters the light BEFORE
// the camera curve, as a camera's meter does, so deepening the shadows here does not make it re-expose them back up
export function gradeInverse(n = 1024, g = GRADE) {
  const M = 8192, fx = new Float32Array(M + 1);
  for (let i = 0; i <= M; i++) fx[i] = gradeCurve(i / M, g);
  const inv = new Float32Array(n);
  let j = 0;
  for (let k = 0; k < n; k++) {
    const y = (k / (n - 1)) ** 2;   // indexed by sqrt(y): fine steps in the shadows, which a log-average weighs most
    while (j < M && fx[j + 1] < y) j++;
    const a = fx[j], b = fx[Math.min(j + 1, M)];
    inv[k] = (j + (b > a ? Math.min(Math.max((y - a) / (b - a), 0), 1) : 0)) / M;
  }
  return (y) => {
    const t = Math.sqrt(Math.min(Math.max(y, 0), 1)) * (n - 1), k = Math.min(n - 2, Math.floor(t));
    return inv[k] + (inv[k + 1] - inv[k]) * (t - k);
  };
}

const f = (x) => (+x).toFixed(5);
const v3 = (a) => `vec3( ${a.map(f).join(', ')} )`;

// call once, before the renderer compiles anything
export function installGrade(renderer, opts = {}) {
  const g = Object.assign(GRADE, opts);
  const src = `vec3 CustomToneMapping( vec3 color ) {
\tvec3 c = ${g.base}ToneMapping( color );
\tfloat l = max( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-5 );
\tconst float P = ${f(g.pivot)}, K = ${f(g.contrast)};
\tfloat lc = l < P ? P * pow( l / P, K ) : 1.0 - ( 1.0 - P ) * pow( max( 1.0 - l, 0.0 ) / ( 1.0 - P ), K );
\tconst float T = ${f(g.toe)}, TE = ${f(g.toeEnd)}, S = ${f(g.shoulder)}, SS = ${f(g.shStart)};
\tif ( lc < TE ) { float u = 1.0 - lc / TE; lc -= T * lc * u * u; }
\tif ( lc > SS ) { float u = ( lc - SS ) / ( 1.0 - SS ); lc -= S * ( 1.0 - lc ) * u * u; }
\tlc = max( lc, 1e-5 );
\tc *= lc / l;
\tc = mix( vec3( lc ), c, ${f(g.sat)} );
\tfloat s = ( 1.0 - lc ) * ( 1.0 - lc ), h = lc * lc;
\tc *= mix( vec3( 1.0 ), ${v3(g.sh)}, s ) * mix( vec3( 1.0 ), ${v3(g.hi)}, h );
\treturn saturate( c );
}`;
  const key = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
  if (!THREE.ShaderChunk.tonemapping_pars_fragment.includes(key)) throw new Error('grade: three.js tone mapping chunk changed');
  THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(key, src);
  renderer.toneMapping = THREE.CustomToneMapping;
  return g;
}

// &grade=contrast:1.1,toe:0.5,toeEnd:0.4,shoulder:0.8,shStart:0.3,sat:0.95,sh:1/1/0.97,hi:1.02/1/0.98,base:AgX
export function parseGrade(str) {
  const o = {};
  if (str) for (const kv of str.split(',')) {
    const [k, v] = kv.split(':');
    o[k] = k === 'base' ? v : v.includes('/') ? v.split('/').map(Number) : +v;
  }
  return o;
}
