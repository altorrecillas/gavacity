// probe: a game race at a given weather, paused at a given race time; then each step (JS run in the page) and a capture
//   [ANTES='[[t, "js"], ...]'] node sonda.mjs <circuito> <hora> <clima> <t> <carpeta> '<js paso 1>' '<js paso 2>' ...
//   (ANTES: JS run in the page, with the race going, once its clock passes t; COCHE=urbano|garraf|rambla|marina)
import fs from 'node:fs';
import path from 'node:path';
const SHOT = '/media/alejandro/WDBLACK4T/GavaNite/tools/review/shot/';
const puppeteer = (await import(SHOT + 'node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js')).default;
const { GL_ARGS } = await import(SHOT + 'gl.mjs');
const [circ, hora, clima, tStr, out, ...pasos] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new', args: [...GL_ARGS, '--no-sandbox', '--mute-audio'], protocolTimeout: 900000 });
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.setViewport({ width: 1280, height: 720 });
await page.goto(`http://127.0.0.1:8140/?directo=carrera&circuito=${circ}&vueltas=2&rivales=3&auto=1&q=medium&hora=${hora}&clima=${clima}${process.env.COCHE ? '&coche=' + process.env.COCHE : ''}`, { waitUntil: 'domcontentloaded' });
const t0 = Date.now();
const antes = JSON.parse(process.env.ANTES || '[]');
for (;;) {
  await espera(250);
  const t = await page.evaluate(() => { const g = window.__g, s = g && g.session; return s && s.state === 'carrera' && s.race ? s.race.t : -1; }).catch(() => -1);
  while (antes.length && t >= antes[0][0]) { const [ta, js] = antes.shift(); console.log('antes', ta, JSON.stringify(await page.evaluate(js).catch((e) => 'error: ' + e.message))); }
  if (t >= +tStr) break;
  if (Date.now() - t0 > 600000) { console.log('no empieza'); process.exit(1); }
}
await page.evaluate(() => { window.__g.session.paused = true; });
await espera(1500);
let i = 0;
for (const p of ['0', ...pasos]) {
  const r = await page.evaluate(p).catch((e) => 'error: ' + e.message);
  await espera(1200);
  const b = await page.screenshot({ encoding: 'base64' });
  fs.writeFileSync(path.join(out, `p${i}.png`), Buffer.from(b, 'base64'));
  console.log(`p${i}`, JSON.stringify(r)?.slice(0, 400));
  i++;
}
await browser.close();
