// QA of src/world/crossings.js on the real packs, without a browser: where bridges cross other roads, how much
// wall is cut at each, and (optionally) what is left across a given street.
//   node tools/review/cruces/cruces.mjs                 summary + list of crossings
//   node tools/review/cruces/cruces.mjs x z [radio=40]  walls around a point before and after (kind, length, bearing)
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { parsePack } = await import(path.join(ROOT, 'src/core/gpack.js'));
const { openCrossings } = await import(path.join(ROOT, 'src/world/crossings.js'));
const pack = (f) => { const b = zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'assets/map', f))); return parsePack(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const wpack = pack('walls.bin.gz'), vpack = pack('vectors.bin.gz');
const KIND = wpack.meta.types;
const total = (w) => { const P = w.arrays.pts, W = w.arrays.walls; let m = 0, n = 0; for (let i = 0; i < W.length / 4; i++) for (let k = 0; k < W[i * 4 + 1] - 1; k++) { const a = (W[i * 4] + k) * 4; m += Math.hypot(P[a + 4] - P[a], P[a + 5] - P[a + 1]); n++; } return [m, n, W.length / 4]; };
const near = (w, x, z, r) => {
  const P = w.arrays.pts, W = w.arrays.walls, out = [];
  for (let i = 0; i < W.length / 4; i++) for (let k = 0; k < W[i * 4 + 1] - 1; k++) {
    const a = (W[i * 4] + k) * 4, mx = (P[a] + P[a + 4]) / 2, mz = (P[a + 1] + P[a + 5]) / 2;
    if (Math.hypot(mx - x, mz - z) < r) out.push(`${KIND[W[i * 4 + 2]].padEnd(9)} (${P[a].toFixed(1)}, ${P[a + 1].toFixed(1)}) → (${P[a + 4].toFixed(1)}, ${P[a + 5].toFixed(1)}) ${Math.hypot(P[a + 4] - P[a], P[a + 5] - P[a + 1]).toFixed(1)} m`);
  }
  return out;
};
const [x, z, r = 40] = process.argv.slice(2).map(Number);
const before = total(wpack), antes = Number.isFinite(x) ? near(wpack, x, z, r) : null;
const t0 = performance.now();
const res = openCrossings(wpack, vpack);
const ms = performance.now() - t0, after = total(wpack);
console.log(`${res.crossings} crossings · ${res.zones} zones · ${res.cut} wall segments cut · ${res.metres.toFixed(0)} m removed · ${ms.toFixed(0)} ms`);
console.log(`walls: ${before[0].toFixed(0)} m in ${before[1]} segments (${before[2]} lines) → ${after[0].toFixed(0)} m in ${after[1]} segments (${after[2]} lines)`);
const P = wpack.arrays.pts; let bad = 0; for (let i = 0; i < P.length; i++) if (!Number.isFinite(P[i])) bad++;
if (bad) console.log('ERROR: non-finite values in pts:', bad);
if (wpack.arrays.pm && wpack.arrays.pm.length !== P.length / 4) console.log('ERROR: pm length', wpack.arrays.pm.length, 'vs points', P.length / 4);
if (antes) {
  const despues = new Set(near(wpack, x, z, r));
  console.log(`\naround (${x}, ${z}) r ${r}: ${antes.length} segments before, ${despues.size} after. Gone or trimmed:`);
  for (const l of antes) if (!despues.has(l)) console.log('  - ' + l);
} else {
  console.log('\ncrossings (x, z):');
  console.log(res.where.map((p) => `(${p[0].toFixed(0)}, ${p[1].toFixed(0)})`).join(' '));
}
