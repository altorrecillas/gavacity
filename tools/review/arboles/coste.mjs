// What the trees cost to draw, before (antes.html) and now: median time of renderer.render() + a 1-pixel readback
// (so the GPU has finished) with the trees shown and hidden, shadow pass included, post-processing not.
// usage: node coste.mjs <pose: x,y,z,yaw,pitch> [q=high] [w=1280] [h=720] [reps=25]
import puppeteer from '../shot/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';
import { GL_ARGS } from '../shot/gl.mjs';
const [cam, q = 'high', w = '1280', h = '720', reps = '25'] = process.argv.slice(2);
const res = {};
for (const v of ['antes', 'despues']) {
  const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new',
    args: ['--no-sandbox', ...GL_ARGS, `--window-size=${w},${h}`, '--disable-gpu-vsync', '--disable-frame-rate-limit'] });
  const page = await browser.newPage();
  await page.setViewport({ width: +w, height: +h });
  const page_ = v === 'antes' ? 'tools/review/arboles/antes.html' : '';
  await page.goto(`http://127.0.0.1:8151/${page_}?cam=${cam}&fov=70&q=${q}&pr=1&fps=0`, { waitUntil: 'load', timeout: 180000 });
  await page.waitForFunction('window.__ready === true', { timeout: 240000, polling: 1000 });
  res[v] = await page.evaluate(async (reps) => {
    const g = window.__game, gl = g.renderer.getContext(), px = new Uint8Array(4);
    for (let i = 0; i < 90; i++) await new Promise((r) => requestAnimationFrame(r));
    const once = () => { const t0 = performance.now(); g.renderer.render(g.scene, g.camera); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return performance.now() - t0; };
    const med = (f) => { const a = []; for (let i = 0; i < reps; i++) a.push(f()); a.sort((x, y) => x - y); return a[a.length >> 1]; };
    once(); once();
    const all = med(once);
    const info = { calls: g.renderer.info.render.calls, tris: g.renderer.info.render.triangles };
    g.trees.group.visible = false; once();
    const noTrees = med(once);
    const info2 = { calls: g.renderer.info.render.calls, tris: g.renderer.info.render.triangles };
    g.trees.group.visible = true;
    return { ms: +all.toFixed(2), msSinArboles: +noTrees.toFixed(2), arbolesMs: +(all - noTrees).toFixed(2), calls: info.calls, tris: info.tris, trisArboles: info.tris - info2.tris, callsArboles: info.calls - info2.calls };
  }, +reps);
  await browser.close();
}
console.log(cam, q, `${w}x${h}`, JSON.stringify(res));
