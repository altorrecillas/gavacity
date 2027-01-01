import { Q } from '../core/quality.js';
import { frameCap } from '../core/frameCap.js';

// Drop the CPU copy of a geometry's vertex and index arrays once WebGL has uploaded them.
// three.js keeps them by default: for the whole town that was ~680 MB of JS memory duplicating what the GPU holds.
// Compute bounding volumes before calling this; nothing may read geometry.attributes.*.array afterwards
// (the arrays come back only by rebuilding the chunk, e.g. after a WebGL context loss).
// &keepgeo keeps them (debug raycasts: tools/review/shot/probe.mjs).
const KEEP = typeof location !== 'undefined' && new URLSearchParams(location.search).has('keepgeo');
function drop() { this.array = null; }
export function gpuOnly(geo) {
  if (KEEP) return geo;
  for (const a of Object.values(geo.attributes)) a.onUpload(drop);
  if (geo.index) geo.index.onUpload(drop);
  return geo;
}

// After a WebGL context loss three.js re-uploads every geometry from its arrays: one whose arrays were dropped
// must be rebuilt instead (Buildings / Streets rebuildLost()).
export function lostGeometry(geo) {
  if (!geo) return false;
  if (geo.index && geo.index.array === null) return true;
  for (const a of Object.values(geo.attributes)) if (a.array === null) return true;
  return false;
}

// The same for a mesh, or one that was still waiting for its frame (uploadNextFrame): the loss took it out of the queue
// (render/contextLoss.js disposes every geometry) and nobody would ever show it.
export function lostMesh(m) { return !!m && (!!m.userData.spreadGone || lostGeometry(m.geometry)); }

// A mesh is uploaded to the GPU only when it is first drawn, so the arrays of chunks that never came into view
// would stay in memory. Skip frustum culling for the first frame: every new mesh is drawn (and uploaded) once.
//
// Spread over frames: the workers hand over chunks in batches (six to eight at a time, and hundreds of them while the
// town fills in at start-up). Drawing and uploading a whole batch in one frame was a visible hitch on phones (up to
// 57 ms at 4× CPU throttle: gavacircuit tools/test/fluidez.mjs). A mesh handed over with { spread: true } is added
// hidden and shown when the per-frame budget (bytes and meshes, by quality tier) allows, in arrival order (the
// workers send nearest first). A caller that toggles the mesh's visibility itself must not use spread.
function afterFirst() { this.frustumCulled = true; delete this.onAfterRender; }
const BUDGET = { low: [1.0e6, 3], medium: [2.0e6, 4], high: [4.0e6, 8], ultra: [8.0e6, 14] };
const waiting = [];
let pumping = false;
function bytesOf(geo) {
  let b = geo.index && geo.index.array ? geo.index.array.byteLength : 0;
  for (const a of Object.values(geo.attributes)) if (a.array) b += a.array.byteLength;
  return b;
}
// (at the pace of the drawing: one batch per frame drawn, not per screen refresh: core/frameCap.js)
const pumpCap = frameCap();
function pump(now) {
  if (!pumpCap(now)) { requestAnimationFrame(pump); return; }
  pumping = false;
  const [maxB, maxN] = BUDGET[Q.tier] || BUDGET.high;
  let b = 0, n = 0;
  while (waiting.length && n < maxN && (n === 0 || b < maxB)) {
    const m = waiting.shift();
    if (!m.parent || m.userData.spreadGone) continue;      // dropped (or disposed) before its turn
    m.visible = true; delete m.userData.spread;
    b += bytesOf(m.geometry); n++;
  }
  if (waiting.length) { pumping = true; requestAnimationFrame(pump); }
}
function gone() { this.userData.spreadGone = true; }
export function uploadNextFrame(mesh, { spread = false } = {}) {
  mesh.frustumCulled = false;
  mesh.onAfterRender = afterFirst;
  if (spread && typeof requestAnimationFrame === 'function') {
    mesh.visible = false; mesh.userData.spread = true;
    mesh.geometry.addEventListener('dispose', gone.bind(mesh));
    waiting.push(mesh);
    if (!pumping) { pumping = true; requestAnimationFrame(pump); }
  }
  return mesh;
}
// drawn at least once since uploadNextFrame, so on the GPU (a null mesh has nothing to wait for)
export function uploaded(m) { return !m || (!m.userData.spread && m.frustumCulled); }
// meshes still waiting for their frame, anywhere (Buildings / Streets idle() and done wait on 0)
export function uploadsWaiting() {
  let n = 0;
  for (const m of waiting) if (m.parent && !m.userData.spreadGone) n++;
  return n;
}
// meshes still waiting for their frame within r m of (x, z) (needs geometry.boundingSphere): a game waits on 0
// before showing a place it has just loaded
export function uploadsPending(x, z, r = 300) {
  let n = 0;
  for (const m of waiting) {
    if (!m.parent || m.userData.spreadGone) continue;
    const s = m.geometry.boundingSphere, e = m.matrix.elements, k = e[0];     // (moved and scaled, never turned)
    if (!s || Math.hypot(s.center.x * k + e[12] - x, s.center.z * k + e[14] - z) < r + s.radius * k) n++;
  }
  return n;
}
