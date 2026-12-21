// The 60 fps cap of phones and tablets (src/core/frameCap.js), in a real browser. A headless Chromium has no real screen: with vsync off it
// calls requestAnimationFrame only when the last frame changed something, so it cannot stand for a 120 Hz phone.
// So the page gets a fake screen: requestAnimationFrame replaced, before any script runs, by one that fires every
// 1000/HZ ms with the vsync time as its timestamp (a late tick gets the last vsync, as a real screen does).
// Counted over a few seconds: the requestAnimationFrame calls and the frames the map really draws (fly.update runs
// once per frame drawn).
//   PORT=8151 node fpscap.mjs ["&q=low"] [seconds=6]
// Cases, as a phone (an Android user agent): 60, 90, 120 and 144 Hz (60 must lose no frame, the rest must draw 60),
// 120 Hz with ?fps=30, and the real browser with no vsync and ?fps=0 (no cap: over 60). As a computer: 120 Hz with no
// cap (well over 60, or the machine is too slow for the test to mean much) and with ?fps=60.
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
const [extra = '&q=low', secs = '6'] = process.argv.slice(2);
const port = process.env.PORT || 8123;
const PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, '--window-size=1280,720', '--disable-gpu-vsync', '--disable-frame-rate-limit'] });
function fakeScreen(hz) {
  const period = 1000 / hz, t0 = performance.now();
  let q = [], ids = 0, timer = 0, lastK = -1;
  const vsync = () => Math.floor((performance.now() - t0) / period);
  const wait = (k) => { timer = setTimeout(tick, Math.max(1, Math.ceil(t0 + k * period - performance.now()))); };
  const tick = () => {
    timer = 0;
    const k = vsync();
    if (k <= lastK) { wait(lastK + 1); return; }      // (a timer that fired a hair early: still the same vsync)
    lastK = k;
    const ts = t0 + k * period, run = q;
    q = [];
    for (const [, cb] of run) { try { cb(ts); } catch (e) { setTimeout(() => { throw e; }); } }
  };
  window.requestAnimationFrame = (cb) => { q.push([++ids, cb]); if (!timer) wait(Math.max(lastK, vsync()) + 1); return ids; };
  window.cancelAnimationFrame = (id) => { q = q.filter((e) => e[0] !== id); };
}
let bad = 0;
for (const [name, phone, hz, q, lo, hi] of [
  ['móvil 60 Hz', 1, 60, '', 57, 61], ['móvil 90 Hz', 1, 90, '', 57, 61], ['móvil 120 Hz', 1, 120, '', 57, 61], ['móvil 144 Hz', 1, 144, '', 56, 61],
  ['móvil 120 Hz fps=30', 1, 120, '&fps=30', 28.5, 31], ['móvil sin vsync fps=0', 1, 0, '&fps=0', 61, Infinity],
  ['ordenador 120 Hz', 0, 120, '', 75, Infinity], ['ordenador 120 Hz fps=60', 0, 120, '&fps=60', 57, 61]]) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  if (phone) await page.setUserAgent(PHONE);
  if (hz) await page.evaluateOnNewDocument(fakeScreen, hz);
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/index.html?cam=-940,19.5,-1670,0,0.17&pr=1${extra}${q}`, { waitUntil: 'load', timeout: 180000 });
  await page.waitForFunction('window.__ready === true', { timeout: 300000, polling: 1000 });
  await new Promise((r) => setTimeout(r, 2000));
  const r = await page.evaluate((secs) => new Promise((res) => {
    const g = window.__game, f = g.fly.update.bind(g.fly);
    let drawn = 0, calls = 0, last = 0, on = true;
    const gaps = [];
    g.fly.update = (dt) => { drawn++; const t = performance.now(); if (last) gaps.push(t - last); last = t; return f(dt); };
    const raf = () => { calls++; if (on) requestAnimationFrame(raf); }; requestAnimationFrame(raf);
    setTimeout(() => {
      on = false; g.fly.update = f; gaps.sort((a, b) => a - b);
      res({ drawn: drawn / secs, calls: calls / secs, p05: gaps[Math.floor(gaps.length * 0.05)], p50: gaps[gaps.length >> 1], p95: gaps[Math.floor(gaps.length * 0.95)] });
    }, secs * 1000);
  }), +secs);
  const ok = r.drawn >= lo && r.drawn <= hi && !errs.length;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'MAL '} ${name.padEnd(23)} dibuja ${r.drawn.toFixed(1)} fps · requestAnimationFrame ${r.calls.toFixed(0)}/s · entre fotogramas p5 ${r.p05.toFixed(1)} p50 ${r.p50.toFixed(1)} p95 ${r.p95.toFixed(1)} ms${errs.length ? ' · errores: ' + errs.slice(0, 2).join(' | ') : ''}`);
  await page.close();
}
await browser.close();
process.exit(bad ? 1 : 0);
