// Game renders of many Street View poses in one page load.
// usage: node tour.mjs <poses.json> <outdir>   poses: [{id, x, z, h, t, fov, sun?}] (h heading deg, t tilt deg, fov horizontal deg)
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
const [posesPath, outDir] = process.argv.slice(2);
const poses = JSON.parse(fs.readFileSync(posesPath, 'utf8')).filter(p => process.env.FORCE || !fs.existsSync(`${outDir}/${p.id}.jpg`));
fs.mkdirSync(outDir, { recursive: true });
if (!poses.length) { console.log('nothing to do'); process.exit(0); }
const W = +(process.env.W || 800), H = +(process.env.H || 500);
const vfov = (f) => 2 * Math.atan(Math.tan(f * Math.PI / 360) / (W / H)) * 180 / Math.PI;
const p0 = poses[0];
const url = `http://127.0.0.1:8123/index.html?cam=${p0.x},-2.5,${p0.z},${-p0.h * Math.PI / 180},0&pr=1&fov=${vfov(p0.fov || 80).toFixed(1)}${process.env.EXTRA || ""}`;
const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, `--window-size=${W},${H}`] });
const page = await browser.newPage();
await page.setViewport({ width: W, height: H });
page.on('pageerror', e => console.log('[pageerror]', e.message));
page.on('console', m => { if (m.type() === 'error' || (process.env.WARN && m.type() === 'warning')) console.log('[console.error]', m.text().slice(0, 2500)); });   // shader compile errors
const t0 = Date.now();
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 2000 });
await page.evaluate(() => { const d = document.getElementById('debug'); if (d) d.style.display = 'none'; });
// JS='code using g' runs once after load (experiments: tweak materials, freeze uniforms, …)
if (process.env.JS) await page.evaluate((js) => (new Function('g', js))(window.__game), process.env.JS);
console.log('loaded', ((Date.now() - t0) / 1000).toFixed(0) + 's');
for (const p of poses) {
  const t1 = Date.now();
  await page.evaluate((p, vf) => {
    const g = window.__game;
    const y = g.terrain.heightAt(p.x, p.z) + (p.camh || 2.5);
    g.fly.set(p.x, y, p.z, -p.h * Math.PI / 180, ((p.t ?? 90) - 90) * Math.PI / 180);
    g.camera.fov = vf; g.camera.updateProjectionMatrix();
    const sun = p.sun || [38, 215];
    if (!g.__sun || g.__sun[0] !== sun[0] || g.__sun[1] !== sun[1]) { g.atmo.setSun(sun[0], sun[1]); g.__sun = sun; }   // re-filters the sky env map: only when it changes
    g.autoExp.frame = 0; g.autoExp.every = 1;
  }, p, vfov(p.fov || 80));
  await page.waitForFunction(() => { const g = window.__game; return (!g.buildings.idle || g.buildings.idle(g.camera)) & (!g.streets.idle || g.streets.idle(g.camera)); }, { polling: 100, timeout: 300000 });   // streaming settles around the new camera
  const t2 = Date.now();
  // let the exposure converge and streaming settle: a fixed number of rendered frames
  await page.evaluate((n) => new Promise(r => { let k = 0; const f = () => (++k >= n) ? r() : requestAnimationFrame(f); requestAnimationFrame(f); }), +(process.env.FRAMES || 1));
  const t3 = Date.now();
  // the next rendered frame is grabbed by the game loop itself
  const data = await page.evaluate(() => new Promise(r => { window.__grabbed = null; window.__grab = true; const w = () => window.__grabbed ? r(window.__grabbed) : setTimeout(w, 50); w(); }));
  fs.writeFileSync(`${outDir}/${p.id}.jpg`, Buffer.from(data.split(',')[1], 'base64'));
  // AE=1: also log the auto exposure state (scale is clamped to [min, max]: a pinned scale no longer follows the target)
  const ae = process.env.AE ? await page.evaluate(() => { const a = window.__game.autoExp; return ` ae scale ${a.scale.toFixed(3)} measured ${a.measured.toFixed(3)}`; }) : '';
  console.log(p.id, 'pose', ((t2 - t1) / 1000).toFixed(1), 'frames', ((t3 - t2) / 1000).toFixed(1), 'shot', ((Date.now() - t3) / 1000).toFixed(1) + ae);
}
await browser.close();
