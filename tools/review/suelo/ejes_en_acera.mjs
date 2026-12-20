// Map QA: how much of the carriageway axes lies on sidewalk? Samples every motor road axis (classes 1-8) each metre
// and asks the ground what is under it. Clusters of sidewalk under an axis are map defects (a kerb across the street).
//   node --import <juego>/tools/test/three-hook.mjs tools/review/suelo/ejes_en_acera.mjs [salida.json]
// (run from the game folder that has tools/test/mapa.mjs; the map files are the same)
import fs from 'node:fs';
const MAPA = process.env.MAPA || '/media/alejandro/WDBLACK4T/gavacircuit/tools/test/mapa.mjs';
const { cargarMapa } = await import(MAPA);
const { SURF } = await import(MAPA.replace('tools/test/mapa.mjs', 'src/world/ground.js'));
const { statics, ground } = await cargarMapa();
const R = statics.roads.roads, P = statics.roads.pts;
let total = 0, mal = 0; const runs = [], porClase = {};
for (let i = 0; i < R.length / 10; i++) {
  const s = R[i * 10], n = R[i * 10 + 1], cls = R[i * 10 + 2];
  if (cls < 1 || cls > 7) continue;
  let run = null;
  for (let k = s; k < s + n - 1; k++) {
    const ax = P[k * 2], az = P[k * 2 + 1], bx = P[k * 2 + 2], bz = P[k * 2 + 3], l = Math.hypot(bx - ax, bz - az), m = Math.max(1, Math.round(l));
    for (let q = 0; q < m; q++) {
      const x = ax + (bx - ax) * (q + 0.5) / m, z = az + (bz - az) * (q + 0.5) / m, d = l / m;
      total += d;
      if (ground.surface(x, z) === SURF.SIDEWALK) { mal += d; porClase[cls] = (porClase[cls] || 0) + d; if (!run) run = { cls, len: 0, p: [] }; run.len += d; run.p.push(x, z); }
      else if (run) { runs.push(run); run = null; }
    }
  }
  if (run) runs.push(run);
}
runs.sort((a, b) => b.len - a.len);
console.log(`ejes de calzada: ${(total / 1000).toFixed(1)} km · sobre acera ${(mal / 1000).toFixed(2)} km (${(100 * mal / total).toFixed(2)} %) en ${runs.length} tramos · de 3 m o más: ${runs.filter((r) => r.len >= 3).length} · de 8 m o más: ${runs.filter((r) => r.len >= 8).length}`);
console.log('por clase (m):', Object.fromEntries(Object.entries(porClase).map(([k, v]) => [k, Math.round(v)])));
// where: the sample in the middle of the run (on the road, also when it bends)
for (const r of runs) { const k = (r.p.length >> 2) * 2; r.x = r.p[k]; r.z = r.p[k + 1]; }
for (const r of runs.slice(0, 25)) console.log(`  ${r.len.toFixed(0).padStart(4)} m  clase ${r.cls}  (${r.x.toFixed(0)}, ${r.z.toFixed(0)})`);
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(runs.map((r) => ({ cls: r.cls, len: +r.len.toFixed(1), x: +r.x.toFixed(1), z: +r.z.toFixed(1) }))));
