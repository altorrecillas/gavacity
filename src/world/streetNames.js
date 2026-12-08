// Street-name plates at the corners (tools/mapbuild/streetnames.py): the names (pack meta streetNames) are drawn
// once at start-up into a one-channel atlas (white lettering = 1, plate field = 0, no download); the plate's
// colours come from its town style. instanceColor.r = name index * 4 + style.
// Street View (2026): Gavà, a red plate with a white rim, "Carrer de" small over the name in capitals;
// Viladecans, navy with the name centred over a white strip; Castelldefels, white with a dark band on top.
import * as THREE from 'three';
import { Q } from '../core/quality.js';

// [field, lettering] per style (sRGB): 0 Gavà, 1 Viladecans, 2 Castelldefels, 3 other
export const STYLES = [[0xc0141f, 0xf4f1ea], [0x27324f, 0xf2f2ee], [0xeeeeea, 0x23282b], [0xeeeeea, 0x23282b]];
const FONT = '"Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif';

function splitName(name) {
  const m = name.match(/^((?:Carrer|Plaça|Placeta|Avinguda|Camí|Passatge|Passeig|Carretera|Rambla|Ronda|Travessia|Parc|Via|Riera|Baixada|Pujada)(?: (?:de la|de les|dels|del|de l'|de|d'))?)\s*(.+)$/);
  return m ? [m[1], m[2]] : ['', name];
}

// plate shapes per style (m): 0 Gavà, 1 Viladecans, 2 Castelldefels (src/world/signalModels.js builds them)
export const PLATE = [[0.56, 0.28], [0.5, 0.38], [0.5, 0.31], [0.56, 0.28]];

