// Street View references for every tour pose, one persistent browser (reference only, never shipped).
// usage: node sv_tour.mjs <poses.json> <outdir>   (resumable: skips poses already captured)
// env: SHARD=i/N takes every N-th pose starting at i (run N processes in parallel, each with its own SV_PROFILE);
//      ONLY=<id prefix> limits the run to matching ids; WAIT=ms after load (default 18000).
// If Google answers with its "unusual traffic" / CAPTCHA page the run STOPS: never try to get past it.
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
const [posesPath, outDir] = process.argv.slice(2);
let poses = JSON.parse(fs.readFileSync(posesPath, 'utf8'));
if (process.env.ONLY) poses = poses.filter(p => p.id.startsWith(process.env.ONLY));
if (process.env.SHARD) { const [i, n] = process.env.SHARD.split('/').map(Number); poses = poses.filter((_, k) => k % n === i); }
const blocked = (u) => /google\.[a-z.]+\/sorry\/|recaptcha/i.test(u);
fs.mkdirSync(outDir, { recursive: true });
const idx = `${outDir}/index.jsonl`;
// user photospheres (!2e10: indoor business tours, trekker uploads) are not the street: those poses are retried
const done = new Set(fs.existsSync(idx) ? fs.readFileSync(idx, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => !e.url.includes('!2e10')).map(e => e.id) : []);
const launch = () => puppeteer.launch({
  executablePath: '/usr/bin/chromium', headless: 'new', userDataDir: process.env.SV_PROFILE || '/home/alejandro/.cache/gavanite-chrome/sv0', protocolTimeout: 300000,
  args: ['--no-sandbox', ...GL_ARGS, '--window-size=1280,800', '--lang=es-ES'],
});
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
let browser, page;
const fresh = async () => {
  try { if (browser) await browser.close(); } catch {}
  browser = await launch(); page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 }); await page.setUserAgent(UA);
};
await fresh();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// a viewer that lost its WebGL context keeps "working" but draws nothing: a black frame is a ~11 KB JPEG, a real one 100-300 KB
const BLACK = 40000;
let n = 0;
for (const p of poses) {
  if (done.has(p.id)) continue;
  for (const nudge of [0, 9, -9, 18]) {
  // nudge the request along the street when the nearest panorama is a user photosphere
  const hr = p.h * Math.PI / 180;
  const lat = p.lat - nudge * Math.cos(hr) / 111320, lon = p.lon + nudge * Math.sin(hr) / (111320 * Math.cos(p.lat * Math.PI / 180));
  const url = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat.toFixed(7)},${lon.toFixed(7)}&heading=${p.h}&pitch=${p.pitch ?? 0}&fov=${p.fov ?? 80}`;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await new Promise(r => setTimeout(r, 3000));
    if (blocked(page.url()) || await page.evaluate(() => /unusual traffic|tráfico inusual|no soy un robot|not a robot/i.test(document.body?.innerText || ''))) {
      console.log('BLOCKED by Google (unusual traffic / CAPTCHA): stopping this run', p.id);
      await browser.close(); process.exit(3);
    }
    if (page.url().includes('consent.google')) {
      await page.evaluate(() => { const b = [...document.querySelectorAll('button, input[type=submit]')].find(e => /rechazar todo|reject all/i.test(e.innerText || e.value || '')); if (b) b.click(); });
      await page.waitForNavigation({ timeout: 60000 }).catch(() => {});
    }
    await sleep(+(process.env.WAIT || 18000));
    const out = `${outDir}/${p.id}.jpg`;
    const shot = async () => { await page.screenshot({ path: out, type: 'jpeg', quality: 90 }); return fs.statSync(out).size; };
    let sz = await shot();
    if (sz < BLACK) { await sleep(12000); sz = await shot(); }
    if (sz < BLACK) {
      console.log('black frame, fresh browser', p.id);
      await fresh();
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await sleep(+(process.env.WAIT || 18000) + 6000);
      sz = await shot();
    }
    if (sz < BLACK) { console.log('still black, skipped', p.id); fs.unlinkSync(out); await fresh(); break; }
    const fin = page.url();
    if (fin.includes('!2e10') && nudge !== 18) continue;
    fs.appendFileSync(idx, JSON.stringify({ id: p.id, url: fin.slice(0, 300), t: Date.now(), nudge }) + '\n');
    n++;
    if (n % 10 === 0) console.log(new Date().toISOString(), n, p.id);
    if (n % 30 === 0) await fresh();
  } catch (e) {
    console.log('fail', p.id, e.message.slice(0, 200));
    await fresh();
  }
  break;
  }
}
await browser.close();
console.log('done', n);
