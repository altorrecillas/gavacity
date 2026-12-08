// usage: node shot_multi.mjs <url> <outprefix> <variants.json> [waitReadyMs] [w] [h]
// variants.json: [{"name": "...", "js": "..."}]; each snippet runs in the page, then a screenshot <outprefix>_<name>.png
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
const [url, outp, vfile, waitMs = '900000', w = '1280', h = '800'] = process.argv.slice(2);
const V = JSON.parse(fs.readFileSync(vfile, 'utf8'));
const browser = await puppeteer.launch({ protocolTimeout: 1800000,
  executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, `--window-size=${w},${h}`],
});
const page = await browser.newPage();
await page.setViewport({ width: +w, height: +h });
const logs = [];
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`));
const t0 = Date.now();
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
try { await page.waitForFunction('window.__ready === true', { timeout: +waitMs, polling: 1000 }); } catch (e) { logs.push('[shot] ready timeout'); }
await new Promise(r => setTimeout(r, 2500));
for (const v of V) {
  try { await page.evaluate(v.js); } catch (e) { logs.push(`${v.name} error ${e.message}`); }
  await new Promise(r => setTimeout(r, 3000));
  await page.screenshot({ path: `${outp}_${v.name}.png` });
  console.log('shot', v.name, ((Date.now() - t0) / 1000).toFixed(1) + 's');
}
console.log(logs.slice(0, 20).join('\n'));
await browser.close();
