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

// A mesh is uploaded to the GPU only when it is first drawn, so the arrays of chunks that never came into view
// would stay in memory. Skip frustum culling for the first frame: every new mesh is drawn (and uploaded) once.
function afterFirst() { this.frustumCulled = true; delete this.onAfterRender; }
export function uploadNextFrame(mesh) {
  mesh.frustumCulled = false;
  mesh.onAfterRender = afterFirst;
  return mesh;
}
