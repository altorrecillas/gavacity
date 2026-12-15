// Traffic in the running map (?trafico=1: src/world/roadGraph.js, src/world/traffic.js). At four places (the
// centre, the roundabout of the riera de Sant Llorenç, the avinguda del Mar, a junction with traffic lights) the
// traffic runs for SECS seconds of real frames while every update is checked:
//   · no two cars overlap (their oriented boxes)          · every car on a lane piece is on its lane, its way
//   · no car crosses a stop line on red                   · the first car stopped at a light has it red or amber
//   · nobody stays stuck (stopped > 30 s not for a light) · the cost: CPU ms per update (simulation + instances)
// and the draw calls with and without the traffic. Then a street-level and an overhead screenshot of each place,
// and one in a phone's screen (844×390, low quality) at the centre.
// usage (from tools/review/trafico; the map served at BASE, http://127.0.0.1:8151 by default):
//   flock /tmp/claude-1000/gc-pruebas.lock nice -n 15 node trafico.mjs [outdir]       SECS=25 ONLY=centro MOBILE=0
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { GL_ARGS } from '../shot/gl.mjs';
const require = createRequire(new URL('../shot/package.json', import.meta.url));
const puppeteer = require('puppeteer-core');

const BASE = process.env.BASE || 'http://127.0.0.1:8151';
const OUT = process.argv[2] || new URL('capturas/', import.meta.url).pathname;
const SECS = +(process.env.SECS || 25);
fs.mkdirSync(OUT, { recursive: true });
// x, z: the place; street: where the street-level camera stands (null: on the kerb of the nearest lane, 26 m
// before the place, looking at it); signal: put it 24 m before the stop line of the nearest traffic light
const SITES = [
  { name: 'centro', x: -880, z: -1400 },
  { name: 'rotonda', x: -460, z: -1662 },
  { name: 'avmar', x: -95, z: 420 },
  { name: 'semaforo', x: -695, z: -1335, signal: true },
];

async function open(W, H, query) {
  const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS, `--window-size=${W},${H}`] });
  const page = await browser.newPage();
  await page.setViewport({ width: W, height: H });
  const log = [];
  page.on('pageerror', (e) => log.push('[pageerror] ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') log.push('[error] ' + m.text().slice(0, 300)); });
  const s = SITES[0];
  await page.goto(`${BASE}/index.html?trafico=1&cam=${s.x},-60,${s.z + 40},0,-1.0&pr=1&nogate${query}`, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction('window.__ready === true', { timeout: 900000, polling: 1000 });
  await page.evaluate(installProbe);
  return { browser, page, log };
}

