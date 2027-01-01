// Raycast probe: what is drawn at given pixels of a tour pose (debugging stray geometry).
// usage: node probe.mjs <poses.json> <pose id> x,y [x,y ...]   (pixels in the W x H frame, default 800x500)
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';
const [posesPath, id, ...pts] = process.argv.slice(2);
const p = JSON.parse(fs.readFileSync(posesPath, 'utf8')).find(q => q.id === id);
if (!p) { console.log('no pose', id); process.exit(1); }
const W = +(process.env.W || 800), H = +(process.env.H || 500);
const vfov = (f) => 2 * Math.atan(Math.tan(f * Math.PI / 360) / (W / H)) * 180 / Math.PI;
const url = `http://127.0.0.1:8123/index.html?cam=${p.x},-2.5,${p.z},${-p.h * Math.PI / 180},0&pr=1&keepgeo&fov=${vfov(p.fov || 80).toFixed(1)}${process.env.EXTRA || ''}`;
const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, `--window-size=${W},${H}`] });
const page = await browser.newPage();
await page.setViewport({ width: W, height: H });
page.on('pageerror', e => console.log('[pageerror]', e.message));
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 2000 });
const res = await page.evaluate(async (p, vf, pts, W, H) => {
  const g = window.__game;
  const y = g.terrain.heightAt(p.x, p.z) + (p.camh || 2.5);
  g.fly.set(p.x, y, p.z, -p.h * Math.PI / 180, ((p.t ?? 90) - 90) * Math.PI / 180);
  g.camera.fov = vf; g.camera.updateProjectionMatrix();
  for (let i = 0; i < 600 && !(g.buildings.idle(g.camera) & g.streets.idle(g.camera)); i++) await new Promise((r) => setTimeout(r, 100));   // streaming settles
  await new Promise(r => { let k = 0; const f = () => (++k >= 30) ? r() : requestAnimationFrame(f); requestAnimationFrame(f); });
  const THREE = await import('three');
  const rc = new THREE.Raycaster();
  const out = [];
  for (const s of pts) {
    const [px, py] = s.split(',').map(Number);
    rc.setFromCamera(new THREE.Vector2(px / W * 2 - 1, 1 - py / H * 2), g.camera);
    const hits = rc.intersectObjects(g.scene.children, true).filter(h => h.object.visible && h.object.material && h.object.material.type !== 'ShaderMaterial').slice(0, 3);
    out.push({ px: s, hits: hits.map(h => {
      const o = h.object, gi = o.geometry, ix = gi.index, pa = gi.attributes.position;
      const tri = [];
      if (h.face) for (const v of [h.face.a, h.face.b, h.face.c]) tri.push(new THREE.Vector3(pa.getX(v), pa.getY(v), pa.getZ(v)).applyMatrix4(o.matrixWorld).toArray().map(n => +n.toFixed(1)));
      // (walls and roofs: packed numbers, see buildings.worker.js Pack)
      const ex = gi.attributes.fex && h.face ? [0, 1, 2, 3].map(k => +gi.attributes.fex.array[h.face.a * 4 + k].toFixed(2)) : null;
      return { name: o.name || o.parent?.name || o.type, mat: o.material.name || o.material.type, d: +h.distance.toFixed(1), pt: h.point.toArray().map(n => +n.toFixed(1)), face: h.faceIndex, tri, fex: ex };
    }) });
  }
  return { cam: g.camera.position.toArray().map(n => +n.toFixed(1)), out };
}, p, vfov(p.fov || 80), pts, W, H);
console.log(JSON.stringify(res, null, 1));
await browser.close();
