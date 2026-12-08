// time renderer.render() with parts of the scene toggled off
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
const url = process.argv[2];
const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, '--window-size=800,500'] });
const page = await browser.newPage();
await page.setViewport({ width: 800, height: 500 });
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 2000 });
const res = await page.evaluate(async () => {
  const g = window.__game, out = {};
  const gl = g.renderer.getContext();
  const px = new Uint8Array(4);
  const t = (name) => { const t0 = performance.now(); g.renderer.render(g.scene, g.camera); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); out[name] = Math.round(performance.now() - t0); };
  t('warm'); t('all');
  const sm = g.renderer.shadowMap.autoUpdate; g.renderer.shadowMap.autoUpdate = false; t('noShadowUpdate'); g.renderer.shadowMap.autoUpdate = sm;
  const groups = { trees: g.trees.group, buildings: g.buildings.group, streets: g.streets.group, cars: g.cars.group, props: g.props.group, terrain: g.terrain.group };
  for (const [k, o] of Object.entries(groups)) { const v = o.visible; o.visible = false; t('no_' + k); o.visible = v; }
  out.info = JSON.stringify(g.renderer.info.render);
  return out;
});
console.log(JSON.stringify(res));
await browser.close();
