// Edificios lejanos: cuenta lo que dibuja el mapa y saca fotos repetibles, para comparar dos versiones.
//   node mide.mjs <carpeta de una versión> <carpeta de salida> [calidad = high] [poses = todas | r1,a2…]
//   FOTOS=0 no saca fotos · EXTRA="&ao=0" más parámetros · MOVIL=1 pantalla de 844×390 ×3 táctil · AHORCA=4 procesador
//   frenado al medir los ms · POSES=otro.json · W=1280 H=720 · MIRA="expresión" la evalúa en cada pose y no mide
// Sirve él mismo la carpeta (no hace falta otro servidor). En cada pose, con todo montado y el tiempo parado (viento,
// agua, exposición): llamadas y triángulos por pasada y por grupo de la escena, memoria de búferes en la gráfica (todo
// lo que pasa por gl.bufferData) y ms de procesador de renderer.render(). Escribe <salida>/medidas.json y <pose>.png.
// compara.py compara las fotos de dos salidas.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const puppeteer = (await import('../shot/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js')).default;
const { GL_ARGS } = await import('../shot/gl.mjs');
const [raiz, salida, q = 'high', cuales = ''] = process.argv.slice(2);
if (!raiz || !salida) { console.error('uso: node mide.mjs <carpeta> <salida> [calidad] [poses]'); process.exit(2); }
fs.mkdirSync(salida, { recursive: true });
const TIPO = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.gz': 'application/octet-stream', '.woff2': 'font/woff2' };
const srv = http.createServer((req, res) => {
  const f = path.join(raiz, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!f.startsWith(path.resolve(raiz)) && !f.startsWith(raiz)) { res.writeHead(403).end(); return; }
  fs.stat(f, (e, st) => {
    if (e || !st.isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': TIPO[path.extname(f)] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}/`;
let poses = JSON.parse(fs.readFileSync(process.env.POSES || path.join(AQUI, 'poses.json'), 'utf8'));
if (cuales) poses = poses.filter((p) => cuales.split(',').includes(p.id));
const MOVIL = !!process.env.MOVIL;
const vp = MOVIL ? { width: 844, height: 390, deviceScaleFactor: 3, hasTouch: true, isMobile: true } : { width: +(process.env.W || 1280), height: +(process.env.H || 720), deviceScaleFactor: 1 };
const browser = await puppeteer.launch({ protocolTimeout: 600000, executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, `--window-size=${vp.width},${vp.height}`, '--js-flags=--expose-gc'] });
const page = await browser.newPage();
await page.setViewport(vp);
if (MOVIL) await page.setUserAgent('Mozilla/5.0 (Linux; Android 14; CPH2581) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36');
const errores = [];
page.on('pageerror', (e) => errores.push('[pageerror] ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' || (m.type() === 'warning' && !/GPU stall|fallback|powerPreference/.test(m.text()))) errores.push(`[${m.type()}] ${m.text()}`); });
// bytes de búferes vivos en la gráfica, y el más grande subido en un solo fotograma
await page.evaluateOnNewDocument(() => {
  const P = WebGL2RenderingContext.prototype, B = window.__buf = { vivos: new Map(), total: 0, pico: 0, fotograma: 0, mayorFotograma: 0 };
  const at = new Map(), bind = P.bindBuffer, data = P.bufferData, del = P.deleteBuffer;
  P.bindBuffer = function (t, b) { at.set(t, b); return bind.call(this, t, b); };
  P.bufferData = function (t, d, ...r) {
    const n = typeof d === 'number' ? d : d ? (r.length > 2 && r[2] ? r[2] * d.BYTES_PER_ELEMENT : d.byteLength) : 0, b = at.get(t);
    if (b) { B.total += n - (B.vivos.get(b) || 0); B.vivos.set(b, n); B.pico = Math.max(B.pico, B.total); B.fotograma += n; }
    return data.call(this, t, d, ...r);
  };
  P.deleteBuffer = function (b) { if (b && B.vivos.has(b)) { B.total -= B.vivos.get(b); B.vivos.delete(b); } return del.call(this, b); };
  const f = () => { B.mayorFotograma = Math.max(B.mayorFotograma, B.fotograma); B.fotograma = 0; requestAnimationFrame(f); };
  requestAnimationFrame(f);
});
const t0 = Date.now();
await page.goto(`${base}index.html?cam=${poses[0].cam.join(',')}&q=${q}&ae=0&fps=0${MOVIL ? '' : '&pr=1'}${process.env.EXTRA || ''}`, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction('window.__ready === true', { timeout: 240000, polling: 200 });
const carga = (Date.now() - t0) / 1000;
await page.evaluate(async () => { const T = await import('three'); T.Timer.prototype.getElapsed = () => 5; });
const cdp = await page.target().createCDPSession();
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const filas = [];
for (const p of poses) {
  await page.evaluate((p) => {
    const g = window.__game, c = p.cam;
    g.fly.collide = false;
    g.fly.set(c[0], c[1] < 0 ? g.terrain.heightAt(c[0], c[2]) - c[1] : c[1], c[2], c[3], c[4]);
    g.camera.fov = p.fov || 66; g.camera.updateProjectionMatrix();
  }, p);
  await page.evaluate(() => new Promise((r) => { let n = 0; const f = () => { const g = window.__game; n = g.buildings.idle(g.camera) & g.streets.idle(g.camera) ? n + 1 : 0; if (n > 12) r(); else requestAnimationFrame(f); }; f(); }));
  await espera(250);
  if (process.env.MIRA) { console.log(p.id, JSON.stringify(await page.evaluate(process.env.MIRA))); if (!process.env.SIGUE) continue; }
  const m = await page.evaluate(async () => {
    const g = window.__game, R = g.renderer, por = {}, dib = R.renderBufferDirect, pinta = R.render;
    const grupo = (o) => { let n = o.name; for (let q = o; q && q.parent && q.parent !== g.scene; q = q.parent) n = q.parent.name || n; for (let q = o; q; q = q.parent) if (q.parent === g.scene) n = q.name || n; return (n || o.type).replace(/\d+$/, ''); };
    R.renderBufferDirect = function (cam, sc, geo, mat, o, gr) {
      const rt = R.getRenderTarget(), pas = cam.isOrthographicCamera && (mat.isMeshDepthMaterial || mat.isMeshDistanceMaterial) ? 'sombra' : mat.isMeshDepthMaterial ? 'previa' : cam === g.camera ? 'imagen' : 'otras';
      const k = pas + ' ' + (pas === 'otras' ? '' : grupo(o)), e = por[k] || (por[k] = [0, 0, 0]);
      const inst = geo.isInstancedBufferGeometry ? geo.instanceCount : o.isInstancedMesh ? o.count : 1;
      const todos = geo.index ? geo.index.count : geo.attributes.position.count;
      e[0]++; e[1] += (Math.max(0, Math.min(todos, geo.drawRange.start + geo.drawRange.count) - geo.drawRange.start) / 3) * inst; e[2] += geo.attributes.position ? geo.attributes.position.count * inst : 0;
      return dib.call(this, cam, sc, geo, mat, o, gr);
    };
    const fot = () => new Promise((r) => requestAnimationFrame(r));
    await fot(); for (const k in por) delete por[k]; await fot();
    R.renderBufferDirect = dib;
    return { por, buf: window.__buf.total, lista: Object.fromEntries(Object.entries(por).sort((a, b) => b[1][0] - a[1][0])) };
  });
  // ms de procesador de un fotograma entero de dibujo (sombra, previa e imagen), con el procesador frenado
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: +(process.env.AHORCA || 4) });
  m.ms = await page.evaluate(async () => {
    const g = window.__game, d = [];
    for (let i = 0; i < 40; i++) { await new Promise((r) => requestAnimationFrame(r)); const t = performance.now(); if (!g.ssao.render()) g.renderer.render(g.scene, g.camera); d.push(performance.now() - t); }
    d.sort((a, b) => a - b); return d[d.length >> 1];
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  if (process.env.FOTOS !== '0') {
    await page.evaluate(() => { for (const id of ['debug']) { const e = document.getElementById(id); if (e) e.style.display = 'none'; } });
    const b64 = await page.evaluate(async () => {
      const g = window.__game; await new Promise((r) => requestAnimationFrame(r));
      if (!g.ssao.render()) g.renderer.render(g.scene, g.camera);
      return g.renderer.domElement.toDataURL('image/png');
    });
    fs.writeFileSync(path.join(salida, p.id + '.png'), Buffer.from(b64.split(',')[1], 'base64'));
  }
  const suma = (f) => Object.entries(m.por).filter(([k]) => f(k)).reduce((s, [, v]) => [s[0] + v[0], s[1] + v[1], s[2] + v[2]], [0, 0, 0]);
  const todo = suma(() => true), edif = suma((k) => k.endsWith(' buildings'));
  filas.push({ id: p.id, ms: m.ms, buf: m.buf, todo, edif, por: m.lista });
  console.log(`${p.id.padEnd(18)} llamadas ${String(todo[0]).padStart(5)} (edificios ${String(edif[0]).padStart(4)})  tri ${(todo[1] / 1e6).toFixed(2)} M (${(edif[1] / 1e6).toFixed(2)})  búferes ${(m.buf / 1e6).toFixed(0)} MB  dibujar ${m.ms.toFixed(1)} ms`);
}
if (!filas.length) { await browser.close(); srv.close(); process.exit(0); }
const med = (f) => filas.reduce((s, r) => s + f(r), 0) / filas.length;
const pico = await page.evaluate(() => ({ pico: window.__buf.pico, mayorFotograma: window.__buf.mayorFotograma }));
console.log(`MEDIA ${q}${MOVIL ? ' móvil' : ''}: llamadas ${med((r) => r.todo[0]).toFixed(0)} (edificios ${med((r) => r.edif[0]).toFixed(0)})  tri ${(med((r) => r.todo[1]) / 1e6).toFixed(2)} M (${(med((r) => r.edif[1]) / 1e6).toFixed(2)})  búferes ${(med((r) => r.buf) / 1e6).toFixed(0)} MB (pico ${(pico.pico / 1e6).toFixed(0)}, ${(pico.mayorFotograma / 1e6).toFixed(1)} en un fotograma)  dibujar ${med((r) => r.ms).toFixed(1)} ms  carga ${carga.toFixed(1)} s`);
fs.writeFileSync(path.join(salida, 'medidas.json'), JSON.stringify({ q, MOVIL, carga, ...pico, filas, errores }, null, 1));
if (errores.length) console.log('ERRORES', errores.length, [...new Set(errores)].slice(0, 8).join('\n'));
await browser.close(); srv.close();
