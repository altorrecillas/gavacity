// Does the auto exposure measure the frame on screen? For a few poses: the AE's own 32x18 readback (bottom-up rows,
// lower 60 % of the frame) vs the same region of the grabbed frame, both as log-average luminance + a coarse row.
// usage: node aeprobe.mjs <poses.json> [n=6] [EXTRA url params via env; EXTRA='&nolose' hides WEBGL_lose_context; SAVE=dir writes the frames]
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
const [posesPath, nArg] = process.argv.slice(2);
const poses = JSON.parse(fs.readFileSync(posesPath, 'utf8')).slice(0, +(nArg || 6));
const W = 800, H = 500;
const vfov = (f) => 2 * Math.atan(Math.tan(f * Math.PI / 360) / (W / H)) * 180 / Math.PI;
const p0 = poses[0];
const url = `http://127.0.0.1:8123/index.html?cam=${p0.x},-2.5,${p0.z},${-p0.h * Math.PI / 180},0&pr=1&fov=${vfov(p0.fov || 80).toFixed(1)}${process.env.EXTRA || ''}`;
const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, `--window-size=${W},${H}`] });
const page = await browser.newPage();
await page.setViewport({ width: W, height: H });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
// who deletes framebuffers / renderbuffers, and does the context get lost? (logged from page start)
await page.evaluateOnNewDocument(() => {
  window.__glLog = [];
  const P = WebGL2RenderingContext.prototype;
  for (const fn of ['deleteFramebuffer', 'deleteRenderbuffer']) {
    const o = P[fn];
    P[fn] = function (x) { window.__glLog.push(fn + ' @' + performance.now().toFixed(0) + ' ' + (new Error().stack.split('\n').slice(2, 5).map((l) => l.trim()).join(' < '))); return o.call(this, x); };
  }
  if (window.location.search.includes('nolose')) { const ge = P.getExtension; P.getExtension = function (n) { return n === 'WEBGL_lose_context' ? null : ge.call(this, n); }; }
  for (const ev of ['webglcontextlost', 'webglcontextrestored']) window.addEventListener(ev, (e) => window.__glLog.push(ev + ' @' + performance.now().toFixed(0) + ' on ' + (e.target.id || e.target.nodeName)), true);
});
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 2000 });
const glLog = await page.evaluate(() => window.__glLog);
console.log('GL log at ready:', glLog.length, 'entries'); for (const l of glLog.slice(0, 12)) console.log('  ', l.slice(0, 400));
// hook: in the same frame, before the AE's blits, read the canvas directly (readPixels on the default framebuffer)
await page.evaluate(() => {
  const a = window.__game.autoExp, gl = a.gl, orig = a.update.bind(a);
  a.update = (dt) => {
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, px = new Uint8Array(4 * 8);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    const rb = gl.getParameter(gl.READ_BUFFER);
    for (let i = 0; i < 8; i++) gl.readPixels(Math.floor((i + 0.5) * W / 8), 5, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px.subarray(i * 4, i * 4 + 4));
    window.__direct = { px: Array.from(px).filter((_, k) => k % 4 === 0).join(','), err: gl.getError(), rb, samples: gl.getParameter(gl.SAMPLES), drawFb: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) !== null, readFb: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) !== null };
    window.__direct.alpha = gl.getContextAttributes().alpha;
    window.__direct.fmt = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) + '/' + gl.getParameter(gl.ALPHA_BITS);
    // the AE's first step by hand, with error checks
    if (a._full && a._fw === W && a._fh === H) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, a._full.fb);
      gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      window.__direct.blitErr = gl.getError();
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a._full.fb);
      const q = new Uint8Array(4);
      const out = [];
      for (let i = 0; i < 8; i++) { gl.readPixels(Math.floor((i + 0.5) * W / 8), 5, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, q); out.push(q[0]); }
      window.__direct.full = out.join(',');
      // step 2 by hand: shrink to the 32x18 target
      const drain = () => { let n = 0; while (gl.getError() !== gl.NO_ERROR && n < 1000) n++; return n; };
      window.__direct.drained = drain();
      const seq = [];
      seq.push('isFB small ' + gl.isFramebuffer(a._small.fb) + ' isRB small ' + gl.isRenderbuffer(a._small.rb) + ' isFB full ' + gl.isFramebuffer(a._full.fb) + ' lost ' + gl.isContextLost());
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a._full.fb); seq.push('bindR full ' + gl.getError());
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, a._small.fb); seq.push('bindD small ' + gl.getError());
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a._small.fb); seq.push('bindR small ' + gl.getError());
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      window.__direct.seq = seq.join(' | ');
      // _small before the shrink (stale content?)
      { const t = new Uint8Array(4 * a.w * a.h); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a._small.fb); gl.readPixels(0, 0, a.w, a.h, gl.RGBA, gl.UNSIGNED_BYTE, t);
        window.__direct.pre = Array.from({ length: 8 }, (_, i) => t[(i * 4) * 4]).join(',') + ' err ' + gl.getError(); }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a._full.fb);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, a._small.fb);
      window.__direct.e2a = gl.getError() + '/' + gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) + '/' + gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER);
      gl.blitFramebuffer(0, 0, W, Math.round(H * 0.6), 0, 0, a.w, a.h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      window.__direct.e2 = gl.getError();
      gl.blitFramebuffer(0, 0, W, Math.round(H * 0.6), 0, 0, a.w, a.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      window.__direct.e2n = gl.getError();
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a._small.fb);
      const sm = new Uint8Array(a.w * a.h * 4);
      gl.readPixels(0, 0, a.w, a.h, gl.RGBA, gl.UNSIGNED_BYTE, sm);
      window.__direct.e3 = gl.getError();
      window.__direct.small = Array.from({ length: 8 }, (_, i) => sm[(i * 4) * 4]).join(',');
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    }
    orig(dt);
    window.__direct.afterErr = gl.getError();
  };
});
for (const p of poses) {
  await page.evaluate((p, vf) => {
    const g = window.__game;
    g.fly.set(p.x, g.terrain.heightAt(p.x, p.z) + 2.5, p.z, -p.h * Math.PI / 180, ((p.t ?? 90) - 90) * Math.PI / 180);
    g.camera.fov = vf; g.camera.updateProjectionMatrix();
    g.autoExp.frame = 0; g.autoExp.every = 1;
  }, p, vfov(p.fov || 80));
  await page.waitForFunction(() => { const g = window.__game; return g.buildings.idle(g.camera) & g.streets.idle(g.camera); }, { polling: 100, timeout: 300000 });
  await page.evaluate(() => new Promise((r) => { let k = 0; const f = () => (++k >= 20) ? r() : requestAnimationFrame(f); requestAnimationFrame(f); }));
  // grab a frame and, in the same frame, the AE readback that follows it
  const res = await page.evaluate(() => new Promise((r) => {
    window.__grabbed = null; window.__grab = true;
    const w = () => {
      if (!window.__grabbed) return setTimeout(w, 20);
      const a = window.__game.autoExp;
      r({ direct: window.__direct, img: window.__grabbed, px: Array.from(a.px), measured: a.measured, scale: a.scale, dw: a.gl.drawingBufferWidth, dh: a.gl.drawingBufferHeight, aa: a.gl.getContextAttributes().antialias });
    };
    w();
  }));
  if (process.env.SAVE) fs.writeFileSync(`${process.env.SAVE}/${p.id}.jpg`, Buffer.from(res.img.split(',')[1], 'base64'));
  // the grabbed frame's lower 60 %, shrunk to 32x18 in the page (same orientation as the readback: bottom row first)
  const img = await page.evaluate(async (src) => {
    const im = new Image(); im.src = src; await im.decode();
    const c = document.createElement('canvas'); c.width = 32; c.height = 18;
    const x = c.getContext('2d'); x.drawImage(im, 0, im.height * 0.4, im.width, im.height * 0.6, 0, 0, 32, 18);
    const d = x.getImageData(0, 0, 32, 18).data, out = [];
    for (let y = 17; y >= 0; y--) for (let i = 0; i < 32; i++) out.push(d[(y * 32 + i) * 4], d[(y * 32 + i) * 4 + 1], d[(y * 32 + i) * 4 + 2], 255);
    return out;
  }, res.img);
  const logavg = (px) => {
    let s = 0;
    const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    for (let i = 0; i < px.length; i += 4) s += Math.log(0.2126 * lin(px[i]) + 0.7152 * lin(px[i + 1]) + 0.0722 * lin(px[i + 2]) + 1e-3);
    return Math.exp(s / (px.length / 4));
  };
  const row = (px, y) => Array.from({ length: 8 }, (_, i) => px[(y * 32 + i * 4) * 4]).join(',');
  console.log(p.id, `buffer ${res.dw}x${res.dh} aa ${res.aa}  AE measured ${res.measured.toFixed(3)} (readback now ${logavg(res.px).toFixed(3)})  frame ${logavg(img).toFixed(3)}  scale ${res.scale.toFixed(3)}`);
  console.log('   direct readPixels bottom R:', res.direct.px, ' gl err', res.direct.err, 'samples', res.direct.samples, 'alpha', res.direct.alpha, 'fmt/alphabits', res.direct.fmt);
  console.log('   AE blit 1 (resolve to _full): err', res.direct.blitErr, ' _full bottom R:', res.direct.full, '  err after AE.update', res.direct.afterErr);
  console.log('   ', res.direct.seq);
  console.log('   drained', res.direct.drained, 'errors; _small before shrink:', res.direct.pre, ' NEAREST shrink err', res.direct.e2n);
  console.log('   blit 2 (shrink): before err/drawStatus/readStatus', res.direct.e2a, ' blit err', res.direct.e2, ' readPixels err', res.direct.e3, ' _small bottom R:', res.direct.small);
  console.log('   readback bottom row R:', row(res.px, 0), '  frame:', row(img, 0));
  console.log('   readback top row R:   ', row(res.px, 17), '  frame:', row(img, 17));
}
await browser.close();
