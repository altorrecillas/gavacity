// A video of the loading screen as a player sees it: the page loads, the title comes in, the city builds, the
// live background runs through its shots while the mouse drifts over it, a key is pressed and the game appears.
//   GL=gpu node shot/loading_video.mjs tour/loading_video [seconds at "press any key" = 26] [w = 1280] [h = 720]
// GL=gpu, because headless Vulkan has no WebGL2 in workers and the background would draw on the page's thread.
// Frames come from the compositor (CDP screencast) into <out>/frames/, then Chromium replays them in real time
// onto a canvas and records it with MediaRecorder (H.264) -> <out>/loading.mp4. No ffmpeg needed.
import puppeteer from 'puppeteer-core';
import { GL_ARGS } from './gl.mjs';
import fs from 'fs';

const outDir = process.argv[2] || 'tour/loading_video';
const hold = +(process.argv[3] || 26);
const W = +(process.argv[4] || 1280), H = +(process.argv[5] || 720);
const frameDir = `${outDir}/frames`;
fs.rmSync(frameDir, { recursive: true, force: true });
fs.mkdirSync(frameDir, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: 'new', args: ['--no-sandbox', ...GL_ARGS] });
const page = await browser.newPage();
page.on('pageerror', e => console.log('[pageerror]', e.message));
await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
const cdp = await page.createCDPSession();
const frames = [];
cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
  const i = frames.length;
  frames.push(metadata.timestamp);
  fs.writeFile(`${frameDir}/${String(i).padStart(5, '0')}.jpg`, Buffer.from(data, 'base64'), () => {});
  cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: W, maxHeight: H, everyNthFrame: 1 });

// the mouse wanders slowly (the title leans, the background follows)
let wander = true;
(async () => {
  const t0 = Date.now();
  while (wander) {
    const t = (Date.now() - t0) / 1000;
    await page.mouse.move(W * (0.5 + 0.38 * Math.sin(t * 0.33)), H * (0.5 + 0.3 * Math.sin(t * 0.21 + 1))).catch(() => {});
    await sleep(40);
  }
})();

const tLoad = Date.now();
await page.goto(`http://127.0.0.1:8123/index.html?n=${Date.now()}`, { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => document.getElementById('loading').classList.contains('ready'), { timeout: 180000, polling: 200 });
console.log(`ready after ${((Date.now() - tLoad) / 1000).toFixed(1)} s, holding ${hold} s`);
await sleep(hold * 1000);
wander = false;
await sleep(100);
await page.keyboard.press('Enter');
await sleep(4500);
await cdp.send('Page.stopScreencast');
await sleep(500);
console.log(`${frames.length} frames, ${((frames.at(-1) - frames[0])).toFixed(1)} s`);

// replay in real time and record
const rec = await browser.newPage();
await rec.setViewport({ width: W, height: H });
await rec.goto('http://127.0.0.1:8123/index.html?nogl&holdload', { waitUntil: 'domcontentloaded' }).catch(() => {});
await rec.setContent(`<canvas id="c" width="${W}" height="${H}"></canvas>`);
const base = `http://127.0.0.1:8123/tools/review/${frameDir}/`;
const mp4 = await rec.evaluate(async (times, base, W, H) => {
  const c = document.getElementById('c'), g = c.getContext('2d');
  const stream = c.captureStream(0), track = stream.getVideoTracks()[0];
  const mr = new MediaRecorder(stream, { mimeType: 'video/mp4;codecs=avc1.640028', videoBitsPerSecond: 5e6 });
  const chunks = [];
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const name = (i) => base + String(i).padStart(5, '0') + '.jpg';
  const load = (i) => fetch(name(i)).then(r => r.blob()).then(b => createImageBitmap(b));
  const q = [];
  for (let i = 0; i < Math.min(8, times.length); i++) q.push(load(i));
  mr.start();
  const t0 = performance.now(), s0 = times[0];
  for (let i = 0; i < times.length; i++) {
    const bm = await q.shift();
    if (i + 8 < times.length) q.push(load(i + 8));
    const due = t0 + (times[i] - s0) * 1000;
    const wait = due - performance.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    g.drawImage(bm, 0, 0, W, H); bm.close();
    track.requestFrame();
  }
  await new Promise(r => setTimeout(r, 200));
  const done = new Promise(r => { mr.onstop = r; });
  mr.stop(); await done;
  const buf = new Uint8Array(await new Blob(chunks, { type: 'video/mp4' }).arrayBuffer());
  let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(s);
}, frames, base, W, H);
fs.writeFileSync(`${outDir}/loading.mp4`, Buffer.from(mp4, 'base64'));
console.log(`${outDir}/loading.mp4 ${(fs.statSync(`${outDir}/loading.mp4`).size / 1e6).toFixed(1)} MB`);
await browser.close();
