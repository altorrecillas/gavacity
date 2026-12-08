// render one pose (optional 9th arg: JS run with g = window.__game before the frame)
// render one pose with an override camera offset and hide-by-name list; usage: node dbgview.mjs poses.json id out.png "hide1,hide2" dx dy dz pitchDeg
import puppeteer from 'puppeteer-core';
import fs from 'fs';
import { GL_ARGS } from '/media/alejandro/WDBLACK4T/GavaNite/tools/review/shot/gl.mjs';
const [pf, id, out, hide = '', dx = '0', dy = '0', dz = '0', pitch = '0', js = ''] = process.argv.slice(2);
const p = JSON.parse(fs.readFileSync(pf)).find((q) => q.id === id);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, '--window-size=1280,800'] });
const page = await browser.newPage(); await page.setViewport({ width: 1280, height: 800 });
page.on('console', (m) => { if (m.type() === 'error') console.log('[err]', m.text().slice(0, 600)); });
await page.goto(`http://127.0.0.1:8123/index.html?cam=${p.x},-2.5,${p.z},${-p.h * Math.PI / 180},0&fast&fov=70`, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 120000, polling: 500 });
const info = await page.evaluate(async (hide, dx, dy, dz, pitch, js) => {
  const g = window.__game, c = g.camera;
  if (js) (new Function('g', js))(g);
  const names = hide ? hide.split(',') : [];
  g.scene.traverse((o) => { if (names.some((n) => o.name && o.name.startsWith(n))) o.visible = false; });
  const y = g.terrain.heightAt(c.position.x + dx, c.position.z + dz);
  g.fly.set(c.position.x + dx, y + 2.5 + dy, c.position.z + dz, g.fly.yaw, pitch * Math.PI / 180);
  for (let i = 0; i < 600 && !(g.buildings.idle(g.camera) & g.streets.idle(g.camera)); i++) await new Promise((r) => setTimeout(r, 100));   // streaming settles
  for (let i = 0; i < 30; i++) await new Promise((r) => requestAnimationFrame(r));
  window.__grab = true; await new Promise((r) => requestAnimationFrame(r)); await new Promise((r) => requestAnimationFrame(r));
  const names2 = []; g.scene.traverse((o) => { if (o.isMesh && o.visible && names2.length < 60) names2.push(o.name); });
  return { y, names: [...new Set(names2)].join(' ') };
}, hide, +dx, +dy, +dz, +pitch, js);
const data = await page.evaluate(() => window.__grabbed);
fs.writeFileSync(out, Buffer.from(data.split(',')[1], 'base64'));
console.log(JSON.stringify(info).slice(0, 800));
await browser.close();
