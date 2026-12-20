// Screenshots of the loading screen (index.html #loading) at several screen sizes, held on screen with
// ?holdload. Progress can be frozen at a value to see the screen mid-load.
//   node shot/loading_shots.mjs tour/loading [wait seconds = 7] [progress 0..1 = 0.62; -1 = leave it, ready at the end]
// -> <out>/<size>.jpg for a desktop, a laptop, a phone in portrait and in landscape, and a tablet.
//   PORT=8151: another server (default 8123)
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';

const outDir = process.argv[2] || 'tour/loading';
const wait = +(process.argv[3] || 7) * 1000;
const prog = process.argv[4] !== undefined ? +process.argv[4] : 0.62;
fs.mkdirSync(outDir, { recursive: true });
const SIZES = [
  { id: 'desktop_1920x1080', width: 1920, height: 1080, deviceScaleFactor: 1 },
  { id: 'laptop_1366x768', width: 1366, height: 768, deviceScaleFactor: 1 },
  { id: 'movil_390x844', width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  { id: 'movil_horizontal_844x390', width: 844, height: 390, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  { id: 'tablet_820x1180', width: 820, height: 1180, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
];
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS] });
for (const s of SIZES.filter(s => !only || only.includes(s.id))) {
  const page = await browser.newPage();
  await page.setViewport(s);
  page.on('console', m => { if (m.type() === 'error') console.log('[console.error]', s.id, m.text().slice(0, 300)); });
  page.on('pageerror', e => console.log('[pageerror]', s.id, e.message));
  await page.goto(`http://127.0.0.1:${process.env.PORT || 8123}/index.html?holdload&nocache=${Date.now()}`, { waitUntil: 'load', timeout: 120000 });
  if (prog >= 0) {
    // freeze the progress at a mid-load value (main.js keeps reporting; this wins every 50 ms)
    await page.evaluate((p) => {
      setInterval(() => {
        const $ = (id) => document.getElementById(id);
        $('loadbar').style.transform = `scaleX(${p})`; $('loadpct').textContent = Math.round(p * 100);
        $('loadstage').textContent = 'Construyendo la ciudad'; $('loadtext').textContent = `${Math.round(514 * (p - 0.3) / 0.7)} de 514 manzanas`;
        $('loading').classList.remove('ready');
      }, 50);
    }, prog);
  }
  await new Promise(r => setTimeout(r, wait));
  await page.screenshot({ path: `${outDir}/${s.id}.jpg`, type: 'jpeg', quality: 90 });
  console.log(s.id);
  await page.close();
}
await browser.close();
