// streaming stress test: fly a straight line at speed (m/s) for T seconds, report frame-time percentiles,
// chunk counts and how far behind the street streaming fell. usage: node flight.mjs [speed=80] [T=15] [alt=3]
// PORT=8151: another server (default 8123) · EXTRA="&q=low": more URL parameters
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
const [speed = '80', T = '15', alt = '3'] = process.argv.slice(2);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, '--window-size=1280,720', '--disable-gpu-vsync', '--disable-frame-rate-limit'] });
const page = await browser.newPage(); await page.setViewport({ width: 1280, height: 720 });
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
await page.goto(`http://127.0.0.1:${process.env.PORT || 8123}/index.html?cam=-2200,-2.5,-2600,-0.6,0&fov=70&pr=1&fps=0${process.env.EXTRA || ''}`, { waitUntil: 'load', timeout: 180000 });
await page.waitForFunction('window.__ready === true', { timeout: 240000, polling: 500 });
const r = await page.evaluate(async (speed, T, alt) => {
  const g = window.__game, dir = [0.55, 0.835];
  const x0 = g.camera.position.x, z0 = g.camera.position.z, dts = []; let maxQ = 0, missing = 0, samples = 0;
  const t0 = performance.now(); let last = t0;
  while (performance.now() - t0 < T * 1000) {
    await new Promise((r) => requestAnimationFrame(r));
    const now = performance.now(); dts.push(now - last); last = now;
    const s = (now - t0) / 1000 * speed, x = x0 + dir[0] * s, z = z0 + dir[1] * s;
    g.fly.set(x, g.terrain.heightAt(x, z) + alt, z, Math.atan2(-dir[0], -dir[1]), 0);
    maxQ = Math.max(maxQ, g.streets.queue.length + g.streets.pend.size);
    // street chunks that should exist within 250 m of the camera but are not built yet
    if (dts.length % 10 === 0) { samples++; const c = g.streets.sw.meta.chunk; for (let id = 0; id < c.nx * c.nz; id++) if (g.streets._dist(id, x, z) < 250 && !g.streets.chunks.has(id)) missing++; }
  }
  dts.sort((a, b) => a - b); const q = (p) => +dts[Math.floor(p * (dts.length - 1))].toFixed(1);
  return { frames: dts.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1), streetChunks: g.streets.chunks.size, buildingDetail: [...g.buildings.chunks.values()].filter((e) => e.detailBuilt).length,
    maxStreetQueue: maxQ, missingNear250mPerSample: +(missing / Math.max(samples, 1)).toFixed(2), heapMB: Math.round(performance.memory.usedJSHeapSize / 1e6) };
}, +speed, +T, +alt);
console.log(JSON.stringify({ speed: +speed, ...r, errors: errs.slice(0, 3) }));
await browser.close();
