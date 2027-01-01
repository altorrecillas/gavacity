// WebGL context loss mid-game: render a pose, lose the context (WEBGL_lose_context), restore it, let the world
// rebuild and render the same pose again. The two frames should match (mean abs difference printed) and the
// console should show no GL errors; the page's memory before and after is printed too.
// usage: node ctxloss.mjs <x> <z> <heading deg> <outdir>   (game served at http://127.0.0.1:8123, PORT=… for another;
// TRACE=1: see below; CARGA=1: lose it once more, first, while the town is still going up to the GPU, which is when a
// phone is most likely to)
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
const [x, z, h, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const W = 960, H = 600;
const url = `http://127.0.0.1:${process.env.PORT || 8123}/index.html?cam=${x},-2.5,${z},${-h * Math.PI / 180},0&pr=1${process.env.EXTRA || ""}`;   // EXTRA="&q=low": more URL parameters
const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, `--window-size=${W},${H}`] });
const page = await browser.newPage();
await page.setViewport({ width: W, height: H });
const log = [];
page.on('pageerror', e => log.push('[pageerror] ' + e.message));
page.on('console', m => log.push(`[${m.type()}] ${m.text().slice(0, 300)}`));
// TRACE=1: log who deletes GL objects that belong to the dead context (WebGL warns "object does not belong to this
// context"): checked with gl.isX() before the delete, from the restore on
if (process.env.TRACE) await page.evaluateOnNewDocument(() => {
  const P = WebGL2RenderingContext.prototype;
  for (const [del, is] of [['deleteTexture', 'isTexture'], ['deleteFramebuffer', 'isFramebuffer'], ['deleteRenderbuffer', 'isRenderbuffer'],
    ['deleteBuffer', 'isBuffer'], ['deleteProgram', 'isProgram'], ['deleteShader', 'isShader'], ['deleteVertexArray', 'isVertexArray']]) {
    const o = P[del];
    P[del] = function (x) {
      if (x && !this.isContextLost() && !this[is](x)) console.log('[trace] ' + del + ' of a dead object: ' + new Error().stack.split('\n').slice(2, 12).map((l) => l.trim().replace(/https?:\/\/[^/]+/, '')).join(' < '));
      return o.call(this, x);
    };
  }
});
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
const lose = () => page.evaluate(() => new Promise(r => {
  const ext = window.__game.renderer.getContext().getExtension('WEBGL_lose_context');
  ext.loseContext();
  setTimeout(() => { ext.restoreContext(); setTimeout(r, 500); }, 1500);
}));
if (process.env.CARGA) {
  const n = await page.evaluate(async () => {
    const { uploadsWaiting } = await import('./src/world/gpuOnly.js'), t0 = performance.now();
    let n = 0;
    while (!(window.__game && (n = uploadsWaiting()) > 4) && performance.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 5));
    return n;
  });
  console.log('context lost while loading, with', n, 'meshes waiting');
  await lose();
}
await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 500 });
const settle = async () => {
  await page.waitForFunction(() => { const g = window.__game; return g.buildings.idle(g.camera) & g.streets.idle(g.camera); }, { polling: 200, timeout: 600000 });
  await page.evaluate(() => new Promise(r => { let k = 0; const f = () => (++k >= 40) ? r() : requestAnimationFrame(f); requestAnimationFrame(f); }));
  // the ortho tiles stream in asynchronously
  await new Promise(r => setTimeout(r, 3000));
  await page.evaluate(() => new Promise(r => { let k = 0; const f = () => (++k >= 20) ? r() : requestAnimationFrame(f); requestAnimationFrame(f); }));
};
const grab = () => page.evaluate(() => new Promise(r => { window.__grabbed = null; window.__grab = true; const w = () => window.__grabbed ? r(window.__grabbed) : setTimeout(w, 50); w(); }));
// memory: V8 heap of the page after a GC (the dropped CPU arrays must stay dropped after the rebuild) and the
// renderer's live GL objects
const cdp = await page.target().createCDPSession();
const mem = async () => {
  await cdp.send('HeapProfiler.collectGarbage');
  const u = await cdp.send('Runtime.getHeapUsage');
  const i = await page.evaluate(() => { const r = window.__game.renderer.info; return { geo: r.memory.geometries, tex: r.memory.textures, calls: r.render.calls, tris: r.render.triangles }; });
  return `heap ${(u.usedSize / 1e6).toFixed(1)} MB + ${((u.backingStorageSize || 0) / 1e6).toFixed(1)} MB buffers, ${i.geo} geometries, ${i.tex} textures, ${i.calls} draws, ${(i.tris / 1e6).toFixed(2)} M tris`;
};
await settle();
const m0 = await mem();
const a = await grab();
fs.writeFileSync(`${outDir}/before.jpg`, Buffer.from(a.split(',')[1], 'base64'));
const mark = log.length;
if (process.env.CARGA) {
  const t = await page.evaluate(() => { const b = window.__game.buildings; return `${b.built} of ${b.total} chunks, hidden meshes: ${b.cells.flatMap((c) => c.meshes).filter((m) => !m.visible).length}`; });
  console.log('after that first loss:', t);
}
await lose();
await settle();
// what the resolution governor does in the game (pinned off here by pr=1): resize the drawing buffer and back, so the
// SSAO targets that lived through the loss are re-allocated (stale dispose listeners showed up only that way)
const frames = (n) => page.evaluate((n) => new Promise(r => { let k = 0; const f = () => (++k >= n) ? r() : requestAnimationFrame(f); requestAnimationFrame(f); }), n);
await page.setViewport({ width: W - 64, height: H - 40 }); await frames(10);
await page.setViewport({ width: W, height: H }); await frames(20);
const m1 = await mem();
const b = await grab();
fs.writeFileSync(`${outDir}/after.jpg`, Buffer.from(b.split(',')[1], 'base64'));
const diff = await page.evaluate(async (a, b) => {
  const load = (s) => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = s; });
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  const c = document.createElement('canvas'); c.width = ia.width; c.height = ia.height;
  const g = c.getContext('2d');
  g.drawImage(ia, 0, 0); const da = g.getImageData(0, 0, c.width, c.height).data;
  g.drawImage(ib, 0, 0); const db = g.getImageData(0, 0, c.width, c.height).data;
  let s = 0; for (let i = 0; i < da.length; i += 4) s += Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]);
  return s / (da.length / 4) / 3;
}, a, b);
const glErr = await page.evaluate(() => window.__game.renderer.getContext().getError());
console.log('after the loss:'); for (const l of log.slice(mark)) console.log('  ' + l);
console.log('GL error now:', glErr, '| "does not belong to this context" warnings:', log.slice(mark).filter((l) => l.includes('does not belong')).length);
console.log('before the loss: ' + m0 + '\nafter the rebuild: ' + m1);
console.log('mean abs difference before/after (0-255):', diff.toFixed(2));
await browser.close();
