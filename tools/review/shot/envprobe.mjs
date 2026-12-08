// Is the sky environment map (PMREM, the IBL fill light) alive? Reads a few texels of atmo.envRT after load, then
// again after regenerating it, and reports GL errors and context loss. Compare backends: GL=gpu vs default (Vulkan).
// usage: node envprobe.mjs
import puppeteer from 'puppeteer-core';
import { GL_ARGS, GL_MODE } from './gl.mjs';
const W = 800, H = 500;
const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, `--window-size=${W},${H}`] });
const page = await browser.newPage();
await page.setViewport({ width: W, height: H });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[console]', m.text().slice(0, 300)); });
await page.evaluateOnNewDocument(() => {
  window.__glLog = [];
  for (const ev of ['webglcontextlost', 'webglcontextrestored']) window.addEventListener(ev, (e) => window.__glLog.push(ev + ' @' + performance.now().toFixed(0)), true);
});
await page.goto(`http://127.0.0.1:8123/index.html?pr=1&fast${process.env.EXTRA || ''}`, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__game && window.__game.atmo && window.__game.atmo.envRT', { timeout: 300000, polling: 500 });
const read = () => page.evaluate(() => {
  const g = window.__game, r = g.renderer, rt = g.atmo.envRT, gl = r.getContext();
  const out = [];
  for (const [fx, fy] of [[0.1, 0.1], [0.3, 0.2], [0.5, 0.5], [0.2, 0.6], [0.7, 0.3]]) {
    const b = new Uint16Array(4);
    r.readRenderTargetPixels(rt, Math.floor(rt.width * fx), Math.floor(rt.height * fy), 1, 1, b);
    out.push(Array.from(b.slice(0, 3)).map((h) => { // half -> float
      const s = h >> 15, e = (h >> 10) & 31, m = h & 1023;
      const v = e === 0 ? m / 1024 * 2 ** -14 : e === 31 ? NaN : (1 + m / 1024) * 2 ** (e - 15);
      return (s ? -v : v).toFixed(3);
    }).join('/'));
  }
  return { size: rt.width + 'x' + rt.height, type: rt.texture.type, texels: out.join('  '), err: gl.getError(), log: window.__glLog.slice() };
});
console.log(GL_MODE, 'after load:', JSON.stringify(await read()));
await page.evaluate(() => { const a = window.__game.atmo; a._updateEnv(); });
console.log(GL_MODE, 'after _updateEnv():', JSON.stringify(await read()));
await browser.close();
