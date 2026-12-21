// memory breakdown probe: node mem.mjs [x z heading] [extra url params]
// PORT=8151: another server (default 8123)
// Reports, after boot: V8 heap of the page and each worker (JS objects + ArrayBuffer backing stores),
// CPU-side geometry bytes per scene group, bytes still held by the loaded packs, GPU texture estimate,
// and resident memory of the renderer and GPU processes (what a phone's tab-kill limit looks at).
import puppeteer from 'puppeteer-core';
import { execSync } from 'child_process';
import { GL_ARGS } from './gl.mjs';
const [x = '-1086', z = '-1330', h = '0', extra = ''] = process.argv.slice(2);
const vram = () => { try { return +execSync('nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits').toString().trim(); } catch (e) { return null; } };
const vram0 = vram();
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', ...GL_ARGS, '--window-size=1920,1080', '--js-flags=--expose-gc'] });
const page = await browser.newPage(); await page.setViewport({ width: 1920, height: 1080 });
const t0 = Date.now();
await page.goto(`http://127.0.0.1:${process.env.PORT || 8123}/index.html?cam=${x},-2.5,${z},${-h * Math.PI / 180},0&fov=70&pr=1${extra}`, { waitUntil: 'load', timeout: 180000 });
await page.waitForFunction('window.__ready === true', { timeout: 240000, polling: 500 });
const bootS = (Date.now() - t0) / 1000;
await page.evaluate(async () => { for (let i = 0; i < 30; i++) await new Promise((r) => requestAnimationFrame(r)); if (window.gc) { gc(); gc(); } });
const MB = (b) => Math.round(b / 1e5) / 10;
const heap = async (cdp) => { await cdp.send('HeapProfiler.collectGarbage').catch(() => {}); const u = await cdp.send('Runtime.getHeapUsage'); return { usedMB: MB(u.usedSize), backingMB: MB(u.backingStorageSize || 0) }; };
const main = await heap(await page.target().createCDPSession());
const workers = [];
for (const w of page.workers()) { try { workers.push({ url: w.url().split('/').pop(), ...(await heap(w.client)) }); } catch (e) { workers.push({ url: w.url(), err: String(e) }); } }
const scene = await page.evaluate(() => {
  const g = window.__game; const seen = new Set(); const by = {}; const R = g.renderer;
  const bytesOf = (geo) => { let b = 0; for (const a of Object.values(geo.attributes)) { const arr = a.isInterleavedBufferAttribute ? a.data.array : a.array; if (arr && !seen.has(arr)) { seen.add(arr); b += arr.byteLength; } }
    if (geo.index && geo.index.array && !seen.has(geo.index.array)) { seen.add(geo.index.array); b += geo.index.array.byteLength; } return b; };
  for (const top of g.scene.children) {
    const k = top.name || top.type; const e = by[k] || (by[k] = { meshes: 0, geomMB: 0, inst: 0 });
    top.traverse((o) => { if (!o.geometry) return; e.meshes++; e.geomMB += bytesOf(o.geometry) / 1e6;
      if (o.isInstancedMesh) { e.inst += o.count; for (const a of [o.instanceMatrix, o.instanceColor]) if (a && !seen.has(a.array)) { seen.add(a.array); e.geomMB += a.array.byteLength / 1e6; } } });
    e.geomMB = Math.round(e.geomMB * 10) / 10;
  }
  const packBytes = (p) => p && p.arrays ? Object.values(p.arrays).reduce((s, a) => s + (a && a.byteLength || 0), 0) / 1e6 : 0;
  const packs = { buildings: packBytes(g.buildings.pack), sidewalks: packBytes(g.streets.sw), vectors: packBytes(g.streets.vec), walls: packBytes(g.streets.walls), marks: packBytes(g.streets.marks), omarks: packBytes(g.streets.omarks),
    trees: packBytes(g.trees.pack), cars: packBytes(g.cars.pack), props: packBytes(g.props.pack) };
  for (const k in packs) packs[k] = Math.round(packs[k] * 10) / 10;
  const t = g.terrain; const hf = t.near;
  const terrainArr = Math.round(((hf.h && hf.h.byteLength) || 0) / 1e5) / 10;
  // GPU texture estimate: walk every material uniform / map once
  const texs = new Set(); let texMB = 0;
  const addTex = (v) => { if (!v || !v.isTexture || texs.has(v)) return; texs.add(v); const im = v.image; if (!im) return;
    const w = im.width || 0, hh = im.height || 0, d = im.depth || 1; const bpp = v.type === 1015 ? 16 : v.type === 1016 ? 8 : v.type === 1009 || v.type === 1003 ? 4 : 4; texMB += w * hh * d * bpp * (v.generateMipmaps !== false && v.minFilter >= 1007 ? 1.33 : 1) / 1e6; };
  g.scene.traverse((o) => { const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of ms) { for (const v of Object.values(m)) addTex(v); if (m.uniforms) for (const u of Object.values(m.uniforms)) addTex(u && u.value); if (m.userData && m.userData.shader) for (const u of Object.values(m.userData.shader.uniforms || {})) addTex(u && u.value); } });
  return { by, packs, terrainArrMB: terrainArr, texCount: texs.size, texMB: Math.round(texMB), info: { geoms: R.info.memory.geometries, textures: R.info.memory.textures, programs: R.info.programs ? R.info.programs.length : null } };
});
// resident memory of the renderer + GPU processes
const pid = browser.process().pid; let procs = [];
try {
  const out = execSync(`ps -o pid=,rss=,args= --ppid ${pid}`).toString().trim().split('\n');
  for (const l of out) { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/); if (!m) continue; const type = (m[3].match(/--type=([\w-]+)/) || [])[1] || 'browser';
    if (type === 'zygote') { const kids = execSync(`ps -o rss=,args= --ppid ${m[1]}`).toString().trim().split('\n'); for (const k of kids) { const mm = k.trim().match(/^(\d+)\s+(.*)$/); if (mm) procs.push({ type: (mm[2].match(/--type=([\w-]+)/) || [])[1] || 'zygote-child', rssMB: Math.round(+mm[1] / 1024) }); } }
    else procs.push({ type, rssMB: Math.round(+m[2] / 1024) }); }
} catch (e) { procs = [{ err: String(e) }]; }
const vramMB = vram() - vram0;
console.log(JSON.stringify({ bootS, vramMB, main, workers, ...scene, procs }, null, 1));
await browser.close();
