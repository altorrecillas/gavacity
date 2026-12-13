// End-to-end check of the loading screen: it waits at "press any key", the key that starts does not reach the
// game (G would switch to walking), the screen goes and frees its images and its background, nothing errors;
// the review harness (?cam=) never sees the gate; the plain-image fallback (?nogl) works the same.
//   node shot/loading_flow.mjs        (GL=gpu to have the background in its worker)
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS] });
let bad = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) bad++; };

async function run(name, query, { gate = true, touch = false } = {}) {
  console.log(`-- ${name}`);
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  await page.setViewport(touch ? { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { width: 1280, height: 720 });
  const workers = new Set();
  page.on('workercreated', w => { if (/loadingGL/.test(w.url())) workers.add(w); });
  page.on('workerdestroyed', w => workers.delete(w));
  const t0 = Date.now();
  await page.goto(`http://127.0.0.1:8123/index.html?${query}&n=${Date.now()}`, { waitUntil: 'load', timeout: 120000 });
  const st = () => page.evaluate(() => {
    const r = document.getElementById('loading');
    return { cls: r.className, bg: r.dataset.bg, display: getComputedStyle(r).display, walk: window.__game ? window.__game.fly.walk : null,
      imgs: [...r.querySelectorAll('.ld-shot')].filter(i => i.getAttribute('src')).length, covers: window.__loadingCovers };
  });
  if (gate) {
    await page.waitForFunction(() => document.getElementById('loading').classList.contains('ready'), { timeout: 120000, polling: 200 });
    console.log(`     ready at ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    let s = await st();
    ok(/\bgo\b/.test(s.cls), `title came in (${s.cls}), background ${s.bg}`);
    await sleep(2500);
    s = await st();
    ok(!/hidden|leaving/.test(s.cls) && s.display !== 'none', 'waits at "press any key"');
    if (touch) await page.touchscreen.tap(195, 600); else await page.keyboard.press('g');
    await sleep(300);
    s = await st();
    ok(/leaving/.test(s.cls) && s.covers === false, 'the key/tap starts the exit');
    ok(s.walk === false, 'the key that starts did not reach the game (still flying)');
  }
  await page.waitForFunction(() => getComputedStyle(document.getElementById('loading')).display === 'none', { timeout: 120000, polling: 200 });
  const s = await st();
  ok(s.imgs === 0, `images freed (${s.imgs} left)`);
  await sleep(500);
  ok(workers.size === 0, `background worker closed (${workers.size} left)`);
  if (!gate) ok(s.covers === false, 'harness: the game draws every frame');
  const fps = await page.evaluate(() => new Promise(r => { let n = 0; const a = performance.now(); const f = () => ++n < 60 ? requestAnimationFrame(f) : r(+(n / ((performance.now() - a) / 1000)).toFixed(1)); requestAnimationFrame(f); }));
  console.log(`     game at ${fps} fps afterwards`);
  ok(errors.length === 0, `no errors${errors.length ? ': ' + [...new Set(errors)].join(' | ') : ''}`);
  await page.close();
}

await run('desktop, live background', '');
await run('phone, tap to start', '', { touch: true });
await run('plain images (?nogl)', 'nogl');
await run('review harness (?cam=)', 'cam=-900,-300,170,330,82', { gate: false });
await browser.close();
console.log(bad ? `${bad} FAILED` : 'all ok');
process.exit(bad ? 1 : 0);
