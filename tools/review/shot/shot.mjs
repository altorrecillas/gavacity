// usage: node shot.mjs <url> <out.png> [waitReadyMs=120000] [w=1280] [h=720]
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
const [url, out, waitMs = '180000', w = '1280', h = '720'] = process.argv.slice(2);
const browser = await puppeteer.launch({ protocolTimeout: 900000,
  executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, `--window-size=${w},${h}`],
});
const page = await browser.newPage();
await page.setViewport({ width: +w, height: +h });
const logs = [];
page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`));
const t0 = Date.now();
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
try {
  await page.waitForFunction('window.__ready === true', { timeout: +waitMs, polling: 1000 });
} catch (e) { logs.push('[shot] ready timeout'); }
if (process.env.PRE) { try { await page.evaluate(process.env.PRE); } catch (e) { logs.push('PRE error ' + e.message); } }
await new Promise(r => setTimeout(r, 2500));
await page.screenshot({ path: out });
const dbg = await page.evaluate(() => document.getElementById('debug')?.textContent || '');
if (process.env.EVAL) { try { console.log('EVAL', JSON.stringify(await page.evaluate(process.env.EVAL))); } catch (e) { console.log('EVAL error', e.message); } }
console.log('time', ((Date.now() - t0) / 1000).toFixed(1) + 's', dbg);
console.log(logs.filter(l => !l.includes('GPU stall')).slice(0, 30).join('\n'));
await browser.close();
