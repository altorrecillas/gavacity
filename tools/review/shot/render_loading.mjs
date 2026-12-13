// Renders the loading-screen shots with the game itself: for each pose of tools/ui/loading_poses.json the frame
// (as the game draws it), a depth map and where the sun and the horizon fall on screen. The loading screen uses
// the depth for its living 3D background (parallax, clouds behind the hills, the sun's rays held by the skyline).
//   cd tools/review && W=2880 H=1620 node shot/render_loading.mjs tour/loadbg_final
// -> <out>/<id>.jpg, <out>/<id>_depth.png (8 bit: 0 = sky, else sqrt(min(1, 20 m / view depth))), <out>/shots.json
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
import path from 'path';

const outDir = process.argv[2] || 'tour/loadbg_final';
const poses = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'ui', 'loading_poses.json'), 'utf8'))
  .filter(p => !process.env.ONLY || process.env.ONLY.split(',').includes(p.id));
fs.mkdirSync(outDir, { recursive: true });
const W = +(process.env.W || 2880), H = +(process.env.H || 1620);
const vfov = (f) => 2 * Math.atan(Math.tan(f * Math.PI / 360) / (W / H)) * 180 / Math.PI;
const p0 = poses[0];
const url = `http://127.0.0.1:8123/index.html?cam=${p0.x},-2.5,${p0.z},${-p0.h * Math.PI / 180},0&pr=1&fov=${vfov(p0.fov || 80).toFixed(1)}`;
const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, `--window-size=${W},${H}`] });
const page = await browser.newPage();
await page.setViewport({ width: W, height: H });
page.on('console', m => { if (m.type() === 'error') console.log('[console.error]', m.text().slice(0, 500)); });
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 2000 });
const meta = fs.existsSync(`${outDir}/shots.json`) ? JSON.parse(fs.readFileSync(`${outDir}/shots.json`, 'utf8')) : {};
for (const p of poses) {
  await page.evaluate((p, vf) => {
    const g = window.__game;
    const y = g.terrain.heightAt(p.x, p.z) + (p.camh || 2.5);
    g.fly.set(p.x, y, p.z, -p.h * Math.PI / 180, ((p.t ?? 90) - 90) * Math.PI / 180);
    g.camera.fov = vf; g.camera.updateProjectionMatrix();
    const sun = p.sun || [38, 215];
    if (!g.__sun || g.__sun[0] !== sun[0] || g.__sun[1] !== sun[1]) { g.atmo.setSun(sun[0], sun[1]); g.__sun = sun; }
    g.autoExp.frame = 0; g.autoExp.every = 1;
  }, p, vfov(p.fov || 80));
  await page.waitForFunction(() => { const g = window.__game; return (!g.buildings.idle || g.buildings.idle(g.camera)) & (!g.streets.idle || g.streets.idle(g.camera)); }, { polling: 100, timeout: 300000 });
  await page.evaluate((n) => new Promise(r => { let k = 0; const f = () => (++k >= n) ? r() : requestAnimationFrame(f); requestAnimationFrame(f); }), +(process.env.FRAMES || 60));
  const color = await page.evaluate(() => new Promise(r => { window.__grabbed = null; window.__grab = true; const w = () => window.__grabbed ? r(window.__grabbed) : setTimeout(w, 50); w(); }));
  fs.writeFileSync(`${outDir}/${p.id}.jpg`, Buffer.from(color.split(',')[1], 'base64'));
  // depth: the same view into a float depth texture, then linearised by a quad (three's own perspectiveDepthToViewZ,
  // which knows about the reversed depth buffer) and read back from the canvas in the same task
  const res = await page.evaluate(async () => {
    const THREE = await import('three');
    const g = window.__game, r = g.renderer, cam = g.camera;
    const sz = r.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(sz.x, sz.y, { depthTexture: new THREE.DepthTexture(sz.x, sz.y, THREE.FloatType) });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { tDepth: { value: rt.depthTexture }, cNear: { value: cam.near }, cFar: { value: cam.far } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `#include <packing>
        uniform sampler2D tDepth; uniform float cNear, cFar; varying vec2 vUv;
        void main() {
          float vz = -perspectiveDepthToViewZ(texture2D(tDepth, vUv).x, cNear, cFar);
          float v = vz > 0.6 * cFar ? 0.0 : max(sqrt(clamp(20.0 / vz, 0.0, 1.0)), 1.5 / 255.0);
          gl_FragColor = vec4(v, v, v, 1.0);
        }`,
      depthTest: false, depthWrite: false }));
    const qs = new THREE.Scene(); qs.add(quad);
    const qc = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    r.setRenderTarget(rt); r.render(g.scene, cam); r.setRenderTarget(null);
    const tm = r.toneMapping; r.toneMapping = THREE.NoToneMapping;
    r.render(qs, qc);
    const depth = r.domElement.toDataURL('image/png');
    r.toneMapping = tm;
    rt.dispose(); quad.geometry.dispose(); quad.material.dispose();
    // sun and horizon on screen (uv, y down); the sun may be off screen (rays still come in from there)
    const fwd = cam.getWorldDirection(new THREE.Vector3());
    const sp = cam.position.clone().addScaledVector(g.atmo.sunDir, 1e4).project(cam);
    const hz = fwd.clone().setY(0).normalize();
    const hp = cam.position.clone().addScaledVector(hz, 1e5).project(cam);
    return { depth, sun: [(sp.x + 1) / 2, (1 - sp.y) / 2], sunFront: g.atmo.sunDir.dot(fwd) > 0, horizon: (1 - hp.y) / 2 };
  });
  fs.writeFileSync(`${outDir}/${p.id}_depth.png`, Buffer.from(res.depth.split(',')[1], 'base64'));
  meta[p.id] = { sun: res.sun.map(v => +v.toFixed(4)), sunFront: res.sunFront, horizon: +res.horizon.toFixed(4) };
  console.log(p.id, JSON.stringify(meta[p.id]));
}
fs.writeFileSync(`${outDir}/shots.json`, JSON.stringify(meta, null, 1));
await browser.close();
