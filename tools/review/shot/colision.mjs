// Collisions in the running map (src/world/collision.js + src/debug/flycam.js): walk into the nearest facade, fly
// into a building, come down on a roof, and walk into a parked car. Each must stop the camera; a screenshot of
// where the walk ends is saved.
// usage: node colision.mjs [x z] [outdir]     (map served at http://127.0.0.1:8123, or at BASE=http://127.0.0.1:<port>)
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
const a = process.argv.slice(2);
const x = +(a[0] ?? -1690), z = +(a[1] ?? -2003), outDir = a[2] || '../tour/colision';
fs.mkdirSync(outDir, { recursive: true });
const W = 1280, H = 720;
const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, `--window-size=${W},${H}`] });
const page = await browser.newPage();
await page.setViewport({ width: W, height: H });
const log = [];
page.on('pageerror', (e) => log.push('[pageerror] ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') log.push('[error] ' + m.text().slice(0, 300)); });
await page.goto(`${process.env.BASE || 'http://127.0.0.1:8123'}/index.html?cam=${x},-1.84,${z},0,0&pr=1&nogate`, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 1000 });
await page.waitForFunction(() => { const g = window.__game; return g.buildings.idle(g.camera) & g.streets.idle(g.camera); }, { polling: 200, timeout: 600000 });

// helpers that live in the page
await page.evaluate(() => {
  const g = window.__game, fly = g.fly, st = g.statics, cam = g.camera;
  const T = window.__t = { out: [], crossed: 0, inside: 0 };
  T.ground = (x, z) => g.terrain.heightAt(x, z);
  // n frames of input; every frame is checked: the straight line of the move must not cross anything solid at the
  // camera's height, and the camera must not be inside a building
  T.run = (n, setup) => {
    setup();
    const p = cam.position;
    for (let i = 0; i < n; i++) {
      const px = p.x, pz = p.z, py = p.y;
      fly.update(1 / 60);
      if (!fly.collide) continue;
      const lo = fly.walk ? T.ground(px, pz) + 0.45 : Math.min(py, p.y) - 0.45, hi = fly.walk ? T.ground(px, pz) + 1.99 : Math.max(py, p.y) + 0.45;
      if (st.sweep(px, pz, p.x, p.z, lo, hi) < 1) T.crossed++;
      if (fly.walk ? st.roofAt(p.x, p.z, T.ground(p.x, p.z) + 1) > T.ground(p.x, p.z) + 1.5 : st.roofAt(p.x, p.z, p.y) > p.y) T.inside++;
    }
    fly.axis.x = fly.axis.y = fly.axis.z = 0; fly.run = false;
  };
  T.face = (dx, dz) => { fly.yaw = Math.atan2(-dx, -dz); fly.pitch = 0; };          // flycam forward = (-sin yaw, -cos yaw)
  T.check = (name, ok, info) => T.out.push({ name, ok: ok && !T.crossed && !T.inside, info: info + (T.crossed ? ` · CROSSED ${T.crossed}×` : '') + (T.inside ? ` · INSIDE ${T.inside} frames` : '') }) && (T.crossed = T.inside = 0);
  // the nearest long facade with a free approach: `dist` m in front of its middle, nothing else in between
  T.wall = (x, z, dist, minTall = 2.5) => {
    const S = st.seg, q = st.query(x, z, 120);
    let best = null;
    for (const i of q.seg) {
      const o = i * 8;
      if (S[o + 4] !== 0) continue;
      const ex = S[o + 2] - S[o], ez = S[o + 3] - S[o + 1], l = Math.hypot(ex, ez);
      if (l < 8) continue;
      const mx = (S[o] + S[o + 2]) / 2, mz = (S[o + 1] + S[o + 3]) / 2;
      for (const sgn of [1, -1]) {
        const nx = -ez / l * sgn, nz = ex / l * sgn, sx = mx + nx * dist, sz = mz + nz * dist, f = T.ground(sx, sz);
        if (S[o + 7] < f + minTall || S[o + 6] > f + 0.4) continue;
        if (st.roofAt(sx, sz, f + 1) > f + 1) continue;
        const t = st.sweep(sx, sz, mx - nx * 0.05, mz - nz * 0.05, f + 0.45, f + 2) * (dist + 0.05);
        if (Math.abs(t - dist) > 0.03 || st.pushOut({ x: sx, z: sz }, 0.5, f + 0.45, f + 2)) continue;
        const d = Math.hypot(mx - x, mz - z);
        if (!best || d < best.d) best = { d, mx, mz, nx, nz, sx, sz, top: S[o + 7], f };
      }
    }
    return best;
  };
  T.toWall = (w, p) => (p.x - w.mx) * w.nx + (p.z - w.mz) * w.nz;      // distance from the wall plane, on its free side
});

