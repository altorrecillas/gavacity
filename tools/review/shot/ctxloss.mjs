// WebGL context loss mid-game: render a pose, lose the context (WEBGL_lose_context), restore it, let the world
// rebuild and render the same pose again. The two frames should match (mean abs difference printed) and the
// console should show no GL errors.
// usage: node ctxloss.mjs <x> <z> <heading deg> <outdir>   (game served at http://127.0.0.1:8123)
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
const [x, z, h, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const W = 960, H = 600;
const url = `http://127.0.0.1:8123/index.html?cam=${x},-2.5,${z},${-h * Math.PI / 180},0&pr=1`;
const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, `--window-size=${W},${H}`] });
const page = await browser.newPage();
await page.setViewport({ width: W, height: H });
const log = [];
page.on('pageerror', e => log.push('[pageerror] ' + e.message));
page.on('console', m => log.push(`[${m.type()}] ${m.text().slice(0, 300)}`));
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 2000 });
const settle = async () => {
  await page.waitForFunction(() => { const g = window.__game; return g.buildings.idle(g.camera) & g.streets.idle(g.camera); }, { polling: 200, timeout: 600000 });
  await page.evaluate(() => new Promise(r => { let k = 0; const f = () => (++k >= 40) ? r() : requestAnimationFrame(f); requestAnimationFrame(f); }));
  // the ortho tiles stream in asynchronously
  await new Promise(r => setTimeout(r, 3000));
  await page.evaluate(() => new Promise(r => { let k = 0; const f = () => (++k >= 20) ? r() : requestAnimationFrame(f); requestAnimationFrame(f); }));
};
const grab = () => page.evaluate(() => new Promise(r => { window.__grabbed = null; window.__grab = true; const w = () => window.__grabbed ? r(window.__grabbed) : setTimeout(w, 50); w(); }));
await settle();
const a = await grab();
fs.writeFileSync(`${outDir}/before.jpg`, Buffer.from(a.split(',')[1], 'base64'));
const mark = log.length;
await page.evaluate(() => new Promise(r => {
  const ext = window.__game.renderer.getContext().getExtension('WEBGL_lose_context');
  ext.loseContext();
  setTimeout(() => { ext.restoreContext(); setTimeout(r, 500); }, 1500);
}));
await settle();
const b = await grab();
fs.writeFileSync(`${outDir}/after.jpg`, Buffer.from(b.split(',')[1], 'base64'));
const diff = await page.evaluate(async (a, b) => {
  const load = (s) => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = s; });
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  const c = document.createElement('canvas'); c.width = ia.width; c.height = ia.height;
  const g = c.getContext('2d');
  g.drawImage(ia, 0, 0); const da = g.getImageData(0, 0, c.width, c.height).data;
  g.drawImage(ib, 0, 0); const db = g.getImageData(0, 0, c.width, c.height).data;
  let s = 0; for (let i = 0; i < da.length; i += 4) s += Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]);
  return s / (da.length / 4) / 3;
}, a, b);
console.log('after the loss:'); for (const l of log.slice(mark)) console.log('  ' + l);
console.log('mean abs difference before/after (0-255):', diff.toFixed(2));
await browser.close();
