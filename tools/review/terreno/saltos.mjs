// Escalones bajo las calzadas, como los pisa un coche: recorre el eje de cada calle con tráfico rodado (clases 1 a 7
// del paquete de vectores, sin túneles), lee el suelo del juego (ground.level: el terreno y, donde la calle va por un
// puente, su tablero) cada 2,5 m y lista los cambios bruscos de pendiente: la de los 5 m de antes frente a la de los
// 5 m de después, la misma medida que el «salto» de tools/circuitos/revisa.mjs de Gava Circuit. Con más de 7 puntos
// un coche despega (cambio de rasante, −) o golpea (badén, +).
// Mide también la inclinación lateral: el desnivel entre los dos bordes de la calzada, en % de su ancho (una calle a
// media ladera sin explanar: el coche va torcido). Se cuenta la longitud con más de 8 %.
//   node tools/review/terreno/saltos.mjs [--alturas <carpeta con otro terreno>] [--umbral 7] [--lista 30]
//        [--json salida.json] [--antes otra.json]
// --alturas: carpeta con terrain.json, height_near.bin.gz, height_far.bin.gz y feet.bin.gz (lo que escribe el paso
//   «terrain» de build_map.py en una carpeta de salida aparte); lo demás sale de assets/map.
// --antes: compara con una salida anterior (los que desaparecen, los que siguen y los nuevos).
// Zonas (el terreno sale de dos fuentes, tools/mapbuild/terrain.py): «lidar» dentro del LiDAR (±2500 × ±3000 m),
// «borde» sus 60 m de fundido y «mdt» fuera, que es el MDT05 del IGN guardado en metros enteros.
import fs from 'node:fs';
import { loadMap } from '../colision/mapa.mjs';
import { findDecks, Decks } from '../../../src/world/bridges.js';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const UMBRAL = +arg('umbral', 7), LISTA = +arg('lista', 30), DS = 2.5;
const { terrain, packs, ground } = loadMap(undefined, arg('alturas', null));
const decks = ground.decks = new Decks(findDecks(packs.vpack, terrain.heightAt).filter((d) => d.cls <= 9));
const A = packs.vpack.arrays, R = A.roads, P = A.pts;
const zona = (x, z) => { const d = Math.min(x + 2500, 2500 - x, z + 3000, 3000 - z); return d < 0 ? 'mdt' : d < 60 ? 'borde' : 'lidar'; };