const res = await page.evaluate(() => {
  const g = window.__game, fly = g.fly, cam = g.camera, T = window.__t, p = cam.position;
  const w = T.w = T.wall(p.x, p.z, 4);
  if (!w) { T.out.push({ name: 'walk into a facade', ok: false, info: 'no facade with a free approach within 120 m' }); return T.out; }
  // 1. running straight into the facade from 4 m
  fly.walk = true; p.set(w.sx, w.f + 1.84, w.sz); T.face(-w.nx, -w.nz);
  T.run(120, () => { fly.axis.y = 1; fly.run = true; });
  T.check('walk into a facade', Math.abs(T.toWall(w, p) - 0.35) < 0.03 && fly.hit, `stopped ${T.toWall(w, p).toFixed(3)} m from it (radius 0.35)`);
  return [];
});
await page.evaluate(() => new Promise((r) => { let k = 0; const f = () => (++k >= 30 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }));
await page.screenshot({ path: `${outDir}/contra_la_pared.jpg`, type: 'jpeg', quality: 85 });

const res2 = await page.evaluate(() => {
  const g = window.__game, fly = g.fly, st = g.statics, cam = g.camera, T = window.__t, p = cam.position, w = T.w;
  if (!w) return T.out;
  // 2. sliding: walking at 45° to that wall moves along it
  { const x1 = p.x, z1 = p.z; fly.yaw += Math.PI / 4;
    T.run(240, () => { fly.axis.y = 1; });
    T.check('slide along the facade', Math.hypot(p.x - x1, p.z - z1) > 1.5 && T.toWall(w, p) > 0.3, `moved ${Math.hypot(p.x - x1, p.z - z1).toFixed(2)} m along it in 4 s at 45°, ${T.toWall(w, p).toFixed(2)} m from it`); }
  // 3. flying into a facade from 25 m, slow and fast (a fast move is longer than the wall is thick: swept)
  fly.walk = false;
  const w2 = T.wall(p.x, p.z, 25, 6);
  for (const speed of [40, 1000]) {
    if (!w2) { T.out.push({ name: `fly into a facade at ${speed} m/s`, ok: false, info: 'no facade with 25 m free in front' }); continue; }
    p.set(w2.sx, Math.max(w2.f + 1.9, Math.min(w2.top - 1.5, w2.f + 4)), w2.sz); T.face(-w2.nx, -w2.nz); fly.speed = speed;
    T.run(Math.ceil(60 / speed * 60) + 20, () => { fly.axis.y = 1; });
    T.check(`fly into a facade at ${speed} m/s`, Math.abs(T.toWall(w2, p) - 0.46) < 0.04 && fly.hit, `stopped ${T.toWall(w2, p).toFixed(3)} m from it (radius 0.45)`);
  }
  // 4. over that building and down: lands on the roof
  if (w2) {
    const tx = w2.mx - w2.nx * 2, tz = w2.mz - w2.nz * 2, roof = st.roofAt(tx, tz);
    p.set(tx, roof + 25, tz); fly.speed = 40;
    T.run(300, () => { fly.axis.z = -1; });
    T.check('come down on a roof', Math.abs(p.y - (roof + 0.45)) < 0.02, `roof at ${roof.toFixed(2)}, camera at ${p.y.toFixed(2)}`);
  }
  // 5. walking into the side of the nearest parked car with a free approach
  { const B = st.box; let best = null;
    for (let i = 0; i < st.nBox; i++) {
      const o = i * 9; if (B[o + 6] !== 0) continue;
      const d = Math.hypot(B[o] - w.sx, B[o + 1] - w.sz); if (d > 200 || (best && d > best.d)) continue;
      for (const sgn of [1, -1]) {
        const nx = -B[o + 3] * sgn, nz = B[o + 2] * sgn, sx = B[o] + nx * 4, sz = B[o + 1] + nz * 4, f = T.ground(sx, sz);
        if (st.roofAt(sx, sz, f + 1) > f + 1 || st.pushOut({ x: sx, z: sz }, 0.5, f + 0.45, f + 2)) continue;
        if (Math.abs(st.sweep(sx, sz, B[o], B[o + 1], f + 0.45, f + 2) * 4 - (4 - B[o + 5])) > 0.03) continue;
        best = { d, o, nx, nz, sx, sz, f }; break;
      }
    }
    if (!best) T.out.push({ name: 'walk into a parked car', ok: false, info: 'no parked car with a free side within 200 m' });
    else {
      fly.walk = true; p.set(best.sx, best.f + 1.84, best.sz); T.face(-best.nx, -best.nz);
      T.run(120, () => { fly.axis.y = 1; fly.run = true; });
      const d = (p.x - B[best.o]) * best.nx + (p.z - B[best.o + 1]) * best.nz;
      T.check('walk into a parked car', Math.abs(d - (B[best.o + 5] + 0.35)) < 0.03 && fly.hit, `stopped ${(d - B[best.o + 5]).toFixed(3)} m from its side`);
      // 6. with collisions off (?col=0) the camera goes through it
      p.set(best.sx, best.f + 1.84, best.sz); fly.collide = false;
      T.run(120, () => { fly.axis.y = 1; fly.run = true; }); fly.collide = true;
      const d2 = (p.x - B[best.o]) * best.nx + (p.z - B[best.o + 1]) * best.nz;
      T.check('collide = false goes through', d2 < -3, `ended ${(-d2).toFixed(1)} m past the car`);
    } }
  return T.out;
});
let bad = 0;
for (const r of [...res, ...res2]) { console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}: ${r.info}`); if (!r.ok) bad++; }
for (const l of log) console.log(l);
await browser.close();
console.log(bad || log.length ? `FAILED (${bad} checks, ${log.length} page errors)` : 'OK');
process.exit(bad || log.length ? 1 : 0);