// in the page: wraps traffic.update with the checks; window.__tp holds the counters of the current place
async function installProbe() {
  const g = window.__game, tr = g.traffic, G = g.roadGraph;
  const { signalState, LIGHT } = await import('/src/world/roadGraph.js');
  const { propUniforms } = await import('/src/world/props.js');
  const P = window.__tp = {};
  P.reset = () => Object.assign(P, { frames: 0, ms: [], msDraw: [], overlaps: 0, pairs: new Set(), offLane: 0, worstOff: 0, wrongWay: 0,
    redRun0: tr.stats.redRun, lightOk: 0, lightBad: [], maxStuck: 0, moving: 0, samples: 0, spawned0: tr.stats.spawned, why0: { ...tr.stats.why } });
  P.reset();
  const tmp = {};
  const obb = (a, b) => {
    for (const [hx, hz] of [[a.hx, a.hz], [-a.hz, a.hx], [b.hx, b.hz], [-b.hz, b.hx]]) {
      const pa = Math.abs(a.len / 2 * (a.hx * hx + a.hz * hz)) + Math.abs(a.wid / 2 * (-a.hz * hx + a.hx * hz));
      const pb = Math.abs(b.len / 2 * (b.hx * hx + b.hz * hz)) + Math.abs(b.wid / 2 * (-b.hz * hx + b.hx * hz));
      if (Math.abs((b.x - a.x) * hx + (b.z - a.z) * hz) > pa + pb - 0.12) return false;
    }
    return true;
  };
  const upd = tr.update.bind(tr);
  tr.update = (dt, focus, ext) => {
    upd(dt, focus, ext);
    P.frames++;
    P.ms.push(tr.stats.ms); P.msDraw.push(tr.stats.msDraw);
    if (P.frames % 3) return;
    const cars = tr.cars.filter((c) => c.alive), t = propUniforms.uTime.value;
    for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i], b = cars[j];
      if (a.level !== b.level || (a.x - b.x) ** 2 + (a.z - b.z) ** 2 > 49) continue;
      if (obb(a, b)) { P.overlaps++; P.pairs.add(Math.min(a.i, b.i) + '-' + Math.max(a.i, b.i)); }
    }
    for (const c of cars) {
      P.samples++; if (c.v > 1) P.moving++;
      if (c.wait !== 1) P.maxStuck = Math.max(P.maxStuck, c.stuck);
      if (c.kind === 0 && c.u > c.len && c.u < G.pieceLen(c.g) - 1) {
        const p = G.lanePoint(c.g, c.lane, c.u - c.len / 2, tmp);
        const off = Math.hypot(p.x - c.x, p.z - c.z) - Math.abs(c.side);
        P.worstOff = Math.max(P.worstOff, off);
        if (off > 0.6) P.offLane++;
        if (p.hx * c.hx + p.hz * c.hz < 0.5) P.wrongWay++;
      }
      // the first car stopped at a stop line (nothing ahead of it for 8 m) because of a light: is it red or amber?
      if (c.kind === 0 && c.wait === 1 && c.v < 0.2 && c.blocker < 0) {
        const st = G.stopsOf(c.g);
        for (const s of st) {
          const d = s.u - c.u;
          if (d < -0.6 || d > 2.5) continue;
          const state = signalState(s.phase, t), before = signalState(s.phase, t - 1.0);
          if (state !== LIGHT.GREEN || before !== LIGHT.GREEN) P.lightOk++;
          else P.lightBad.push({ car: c.i, x: +c.x.toFixed(1), z: +c.z.toFixed(1), phase: s.phase });
          break;
        }
      }
    }
  };
  // draw calls of the last render (the main pass)
  const r0 = g.renderer.render.bind(g.renderer);
  g.renderer.render = (s, c) => { r0(s, c); P.calls = g.renderer.info.render.calls; P.tris = g.renderer.info.render.triangles; };
  P.trafficCalls = () => tr.group.children.filter((m) => m.visible && m.count > 0).length;
  // places
  P.go = (x, y, z, yaw, pitch) => g.fly.set(x, y, z, yaw, pitch);
  P.ground = (x, z) => g.terrain.heightAt(x, z);
  P.idle = () => g.buildings.idle(g.camera) && g.streets.idle(g.camera);
  // street level: over the street, `back` m before point (x, z) (or a light's stop line), looking ahead
  P.streetView = (x, z, back, signal) => {
    let gid, lane, u;
    if (signal) {
      let best = null;
      for (const s of G.signals) { const d = Math.hypot(s.stopX - x, s.stopZ - z); if (!best || d < best.d) best = { d, s }; }
      gid = best.s.group; lane = 0; u = best.s.u; P.signal = best.s;
    } else {
      const n = G.nearestLane(x, z, 0, 0, 40, {}, { cars: true });
      gid = n.group; lane = n.lane; u = n.u;
    }
    const L = G.lanePoint(gid, lane, u, {});
    const e = gid >> 1;
    // over the middle of the carriageway (lane offsets run from the way's centre line), above the roofs of the cars
    // going under it (on the pavement it stood in walls and trees in the narrow streets); `back` m straight back
    // from the point (a stop line often ends a short piece)
    const off = -G.laneOffset(gid, lane);
    const cx = L.x - L.hz * off - L.hx * back, cz = L.z + L.hx * off - L.hz * back;
    const T = G.lanePoint(gid, lane, u, {});
    const yaw = Math.atan2(-(T.x - cx), -(T.z - cz));
    g.fly.set(cx, P.ground(cx, cz) + 3.2, cz, yaw, -0.1);
    return { x: +cx.toFixed(1), z: +cz.toFixed(1), street: G.names[G.edgeName[e]] || '' };
  };
}

