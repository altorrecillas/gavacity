// Elige las poses de mide.mjs: puntos de los circuitos de Gava Circuit con muchas manzanas en el encuadre (y alguno
// normal), cerca del borde del radio de detalle, y vistas aéreas. Escribe poses.json.   node poses.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const AQUI = path.dirname(fileURLToPath(import.meta.url)), PISTAS = path.join(AQUI, '../../../../gavacircuit/src/game/data/pistas');
const quiero = { cantintorer: [0.36, 0.6], 'canespinos-centre': [0.02, 0.55], cantries: [0.4], gava: [0.15, 0.7], avmar: [0.1], gavamar: [0.5], bobiles: [0.5], diagonal: [0.3], centre: [0.6] };
const out = [];
for (const [id, fr] of Object.entries(quiero)) {
  const L = JSON.parse(fs.readFileSync(path.join(PISTAS, id + '.json'), 'utf8')).linea, n = L.length / 4;
  for (const f of fr) {
    const i = Math.round(f * (n - 1)), j = Math.min(n - 1, i + 3), k = Math.max(0, i - 3);
    const dx = L[j * 4] - L[k * 4], dz = L[j * 4 + 1] - L[k * 4 + 1], l = Math.hypot(dx, dz);
    out.push({ id: `${id}-${Math.round(f * 100)}`, cam: [+L[i * 4].toFixed(2), -2, +L[i * 4 + 1].toFixed(2), +Math.atan2(-dx / l, -dz / l).toFixed(4), 0] });
  }
}
out.push({ id: 'aerea-60', cam: [-1540, 60, -1500, 0.6, -0.25], fov: 60 }, { id: 'aerea-140', cam: [-1300, 140, -1100, 2.3, -0.32], fov: 60 },
  { id: 'aerea-250', cam: [-700, 250, -300, 0.5, -0.35], fov: 60 }, { id: 'aerea-500', cam: [-1100, 500, -200, 0, -0.6], fov: 60 }, { id: 'mar-80', cam: [-300, 80, 1600, 0.35, -0.1], fov: 60 });
fs.writeFileSync(path.join(AQUI, 'poses.json'), '[\n' + out.map((p) => ' ' + JSON.stringify(p)).join(',\n') + '\n]\n');
console.log(out.length, 'poses');
