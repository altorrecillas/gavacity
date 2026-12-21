// frame-time probe: node perf.mjs poses.json id [dy] — uncapped rAF, reports fps, CPU ms of the frame loop, GPU-bound estimate, draw calls
// PORT=8151: another server (default 8123)
import puppeteer from 'puppeteer-core';
import fs from 'fs';
import { GL_ARGS } from './gl.mjs';
const [pf, id, dy = '0'] = process.argv.slice(2);
const p = JSON.parse(fs.readFileSync(pf)).find((q) => q.id === id);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, '--window-size=1920,1080', '--disable-gpu-vsync', '--disable-frame-rate-limit'] });
const page = await browser.newPage(); await page.setViewport({ width: 1920, height: 1080 });
await page.goto(`http://127.0.0.1:${process.env.PORT || 8123}/index.html?cam=${p.x},-2.5,${p.z},${-p.h * Math.PI / 180},0&fov=70&pr=1&fps=0${process.env.EXTRA || ''}`, { waitUntil: 'load', timeout: 180000 });
await page.waitForFunction('window.__ready === true', { timeout: 180000, polling: 500 });
const r = await page.evaluate(async (dy) => {
  const g = window.__game, c = g.camera, R = g.renderer;
  if (dy) g.fly.set(c.position.x, c.position.y + dy, c.position.z, g.fly.yaw, -0.35);
  for (let i = 0; g.buildings.idle && i < 600 && !(g.buildings.idle(g.camera) & g.streets.idle(g.camera)); i++) await new Promise((r) => setTimeout(r, 100));   // streaming settles
  for (let i = 0; i < 60; i++) await new Promise((r) => requestAnimationFrame(r));
  // CPU time spent inside renderer.render (scene traversal + GL command submission)
  let cpu = 0, n = 0; const orig = R.render.bind(R);
  R.render = (s, cam) => { const t = performance.now(); orig(s, cam); cpu += performance.now() - t; n++; };
  const t0 = performance.now(); let frames = 0;
  while (performance.now() - t0 < 4000) { await new Promise((r) => requestAnimationFrame(r)); frames++; }
  const dt = performance.now() - t0;
  // GPU-bound estimate: one render followed by a blocking readback
  const gl = R.getContext(); const px = new Uint8Array(4); let gpu = 0;
  for (let i = 0; i < 20; i++) { const t = performance.now(); orig(g.scene, c); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); gpu += performance.now() - t; }
  R.render = orig;
  const info = R.info;
  return { fps: +(frames / dt * 1000).toFixed(1), frameMs: +(dt / frames).toFixed(2), renderCpuMsPerCall: +(cpu / Math.max(n, 1)).toFixed(2), renderCallsPerFrame: +(n / frames).toFixed(2),
    renderPlusFinishMs: +(gpu / 20).toFixed(2), calls: info.render.calls, trisM: +(info.render.triangles / 1e6).toFixed(2), geoms: info.memory.geometries, textures: info.memory.textures,
    heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null };
}, +dy);
console.log(id, 'dy', dy, JSON.stringify(r));
await browser.close();
