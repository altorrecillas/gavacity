// Collision test without a browser: thousands of random walks and flights through the real map; none may end
// inside a building, and a person may not cross a wall, a fence or a parked car.
//   node tools/review/colision/prueba.mjs [walks = 4000] [seed = 1]
import { loadMap } from './mapa.mjs';

const N = +(process.argv[2] || 4000);
let seed = +(process.argv[3] || 1);
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const { terrain, statics, ms } = loadMap();
const mem = (statics.seg.byteLength + statics.cir.byteLength + statics.box.byteLength + statics.items.byteLength + statics.start.byteLength + statics.polyV.byteLength + statics.pitems.byteLength + statics.pstart.byteLength + statics._stamp.byteLength) / 1048576;
console.log(`statics: ${statics.nSeg} segments, ${statics.nCir} posts and trunks, ${statics.nBox} boxes, ${statics.nPiece} building pieces · built in ${ms.toFixed(0)} ms · ${mem.toFixed(1)} MB`);

// starting points: road vertices of the urban classes, outside any building
const R = statics.roads, starts = [];
for (let i = 0; i < R.roads.length / 10; i++) {
  const cls = R.roads[i * 10 + 2]; if (cls < 3 || cls > 9) continue;
  const s = R.roads[i * 10], n = R.roads[i * 10 + 1];
  for (let k = s; k < s + n; k += 3) starts.push([R.pts[k * 2], R.pts[k * 2 + 1]]);
}
const EYE = 1.84, WALK_R = 0.35, STEP_H = 0.45, FLY_R = 0.45;
const inside = (x, z, y) => statics.roofAt(x, z, y) > y;
let bad = 0, hits = 0, steps = 0, skipped = 0;
const fail = (what, x, z, extra = '') => { if (bad++ < 12) console.log(`  FAIL ${what} at ${x.toFixed(1)}, ${z.toFixed(1)} ${extra}`); };
const t0 = performance.now();

// ---- walking: 0.11 m per step (running at 60 fps), 400 steps in a straight line, turning when stopped
for (let w = 0; w < N; w++) {
  const st = starts[(rnd() * starts.length) | 0];
  const p = { x: st[0] + (rnd() - 0.5) * 4, z: st[1] + (rnd() - 0.5) * 4 };
  let feet = terrain.heightAt(p.x, p.z);
  if (inside(p.x, p.z, feet + 1) || statics.pushOut({ x: p.x, z: p.z }, WALK_R, feet + STEP_H, feet + EYE + 0.15)) { skipped++; continue; }
  let a = rnd() * Math.PI * 2;
  for (let i = 0; i < 400; i++) {
    const px = p.x, pz = p.z;
    feet = terrain.heightAt(px, pz);
    p.x += Math.cos(a) * 0.11; p.z += Math.sin(a) * 0.11;
    const hit = statics.move(px, pz, p, WALK_R, feet + STEP_H, feet + EYE + 0.15);
    steps++;
    if (hit) { hits++; if (Math.hypot(p.x - px, p.z - pz) < 0.02) a += (rnd() - 0.5) * 2.5; }
    const f2 = terrain.heightAt(p.x, p.z);
    if (statics.roofAt(p.x, p.z, f2 + 1) > f2 + 1.5) { fail("walker inside a building", p.x, p.z); break; }      // head and shoulders inside (a knee-high platform on a slope is walked over)
    // nothing may be crossed: the straight line of the step must be clear of solid things at body height
    if (statics.sweep(px, pz, p.x, p.z, feet + STEP_H, feet + EYE + 0.15) < 1) { fail('walker crossed something', p.x, p.z); break; }
  }
}
const walkMs = performance.now() - t0;

// ---- flying: 3 m over the ground at 5 to 400 m/s (60 fps), and dropping onto roofs
let flown = 0, landed = 0;
for (let w = 0; w < N; w++) {
  const st = starts[(rnd() * starts.length) | 0];
  const p = { x: st[0], z: st[1] };
  let y = terrain.heightAt(p.x, p.z) + 3;
  if (inside(p.x, p.z, y)) { skipped++; continue; }
  let a = rnd() * Math.PI * 2;
  const v = 5 * Math.pow(80, rnd()) / 60;
  for (let i = 0; i < 200; i++) {
    const px = p.x, pz = p.z;
    p.x += Math.cos(a) * v; p.z += Math.sin(a) * v;
    const hit = statics.move(px, pz, p, FLY_R, y - FLY_R, y + FLY_R);
    y = Math.max(y, terrain.heightAt(p.x, p.z) + 1.84);
    flown++;
    if (hit) a += (rnd() - 0.5) * 2.5;
    if (inside(p.x, p.z, y)) { fail('flying camera inside a building', p.x, p.z, `y ${y.toFixed(1)} speed ${(v * 60).toFixed(0)} m/s`); break; }
  }
  // climb 80 m, move over the nearest roof if there is one within 60 m, and come down: it must stop on the roof
  const top = y + 80;
  for (let k = 0; k < 40; k++) {
    const qx = p.x + (rnd() - 0.5) * 120, qz = p.z + (rnd() - 0.5) * 120, roof = statics.roofAt(qx, qz, top);
    if (roof === -Infinity) continue;
    let cy = top;
    for (let i = 0; i < 400 && cy > roof - 5; i++) { const py = cy; cy -= 0.5; const r2 = statics.roofAt(qx, qz, py); if (r2 > -Infinity && py >= r2 + FLY_R - 1e-3 && cy < r2 + FLY_R) { cy = r2 + FLY_R; break; } }
    if (cy < roof) fail('sank through a roof', qx, qz, `roof ${roof.toFixed(1)} y ${cy.toFixed(1)}`); else landed++;
    break;
  }
}
console.log(`walks: ${N - skipped} · ${steps} steps, ${hits} stopped by something · ${(walkMs / steps * 1000).toFixed(1)} µs per step`);
console.log(`flights: ${flown} steps · ${landed} roof landings`);
console.log(bad ? `FAILED: ${bad} problems` : 'OK: nothing went through a wall');
process.exit(bad ? 1 : 0);
