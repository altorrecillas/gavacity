// Weather debugging: one page load, then a list of steps, each a piece of JS run in the page (with g = __game)
// followed by a screenshot and whatever the step returns printed.
//   node wxdbg.mjs <outdir> <pose x,y,z,yaw,pitch> 'name::js' ['name::js' ...]
//   BASE, Q, EXTRA, SETTLE as in clima.mjs. Example:
//   node wxdbg.mjs ../clima/dbg -1560,-1.6,-2255,1.389,-0.04 'n::g.weather.set({night:1,instant:true})' \
//     'nolamps::weatherUniforms.uLampInfo.value.w=0'
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
import path from 'path';

const [outDir, poseArg, ...steps] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const P = poseArg.split(',').map(Number);
const vp = process.env.MOVIL ? { width: 844, height: 390, deviceScaleFactor: 3, hasTouch: true, isMobile: true } : { width: 1280, height: 720 };
const url = `${process.env.BASE || 'http://127.0.0.1:8151/'}?q=${process.env.Q || 'high'}&pr=1&cam=${P.join(',')}${process.env.EXTRA || ''}`;
const browser = await puppeteer.launch({ protocolTimeout: 1800000, executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, `--window-size=${vp.width},${vp.height}`] });
const page = await browser.newPage();
await page.setViewport(vp);
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
try { await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 1000 }); } catch (e) { logs.push('[wxdbg] ready timeout'); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (const s of steps) {
  const [name, js] = s.split('::');
  const out = await page.evaluate(async (js) => {
    const g = window.__game;
    const { weatherUniforms } = await import('/src/world/weatherShader.js');
    try { const r = await (new Function('g', 'weatherUniforms', `return (async () => { ${js.includes('return') ? js : 'return ' + js} })()`))(g, weatherUniforms); return JSON.stringify(r); }
    catch (e) { return 'ERR ' + e.message; }
  }, js);
  await page.waitForFunction(() => { const g = window.__game; return g.buildings.idle(g.camera) && g.streets.idle(g.camera); }, { timeout: 300000, polling: 300 }).catch(() => {});
  await wait(+(process.env.SETTLE || 3000));
  await page.screenshot({ path: path.join(outDir, name + '.png') });
  console.log(name, out);
}
console.log(logs.filter((l) => !/GPU stall|Automatic fallback|WebGL-/.test(l)).slice(0, 30).join('\n'));
await browser.close();
