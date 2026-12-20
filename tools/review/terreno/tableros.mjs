// Tableros de puente que encuentra el juego (src/world/bridges.js) con dos terrenos: cuáles se pierden, cuáles nacen
// y a cuáles les cambia la caída o la altura de un estribo. Un tablero existe si el suelo cae bajo el puente; un
// cambio del terreno que rellene el hueco lo borra, y entonces la calle de arriba baja a la de abajo.
//   node tools/review/terreno/tableros.mjs <carpeta de alturas A> [<carpeta de alturas B>]      (sin B: assets/map)
import { loadMap } from '../colision/mapa.mjs';
import { findDecks } from '../../../src/world/bridges.js';
const lista = (alt) => { const { terrain, packs } = loadMap(undefined, alt); return findDecks(packs.vpack, terrain.heightAt).filter((d) => d.cls <= 9); };
const A = lista(process.argv[2] || null), B = lista(process.argv[3] || null);
const mid = (d) => [(d.pts[0][0] + d.pts[d.pts.length - 1][0]) / 2, (d.pts[0][1] + d.pts[d.pts.length - 1][1]) / 2];
const cerca = (d, L) => L.find((e) => Math.hypot(mid(d)[0] - mid(e)[0], mid(d)[1] - mid(e)[1]) < 15);
for (const d of A) { const e = cerca(d, B); if (!e) console.log(`PERDIDO  (${mid(d)[0].toFixed(0)}, ${mid(d)[1].toFixed(0)}) largo ${d.length.toFixed(0)} m, ancho ${d.w.toFixed(1)}, clase ${d.cls}, caída ${d.drop.toFixed(1)} m, estribos ${d.ha.toFixed(1)} / ${d.hb.toFixed(1)}`); else if (Math.abs(e.length - d.length) > 4 || Math.abs(e.ha - d.ha) > 0.6 || Math.abs(e.hb - d.hb) > 0.6) console.log(`cambia   (${mid(d)[0].toFixed(0)}, ${mid(d)[1].toFixed(0)}) largo ${d.length.toFixed(0)} → ${e.length.toFixed(0)} m, estribos ${d.ha.toFixed(1)} / ${d.hb.toFixed(1)} → ${e.ha.toFixed(1)} / ${e.hb.toFixed(1)}, caída ${d.drop.toFixed(1)} → ${e.drop.toFixed(1)}`); }
for (const d of B) if (!cerca(d, A)) console.log(`NUEVO    (${mid(d)[0].toFixed(0)}, ${mid(d)[1].toFixed(0)}) largo ${d.length.toFixed(0)} m, caída ${d.drop.toFixed(1)}`);
console.log(A.length, '→', B.length);
