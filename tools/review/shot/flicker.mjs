// flicker test: leaf pixels per frame (leaves painted pure green by the ?mask=sky calibration) over 6 frames per pose;
// FLICKER marks poses where a frame lost most of them. usage: node flicker.mjs poses.json   (GL=gpu reproduces the EGL readback drops)
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
const [posesPath] = process.argv.slice(2);
const poses = JSON.parse(fs.readFileSync(posesPath, 'utf8'));
const W = 800, H = 500;
const vfov = (f) => 2 * Math.atan(Math.tan(f * Math.PI / 360) / (W / H)) * 180 / Math.PI;
const p0 = poses[0];
const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, `--window-size=${W},${H}`] });
const page = await browser.newPage(); await page.setViewport({ width: W, height: H });
await page.goto(`http://127.0.0.1:8123/index.html?cam=${p0.x},-2.5,${p0.z},${-p0.h * Math.PI / 180},0&pr=1&mask=sky&fov=${vfov(p0.fov || 80).toFixed(1)}`, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 1000 });
await page.evaluate(() => {
  window.__count = async () => {
    window.__grabbed = null; window.__grab = true;
    while (!window.__grabbed) await new Promise((r) => setTimeout(r, 5));
    const bmp = await createImageBitmap(await (await fetch(window.__grabbed)).blob());
    const cv = new OffscreenCanvas(bmp.width, bmp.height), cx = cv.getContext('2d'); cx.drawImage(bmp, 0, 0);
    const d = cx.getImageData(0, 0, bmp.width, bmp.height).data; let n = 0;
    for (let k = 0; k < d.length; k += 4) if (d[k + 1] > 200 && d[k] < 60 && d[k + 2] < 60) n++;
    return n;
  };
});
for (const p of poses) {
  await page.evaluate((p, vf) => {
    const g = window.__game; const y = g.terrain.heightAt(p.x, p.z) + (p.camh || 2.5);
    g.fly.set(p.x, y, p.z, -p.h * Math.PI / 180, ((p.t ?? 90) - 90) * Math.PI / 180);
    g.camera.fov = vf; g.camera.updateProjectionMatrix();
  }, p, vfov(p.fov || 80));
  await page.waitForFunction(() => { const g = window.__game; return g.buildings.idle(g.camera) & g.streets.idle(g.camera); }, { polling: 100, timeout: 300000 });
  await page.evaluate(() => new Promise(r => { let k = 0; const f = () => (++k >= 20) ? r() : requestAnimationFrame(f); requestAnimationFrame(f); }));
  const c = [];
  for (let k = 0; k < 6; k++) c.push(await page.evaluate(() => window.__count()));
  const mn = Math.min(...c), mx = Math.max(...c);
  console.log((mx > 2000 && mn < 0.6 * mx ? 'FLICKER ' : '        ') + p.id.slice(0, 36).padEnd(37), c.join(' '));
}
await browser.close();