const km = { lidar: 0, borde: 0, mdt: 0 }, todo = { lidar: [], borde: [], mdt: [] }, hall = [];
const lat = { lidar: [], borde: [], mdt: [] }, TORCIDO = 8;
for (let i = 0; i < R.length / 10; i++) {
  const s = R[i * 10], n = R[i * 10 + 1], cls = R[i * 10 + 2], w = R[i * 10 + 3] / 100, fl = R[i * 10 + 6];
  if (cls < 1 || cls > 7 || fl & 4) continue;
  // el eje cada 2,5 m
  const L = [];
  for (let k = s, resto = 0; k < s + n - 1; k++) {
    const ax = P[k * 2], az = P[k * 2 + 1], bx = P[k * 2 + 2], bz = P[k * 2 + 3], l = Math.hypot(bx - ax, bz - az);
    let t = resto; for (; t < l; t += DS) L.push(ax + (bx - ax) * t / l, az + (bz - az) * t / l);
    resto = t - l;
  }
  const m = L.length / 2; if (m < 5) continue;
  decks.along(fl & 2 ? L : [], 2);                            // solo si la calle es un puente, su tablero es suelo
  const h = new Float64Array(m); for (let q = 0; q < m; q++) h[q] = ground.level(L[q * 2], L[q * 2 + 1]);
  const k = new Float64Array(m); for (let q = 2; q < m - 2; q++) k[q] = ((h[q + 2] - h[q]) - (h[q] - h[q - 2])) / (2 * DS) * 100;
  for (let q = 0; q < m; q++) {
    const x = L[q * 2], z = L[q * 2 + 1], zn = zona(x, z); km[zn] += DS / 1000; if (q >= 2 && q < m - 2) todo[zn].push(Math.abs(k[q]));
    if (q === 0 || q === m - 1 || w < 2) continue;
    let tx = L[q * 2 + 2] - L[q * 2 - 2], tz = L[q * 2 + 3] - L[q * 2 - 1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
    lat[zn].push(Math.abs(ground.level(x + tz * w / 2, z - tx * w / 2) - ground.level(x - tz * w / 2, z + tx * w / 2)) / w * 100);
  }
  for (let q = 2; q < m - 2; q++) {
    if (Math.abs(k[q]) <= UMBRAL) continue;
    let e = q, mx = q; while (e < m - 2 && Math.abs(k[e]) > UMBRAL) { if (Math.abs(k[e]) > Math.abs(k[mx])) mx = e; e++; }
    hall.push({ x: +L[mx * 2].toFixed(1), z: +L[mx * 2 + 1].toFixed(1), cambio: +k[mx].toFixed(1), zona: zona(L[mx * 2], L[mx * 2 + 1]), cls, ancho: w, puente: fl & 2 ? 1 : 0, tx: +((L[mx * 2 + 2] - L[mx * 2 - 2]) / (2 * DS)).toFixed(3), tz: +((L[mx * 2 + 3] - L[mx * 2 - 1]) / (2 * DS)).toFixed(3) });
    q = e;
  }
}
const pct = (v, p) => { if (!v.length) return 0; const a = Float64Array.from(v).sort(); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; };
console.log(`terreno: ${arg('alturas', 'assets/map')} · tableros de puente ${decks.list.length}`);
console.log(`zona    km de calle   saltos > ${UMBRAL}   por km   cambio de pendiente en 10 m: mediana    p95    p99    máx`);
const zonas = {};
for (const zn of ['lidar', 'borde', 'mdt']) {
  const nh = hall.filter((f) => f.zona === zn).length, v = todo[zn];
  zonas[zn] = { km: +km[zn].toFixed(2), saltos: nh, p50: +pct(v, 0.5).toFixed(2), p95: +pct(v, 0.95).toFixed(2), p99: +pct(v, 0.99).toFixed(2), max: +pct(v, 1).toFixed(1) };
  const o = zonas[zn];
  console.log(`${zn.padEnd(6)} ${o.km.toFixed(1).padStart(10)} ${String(nh).padStart(12)} ${(nh / Math.max(o.km, 1e-9)).toFixed(1).padStart(9)} ${o.p50.toFixed(1).padStart(38)} ${o.p95.toFixed(1).padStart(6)} ${o.p99.toFixed(1).padStart(6)} ${o.max.toFixed(1).padStart(6)}`);
}
console.log(`\ninclinación lateral de la calzada (% de su ancho):   mediana    p95    p99    km con más de ${TORCIDO} %`);
for (const zn of ['lidar', 'borde', 'mdt']) {
  const v = lat[zn], t = v.filter((e) => e > TORCIDO).length * DS / 1000;
  Object.assign(zonas[zn], { lat50: +pct(v, 0.5).toFixed(2), lat95: +pct(v, 0.95).toFixed(2), lat99: +pct(v, 0.99).toFixed(2), kmTorcido: +t.toFixed(2) });
  console.log(`${zn.padEnd(6)} ${pct(v, 0.5).toFixed(1).padStart(52)} ${pct(v, 0.95).toFixed(1).padStart(6)} ${pct(v, 0.99).toFixed(1).padStart(6)} ${t.toFixed(1).padStart(10)}`);
}
hall.sort((a, b) => Math.abs(b.cambio) - Math.abs(a.cambio));
console.log(`\nlos ${Math.min(LISTA, hall.length)} peores (x, z · puntos de pendiente en 10 m; + badén, − cambio de rasante):`);
for (const f of hall.slice(0, LISTA)) console.log(`  ${f.x.toFixed(1).padStart(8)} ${f.z.toFixed(1).padStart(8)}  ${(f.cambio > 0 ? '+' : '') + f.cambio.toFixed(1)}`.padEnd(30) + `${f.zona.padEnd(6)} clase ${f.cls}, ${f.ancho.toFixed(1)} m de ancho${f.puente ? ', puente' : ''}`);
if (arg('json')) { fs.writeFileSync(arg('json'), JSON.stringify({ alturas: arg('alturas', 'assets/map'), umbral: UMBRAL, zonas, hallazgos: hall })); console.log('\nescrito ' + arg('json')); }
if (arg('antes')) {
  const B = JSON.parse(fs.readFileSync(arg('antes'), 'utf8')).hallazgos;
  const cerca = (f, l) => l.some((g) => Math.abs(f.x - g.x) < 12 && Math.abs(f.z - g.z) < 12);
  const fuera = B.filter((f) => !cerca(f, hall)), nuevos = hall.filter((f) => !cerca(f, B));
  console.log(`\nfrente a ${arg('antes')}: había ${B.length}, hay ${hall.length} · desaparecen ${fuera.length} · aparecen ${nuevos.length}`);
  for (const zn of ['lidar', 'borde', 'mdt']) console.log(`  ${zn}: ${B.filter((f) => f.zona === zn).length} → ${hall.filter((f) => f.zona === zn).length}`);
  for (const f of nuevos.slice(0, LISTA)) console.log(`  NUEVO ${f.x.toFixed(1).padStart(8)} ${f.z.toFixed(1).padStart(8)}  ${(f.cambio > 0 ? '+' : '') + f.cambio.toFixed(1)}  ${f.zona}`);
}