const frames = (page, n) => page.evaluate((n) => new Promise((r) => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
const waitIdle = (page) => page.waitForFunction(() => window.__tp.idle(), { polling: 250, timeout: 600000 });
const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };

const report = [];
let bad = 0;
const fail = (msg) => { bad++; report.push('  FALLA: ' + msg); };

if (process.env.ONLY !== 'mobile') {
  const { browser, page, log } = await open(1280, 720, '');
  for (const s of SITES) {
    if (process.env.ONLY && process.env.ONLY !== s.name) continue;
    // overhead first (streams the whole place in), then let it run
    await page.evaluate((s) => { const P = window.__tp; P.go(s.x, P.ground(s.x, s.z) + 48, s.z + 40, 0, -0.9); }, s);
    await waitIdle(page);
    await frames(page, 30);
    await page.evaluate(() => window.__tp.reset());
    const t0 = Date.now();
    while (Date.now() - t0 < SECS * 1000) await frames(page, 60);
    const r = await page.evaluate(() => {
      const P = window.__tp, tr = window.__game.traffic;
      const why = {}; for (const k in tr.stats.why) why[k] = tr.stats.why[k] - (P.why0[k] || 0);
      return { frames: P.frames, ms: P.ms, msDraw: P.msDraw, overlaps: P.overlaps, pairs: [...P.pairs], offLane: P.offLane, worstOff: P.worstOff, wrongWay: P.wrongWay,
        redRun: tr.stats.redRun - P.redRun0, lightOk: P.lightOk, lightBad: P.lightBad.slice(0, 5), nLightBad: P.lightBad.length, maxStuck: P.maxStuck,
        moving: P.moving / Math.max(1, P.samples), cars: tr.count, spawned: tr.stats.spawned - P.spawned0, why, tier: window.__game.quality.tier };
    });
    await page.screenshot({ path: `${OUT}/${s.name}_cenital.jpg`, type: 'jpeg', quality: 85 });
    // draw calls with and without the traffic, same frame and view
    const dc = await page.evaluate(async () => {
      const P = window.__tp, tr = window.__game.traffic;
      const wait = (n) => new Promise((res) => { let k = 0; const f = () => (++k >= n ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); });
      await wait(3); const on = P.calls, tOn = P.tris, own = P.trafficCalls();
      tr.group.visible = false; await wait(3); const off = P.calls, tOff = P.tris; tr.group.visible = true; await wait(2);
      return { on, off, own, trisOn: tOn, trisOff: tOff };
    });
    // street level
    const view = await page.evaluate((s) => window.__tp.streetView(s.x, s.z, s.signal ? 24 : 26, s.signal), s);
    await waitIdle(page);
    if (s.signal) {
      // wait for the light to be red with a car stopped at it (up to one cycle), then take the picture
      await page.evaluate(async () => {
        const { signalState } = await import('/src/world/roadGraph.js');
        const { propUniforms } = await import('/src/world/props.js');
        const P = window.__tp, tr = window.__game.traffic, sg = P.signal, t0 = performance.now();
        await new Promise((res) => {
          const f = () => {
            const red = signalState(sg.phase, propUniforms.uTime.value) === 2;
            const queued = tr.cars.some((c) => c.alive && c.kind === 0 && c.g === sg.group && c.v < 0.2 && c.wait === 1 && sg.u - c.u > -1 && sg.u - c.u < 7);
            if ((red && queued && signalState(sg.phase, propUniforms.uTime.value + 4) === 2) || performance.now() - t0 > 75000) res(); else requestAnimationFrame(f);
          };
          f();
        });
      });
    }
    await frames(page, 20);
    await page.screenshot({ path: `${OUT}/${s.name}_calle.jpg`, type: 'jpeg', quality: 88 });
    const st = s.signal ? await page.evaluate(async () => {
      const { signalState } = await import('/src/world/roadGraph.js');
      const { propUniforms } = await import('/src/world/props.js');
      const P = window.__tp, sg = P.signal, tr = window.__game.traffic;
      return { light: ['verde', 'ámbar', 'rojo'][signalState(sg.phase, propUniforms.uTime.value)], stopped: tr.cars.filter((c) => c.alive && c.kind === 0 && c.g === sg.group && c.v < 0.2 && c.wait === 1).length };
    }) : null;

    const ms = r.ms.map((v, i) => v + r.msDraw[i]);
    report.push(`${s.name} (${r.tier}): ${r.frames} actualizaciones en ${SECS} s · ${r.cars} coches · en marcha ${(r.moving * 100).toFixed(0)} % · aparecidos ${r.spawned} · retirados ${JSON.stringify(r.why)}`);
    report.push(`  solapes ${r.overlaps} (${r.pairs.join(' ') || '-'}) · fuera del carril ${r.offLane} (peor ${r.worstOff.toFixed(2)} m) · al revés ${r.wrongWay} · rojos saltados ${r.redRun} · parados en semáforo en rojo/ámbar ${r.lightOk}, en verde ${r.nLightBad} · parado más tiempo ${r.maxStuck.toFixed(0)} s`);
    report.push(`  coste CPU por fotograma: media ${mean(ms).toFixed(3)} ms, p95 ${pct(ms, 0.95).toFixed(2)} ms, máx ${pct(ms, 1).toFixed(2)} ms (simulación ${mean(r.ms).toFixed(3)} + instancias ${mean(r.msDraw).toFixed(3)}; el reloj del navegador va a saltos de 0,1 ms) · llamadas de dibujo ${dc.on} con tráfico, ${dc.off} sin él (${dc.own} del tráfico), triángulos +${((dc.trisOn - dc.trisOff) / 1000).toFixed(0)}k`);
    report.push(`  calle: ${view.street} desde (${view.x}, ${view.z})${st ? ` · el semáforo está en ${st.light}, ${st.stopped} coches parados ante él` : ''}`);
    if (r.overlaps) fail(`${s.name}: coches que se solapan`);
    if (r.offLane > 2 || r.wrongWay) fail(`${s.name}: coches fuera de su carril o al revés`);
    if (r.redRun) fail(`${s.name}: ${r.redRun} rojos saltados`);
    if (r.nLightBad) fail(`${s.name}: coches parados ante un semáforo en verde ${JSON.stringify(r.lightBad)}`);
    if (r.maxStuck > 40) fail(`${s.name}: un coche parado ${r.maxStuck.toFixed(0)} s`);
    if (r.moving < 0.35) fail(`${s.name}: sólo ${(r.moving * 100).toFixed(0)} % en marcha`);
    console.log(report.slice(-6).join('\n'));
  }
  for (const l of log) { report.push(l); bad++; }
  await browser.close();
}

if (process.env.MOBILE !== '0' && (!process.env.ONLY || process.env.ONLY === 'mobile')) {
  // a phone in landscape at low quality: the centre at street level
  const { browser, page, log } = await open(844, 390, '&q=low');
  const s = SITES[0];
  const view = await page.evaluate((s) => window.__tp.streetView(s.x, s.z, 26, false), s);
  await waitIdle(page);
  await page.evaluate(() => window.__tp.reset());
  await frames(page, 600);
  const r = await page.evaluate(() => { const P = window.__tp; return { ms: P.ms.map((v, i) => v + P.msDraw[i]), overlaps: P.overlaps, cars: window.__game.traffic.count, max: window.__game.traffic.max, calls: P.calls, own: P.trafficCalls(), tier: window.__game.quality.tier }; });
  await page.screenshot({ path: `${OUT}/movil_centro.jpg`, type: 'jpeg', quality: 88 });
  report.push(`móvil 844×390 (${r.tier}): ${r.cars}/${r.max} coches · coste media ${mean(r.ms).toFixed(3)} ms, p95 ${pct(r.ms, 0.95).toFixed(2)} ms · llamadas ${r.calls} (${r.own} del tráfico) · solapes ${r.overlaps} · ${view.street}`);
  if (r.overlaps) fail('móvil: coches que se solapan');
  for (const l of log) { report.push(l); bad++; }
  await browser.close();
}

console.log('\n' + report.join('\n'));
fs.writeFileSync(`${OUT}/informe.txt`, report.join('\n') + '\n');
console.log(bad ? `\n${bad} fallos` : '\ntodo bien');
process.exit(bad ? 1 : 0);
