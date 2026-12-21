// per-mesh-kind geometry breakdown: node memdetail.mjs  → bytes per attribute, vertex/index counts by mesh name prefix
// PORT=8151: another server (default 8123) · EXTRA="&keepgeo&q=low": more URL parameters (keepgeo: GPU-only geometry keeps its arrays, so it can be counted)
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, '--window-size=1280,720'] });
const page = await browser.newPage(); await page.setViewport({ width: 1280, height: 720 });
await page.goto(`http://127.0.0.1:${process.env.PORT || 8123}/index.html?cam=-1086,-2.5,-1330,0,0&fov=70&pr=1${process.env.EXTRA || ""}`, { waitUntil: 'load', timeout: 180000 });
await page.waitForFunction('window.__ready === true', { timeout: 240000, polling: 500 });
const r = await page.evaluate(() => {
  const g = window.__game; const by = {};
  g.scene.traverse((o) => { if (!o.geometry || o.isInstancedMesh) return; const k = (o.parent && o.parent.name ? o.parent.name + '/' : '') + (o.name || '').replace(/\d+$/, '');
    const e = by[k] || (by[k] = { n: 0, verts: 0, idx: 0, attrs: {} }); e.n++; const geo = o.geometry; e.verts += geo.attributes.position ? geo.attributes.position.count : 0; e.idx += geo.index ? geo.index.count : 0;
    for (const [n, a] of Object.entries(geo.attributes)) { const t = a.array.constructor.name + 'x' + a.itemSize; e.attrs[n + ':' + t] = (e.attrs[n + ':' + t] || 0) + a.array.byteLength / 1e6; }
    if (geo.index) e.attrs['index:' + geo.index.array.constructor.name] = (e.attrs['index:' + geo.index.array.constructor.name] || 0) + geo.index.array.byteLength / 1e6; });
  for (const e of Object.values(by)) { let s = 0; for (const k in e.attrs) { e.attrs[k] = Math.round(e.attrs[k] * 10) / 10; s += e.attrs[k]; } e.MB = Math.round(s); e.bpv = e.verts ? Math.round(s * 1e6 / e.verts) : 0; }
  return Object.entries(by).filter(([, e]) => e.MB > 0).sort((a, b) => b[1].MB - a[1].MB);
});
for (const [k, e] of r) console.log(k.padEnd(22), String(e.MB).padStart(5), 'MB', 'meshes', e.n, 'verts', (e.verts / 1e6).toFixed(2) + 'M', 'idx', (e.idx / 1e6).toFixed(2) + 'M', 'B/vert', e.bpv, JSON.stringify(e.attrs));
const cam = await page.evaluate(() => ({ far: window.__game.camera.far, near: window.__game.camera.near }));
console.log('camera', cam);
await browser.close();
