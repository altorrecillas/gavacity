// before/after captures of the game's weather from fixed cameras: each circuit's starting grid (the race paused during
// the countdown, so every run sees exactly the same), chase and inside cameras, night with rain and day with rain
//   [MOVIL=1] [CIRCUITOS=cantintorer,centre] [CASOS=noche_lluvia,lluvia,dia] node compara.mjs <carpeta>
import fs from 'node:fs';
import path from 'node:path';
const SHOT = '/media/alejandro/WDBLACK4T/GavaNite/tools/review/shot/';
const puppeteer = (await import(SHOT + 'node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js')).default;
const { GL_ARGS } = await import(SHOT + 'gl.mjs');
const out = process.argv[2] || 'compara';
fs.mkdirSync(out, { recursive: true });
const MOVIL = process.env.MOVIL === '1';
const CIRC = (process.env.CIRCUITOS || 'cantintorer,centre').split(',');
const TODOS = { noche_lluvia: { hora: 'noche', clima: 'lluvia' }, lluvia: { hora: 'tarde', clima: 'lluvia' }, noche: { hora: 'noche', clima: 'despejado' }, dia: { hora: 'tarde', clima: 'despejado' } };
const CASOS = (process.env.CASOS || 'noche_lluvia,lluvia').split(',');
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new', args: [...GL_ARGS, '--no-sandbox', '--mute-audio'], protocolTimeout: 900000 });
for (const circ of CIRC) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/api\/|workers\.dev|Failed to load resource|GPU stall|WebGL-/.test(m.text())) console.log('consola', m.text().slice(0, 200)); });
  if (MOVIL) await page.setViewport({ width: 844, height: 390, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  else await page.setViewport({ width: 1280, height: 720 });
  await page.goto(`http://127.0.0.1:8140/?directo=carrera&circuito=${circ}&vueltas=2&rivales=3&auto=1&q=medium&hora=noche&clima=lluvia`, { waitUntil: 'domcontentloaded' });
  const t0 = Date.now();
  for (;;) {
    await espera(250);
    const e = await page.evaluate(() => { const g = window.__g, s = g && g.session; return g && g.state === 'juego' && s && s.state === 'cuenta' ? 1 : 0; }).catch(() => 0);
    if (e) break;
    if (Date.now() - t0 > 600000) { console.log(circ, 'no llega a la cuenta'); process.exit(1); }
  }
  await page.evaluate(() => { const g = window.__g; g.session.paused = true; if (g.governor) g.governor.update = () => {}; });
  for (const id of CASOS) for (const [cam, donde] of [[0, 'fuera'], [4, 'dentro']]) {
    const r = await page.evaluate((c, cam) => {
      const g = window.__g, s = g.session;
      g.clima.pon(c, true);
      g.rig.setMode(cam); g.rig.snap = true;
      for (let i = 0; i < 3; i++) g.rig.follow(s.me.veh, 1 / 60, false);
      return 1;
    }, TODOS[id], cam);
    await espera(4000);
    const b = await page.screenshot({ encoding: 'base64' });
    fs.writeFileSync(path.join(out, `${circ}_${id}_${donde}.png`), Buffer.from(b, 'base64'));
    const e = await page.evaluate(() => window.__g.renderer.toneMappingExposure);
    console.log(circ, id, donde, 'exp', e.toFixed(2));
  }
  await page.close();
}
await browser.close();
