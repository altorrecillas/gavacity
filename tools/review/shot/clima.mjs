// Weather / night review renders of the map (src/world/weather.js): one page load, then for every pose and every
// weather state a screenshot plus what the frame costs (GPU-paced frame time over a few seconds, draw calls).
//   node clima.mjs <outdir> [poses=A,B,C,D,E] [states=day,night,rain,nightrain] [w=1280] [h=720]
//   BASE=http://127.0.0.1:8151/  Q=high  EXTRA=&ae=0 (more URL parameters)  MOVIL=1 (844x390 x3, touch, medium)
// States: day (as shipped), night, rain, nightrain, dusk; or name:night=0.5/rain=1/wet=1/lightning=0 for any mix.
// Prints one line per shot: name, ms per frame (median of ~90 frames), draw calls, triangles.
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
import path from 'path';

const [outDir = 'clima_out', poseArg = 'A,B,C,D,E', stateArg = 'day,night,rain,nightrain', w = '1280', h = '720'] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
// x, y (negative = metres above the terrain), z, yaw, pitch
const POSES = {
  A: [-1560, -1.6, -2255, 1.389, -0.04],      // Riera de Sant Llorenç, start of the Can Tintorer sprint
  B: [-1030, -1.6, -1318, 1.58, -0.03],       // Rambla de Maria Casas
  C: [-1610, -1.6, -1094, 0.707, -0.04],      // Avinguda de Joan Carles I
  D: [-1540, 60, -1500, 0.6, -0.25],          // aerial over the town (default camera)
  E: [-540, -1.6, -680, -2.62, -0.03],        // Avinguda del Mar towards the beach
  F: [-1300, 140, -1100, 2.3, -0.32],         // high aerial
};
const STATES = {
  day: { night: 0, rain: 0, wet: 0 },
  night: { night: 1, rain: 0, wet: 0 },
  rain: { night: 0, rain: 1, wet: 1 },
  nightrain: { night: 1, rain: 1, wet: 1 },
  dusk: { night: 0.5, rain: 0, wet: 0 },
  wet: { night: 0, rain: 0, wet: 1 },
};
const parseState = (s) => {
  const [name, spec] = s.split(':');
  if (!spec) return { name, st: STATES[name] };
  const st = {};
  for (const kv of spec.split('/')) { const [k, v] = kv.split('='); st[k] = +v; }
  return { name, st };
};
const poses = poseArg.split(',').filter((p) => POSES[p]);
const states = stateArg.split(',').map(parseState).filter((s) => s.st);
const MOVIL = !!process.env.MOVIL;
const vp = MOVIL ? { width: 844, height: 390, deviceScaleFactor: 3, hasTouch: true, isMobile: true } : { width: +w, height: +h };
const q = process.env.Q || (MOVIL ? 'medium' : 'high');
const url = `${process.env.BASE || 'http://127.0.0.1:8151/'}?q=${q}${MOVIL ? '' : '&pr=1'}&cam=${POSES[poses[0]].join(',')}${process.env.EXTRA || ''}`;

const browser = await puppeteer.launch({ protocolTimeout: 1800000, executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, `--window-size=${vp.width},${vp.height}`] });
const page = await browser.newPage();
await page.setViewport(vp);
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
const t0 = Date.now();
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
try { await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 1000 }); } catch (e) { logs.push('[clima] ready timeout'); }
console.log('loaded', ((Date.now() - t0) / 1000).toFixed(0) + 's', url);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (const pn of poses) {
  for (const { name, st } of states) {
    await page.evaluate((P, st) => {
      const g = window.__game;
      g.fly.set(P[0], P[1] < 0 ? g.terrain.heightAt(P[0], P[2]) - P[1] : P[1], P[2], P[3], P[4]);
      if (g.weather) g.weather.set({ ...st, instant: true });
    }, POSES[pn], st);
    await page.waitForFunction(() => { const g = window.__game; return g.buildings.idle(g.camera) && g.streets.idle(g.camera); }, { timeout: 300000, polling: 300 }).catch(() => logs.push('idle timeout ' + pn));
    await wait(+(process.env.SETTLE || 3500));          // auto exposure settles, lightning flashes skipped
    // GPU cost: the frame drawn again 24 times, each finished with a 1-pixel read-back (the CPU waits for the GPU),
    // between animation frames so the page's own loop keeps running; median of those
    const m = await page.evaluate(() => new Promise((res) => {
      const g = window.__game, gl = g.renderer.getContext(), px = new Uint8Array(4), d = [];
      let n = 0;
      const step = () => {
        const t = performance.now();
        if (!g.ssao.render()) g.renderer.render(g.scene, g.camera);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        d.push(performance.now() - t);
        const r = g.renderer.info.render;
        if (++n < 24) requestAnimationFrame(step);
        else { d.sort((a, b) => a - b); res({ ms: d[d.length >> 1], p90: d[Math.floor(d.length * 0.9)], calls: r.calls, tris: r.triangles, exp: g.renderer.toneMappingExposure }); }
      };
      requestAnimationFrame(step);
    }));
    const file = path.join(outDir, `${pn}_${name}.png`);
    await page.screenshot({ path: file });
    console.log(`${pn}_${name}\t${m.ms.toFixed(2)} ms (p90 ${m.p90.toFixed(2)})\t${m.calls} calls\t${(m.tris / 1e6).toFixed(2)} M tris\texp ${m.exp.toFixed(2)}`);
  }
}
console.log(logs.filter((l) => !/GPU stall|Automatic fallback|WebGL-/.test(l)).slice(0, 30).join('\n'));
await browser.close();