// text squeezed to a width
function line(g, txt, x, y, maxW, align) {
  const w = g.measureText(txt).width, sx = Math.min(1, maxW / w);
  g.save(); g.translate(align === 'center' ? x - (w * sx) / 2 : x, y); g.scale(sx, 1); g.fillText(txt, 0, 0); g.restore();
}
// the longest name in two lines, split where the halves are most even
function twoLines(g, words) {
  let best = 1, bd = Infinity;
  for (let k = 1; k < words.length; k++) {
    const d = Math.abs(g.measureText(words.slice(0, k).join(' ')).width - g.measureText(words.slice(k).join(' ')).width);
    if (d < bd) { bd = d; best = k; }
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

// a plate's face in a W x H box (its own aspect), lettering = white, field = black (the mask)
function drawPlate(g, name, style, W, H) {
  const [pre, main] = splitName(name);
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.textBaseline = 'alphabetic';
  if (style === 1) {
    // Viladecans: "Carrer" over "dels Pensaments", centred; a white strip with the town's mark at the foot
    const type = pre.split(' ')[0] || '', rest = (pre.slice(type.length).trim() + ' ' + main).trim();
    g.fillRect(0, H * 0.8, W, H * 0.2);
    g.fillStyle = '#000'; g.fillRect(W * 0.84, H * 0.83, W * 0.1, H * 0.14);
    g.fillStyle = '#fff';
    g.font = `600 ${Math.round(H * 0.15)}px ${FONT}`;
    line(g, type, W / 2, H * 0.3, W * 0.86, 'center');
    let size = Math.round(H * 0.19);
    g.font = `700 ${size}px ${FONT}`;
    if (g.measureText(rest).width > W * 0.88 * 1.3 && rest.includes(' ')) {
      size = Math.round(H * 0.15); g.font = `700 ${size}px ${FONT}`;
      const [l1, l2] = twoLines(g, rest.split(' '));
      line(g, l1, W / 2, H * 0.52, W * 0.88, 'center'); line(g, l2, W / 2, H * 0.71, W * 0.88, 'center');
    } else line(g, rest, W / 2, H * 0.6, W * 0.88, 'center');
    return;
  }
  if (style === 2) {
    // Castelldefels: a dark band on top (here the lettering colour) with the town's name, "Avinguda" small over
    // the name in capitals, centred
    g.fillRect(0, 0, W, H * 0.17);
    g.fillStyle = '#000'; g.font = `600 ${Math.round(H * 0.09)}px ${FONT}`;
    line(g, 'CASTELLDEFELS', W * 0.06, H * 0.12, W * 0.4, 'left');
    g.fillStyle = '#fff';
    g.lineWidth = Math.max(1, H * 0.02); g.strokeRect(H * 0.02, H * 0.02, W - H * 0.04, H - H * 0.04);
    g.font = `500 ${Math.round(H * 0.13)}px ${FONT}`;
    line(g, pre, W / 2, H * 0.42, W * 0.86, 'center');
    const up = main.toUpperCase();
    let size = Math.round(H * 0.2);
    g.font = `700 ${size}px ${FONT}`;
    if (g.measureText(up).width > W * 0.88 * 1.35 && up.includes(' ')) {
      size = Math.round(H * 0.16); g.font = `700 ${size}px ${FONT}`;
      const [l1, l2] = twoLines(g, up.split(' '));
      line(g, l1, W / 2, H * 0.64, W * 0.88, 'center'); line(g, l2, W / 2, H * 0.84, W * 0.88, 'center');
    } else line(g, up, W / 2, H * 0.72, W * 0.88, 'center');
    return;
  }
  // Gavà: a white rim, "Carrer de" small over the name in capitals, left-aligned
  g.lineWidth = Math.max(2, H * 0.045);
  g.strokeRect(H * 0.06, H * 0.06, W - H * 0.12, H - H * 0.12);
  const padX = W * 0.07, maxW = W - 2 * padX;
  if (pre) { g.font = `600 ${Math.round(H * 0.17)}px ${FONT}`; g.fillText(pre, padX, H * 0.33); }
  const up = main.toUpperCase();
  g.font = `700 ${Math.round(H * (pre ? 0.36 : 0.42))}px ${FONT}`;
  if (g.measureText(up).width > maxW * 1.35 && up.includes(' ')) {
    g.font = `700 ${Math.round(H * (pre ? 0.25 : 0.3))}px ${FONT}`;
    const [l1, l2] = twoLines(g, up.split(' '));
    line(g, l1, padX, H * (pre ? 0.6 : 0.47), maxW, 'left'); line(g, l2, padX, H * (pre ? 0.86 : 0.82), maxW, 'left');
  } else line(g, up, padX, H * (pre ? 0.76 : 0.66), maxW, 'left');
}

// one-channel atlas: cells of cw x ch (2:1), cols across, rows down; drawn in bands to keep the canvas small
export function makeNameAtlas(names) {
  const maxTex = Math.min(4096, Q.maxTex || 4096);
  let cw = Q.tier === 'low' ? 128 : Q.tier === 'medium' ? 192 : 256;
  let cols, rows;
  for (;;) {
    const ch = cw / 2;
    cols = Math.floor(maxTex / cw); rows = Math.ceil(Math.max(1, names.length) / cols);
    if (rows * ch <= maxTex || cw <= 64) break;
    cw -= 32;
  }
  const ch = cw / 2, Wt = cols * cw, Ht = rows * ch;
  const data = new Uint8Array(Wt * Ht);
  const band = Math.max(1, Math.floor(512 / ch));          // rows per band
  const cv = document.createElement('canvas');
  cv.width = Wt; cv.height = band * ch;
  const g = cv.getContext('2d', { willReadFrequently: true });
  for (let r0 = 0; r0 < rows; r0 += band) {
    g.clearRect(0, 0, cv.width, cv.height);
    for (let r = r0; r < Math.min(rows, r0 + band); r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (i >= names.length) break;
        const [nm, st] = Array.isArray(names[i]) ? names[i] : [names[i], 0];
        // drawn at the plate's own aspect, squeezed onto the 2:1 cell
        const [pw, ph] = PLATE[st] || PLATE[0], Hd = cw * ph / pw;
        g.save(); g.translate(c * cw, (r - r0) * ch); g.scale(1, ch / Hd); drawPlate(g, nm, st, cw, Hd); g.restore();
      }
    }
    const nr = Math.min(rows, r0 + band) - r0;
    const px = g.getImageData(0, 0, Wt, nr * ch).data;
    // texture row 0 = top of the atlas (flipY off, uv.y measured from the top in the shader)
    for (let k = 0, n = Wt * nr * ch, o = r0 * ch * Wt; k < n; k++) data[o + k] = px[k * 4];
  }
  const tex = new THREE.DataTexture(data, Wt, Ht, THREE.RedFormat, THREE.UnsignedByteType);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Q.tier === 'low' ? 2 : 8;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return { tex, cols, rows };
}

export function makeNameMaterial(names) {
  const { tex, cols, rows } = makeNameAtlas(names);
  const m = new THREE.MeshStandardMaterial({ roughness: 0.38, metalness: 0.0, name: 'street_name' });
  const c = new THREE.Color();
  const st = STYLES.map(([a, b]) => [c.setHex(a).clone(), c.setHex(b).clone()]);
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uNames = { value: tex };
    sh.uniforms.uField = { value: st.map((s) => new THREE.Vector3(s[0].r, s[0].g, s[0].b)) };
    sh.uniforms.uInk = { value: st.map((s) => new THREE.Vector3(s[1].r, s[1].g, s[1].b)) };
    sh.vertexShader = 'varying vec2 vNameUv;\nvarying float vStyle;\n' + sh.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
  vNameUv = uv; vStyle = 0.0;
#ifdef USE_INSTANCING_COLOR
  {
    float p = floor(instanceColor.r + 0.5);
    float cell = floor(p / 4.0); vStyle = p - cell * 4.0;
    vec2 cr = vec2(mod(cell, ${cols}.0), floor(cell / ${cols}.0));
    vNameUv = vec2((cr.x + uv.x) / ${cols}.0, (cr.y + 1.0 - uv.y) / ${rows}.0);
  }
#endif`);
    sh.fragmentShader = 'uniform sampler2D uNames;\nuniform vec3 uField[4];\nuniform vec3 uInk[4];\nvarying vec2 vNameUv;\nvarying float vStyle;\n' + sh.fragmentShader
      .replace('#include <color_fragment>', `{
    int s = int(vStyle + 0.5);
    vec3 fld = s == 0 ? uField[0] : s == 1 ? uField[1] : s == 2 ? uField[2] : uField[3];
    vec3 ink = s == 0 ? uInk[0] : s == 1 ? uInk[1] : s == 2 ? uInk[2] : uInk[3];
    diffuseColor.rgb = mix(fld, ink, texture2D(uNames, vNameUv).r);
  }`);
  };
  m.customProgramCacheKey = () => 'street_name1';
  return m;
}
