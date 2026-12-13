// Performance of the loading screen's live background (src/ui/loadingGL.js) on a desktop and a phone.
//   node shot/loading_perf.mjs [seconds = 12]
// Env: ONLY=desktop|phone|tablet, BGONLY=1 blocks the game (src/main.js) to time the background alone,
//      GL=gpu runs the background in its worker (headless Vulkan has no WebGL2 in workers; it then draws on the
//      main thread, which is the browser's fallback path), Q= extra URL flags (nogl, glmain...).
// Prints which path drew it (worker / main / css), the background's own frame rate and canvas size (?glstats),
// the GPU time of one background frame (20 draws timed), the page's frame rate and worst frame, the load time and console errors.
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';

const secs = +(process.argv[2] || 12);
const SIZES = [
  { id: 'desktop', w: 1920, h: 1080, dpr: 1, mobile: false },
  { id: 'phone', w: 390, h: 844, dpr: 3, mobile: true },
  { id: 'tablet', w: 1180, h: 820, dpr: 2, mobile: true },
].filter(s => !process.env.ONLY || process.env.ONLY.split(',').includes(s.id));

const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS] });
for (const s of SIZES) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text().slice(0, 200)); });
  await page.setViewport({ width: s.w, height: s.h, deviceScaleFactor: s.dpr, isMobile: s.mobile, hasTouch: s.mobile });
  if (process.env.BGONLY) {
    await page.setRequestInterception(true);
    page.on('request', r => /src\/main\.js/.test(r.url()) ? r.abort() : r.continue());
  }
  const t0 = Date.now();
  await page.goto(`http://127.0.0.1:8123/index.html?holdload&glstats&${process.env.Q || ''}&n=${Date.now()}`, { waitUntil: 'load', timeout: 120000 });
  const sample = () => page.evaluate(() => new Promise(r => {
    let n = 0, worst = 0, last = performance.now(); const a = last;
    const f = (t) => { worst = Math.max(worst, t - last); last = t; if (++n < 90) requestAnimationFrame(f); else r({ fps: +(n / ((t - a) / 1000)).toFixed(1), worst: +worst.toFixed(0) }); };
    requestAnimationFrame(f);
  }));
  await new Promise(r => setTimeout(r, 2500));
  const during = await sample();
  let readyAt = null;
  const end = Date.now() + secs * 1000;
  while (Date.now() < end) {
    if (!readyAt && await page.evaluate(() => document.getElementById('loading').classList.contains('ready'))) readyAt = (Date.now() - t0) / 1000;
    await new Promise(r => setTimeout(r, 250));
  }
  const after = await sample();
  const info = await page.evaluate(() => { const d = document.getElementById('loading').dataset; return { bg: d.bg || '?', glfps: d.glfps || '-', ms: d.glms || '-', coarse: matchMedia('(pointer: coarse)').matches }; });
  console.log(`${s.id.padEnd(8)}${info.coarse ? ' touch' : ''} bg ${info.bg.padEnd(6)} gl ${info.glfps.padEnd(16)} gpu ${info.ms} ms/frame  page during load ${during.fps} fps (worst ${during.worst} ms), at the end ${after.fps} fps (worst ${after.worst} ms)  ready ${readyAt ? readyAt.toFixed(1) + ' s' : '-'}`);
  for (const e of [...new Set(errors)]) console.log('   ', e);
  await page.close();
}
await browser.close();
