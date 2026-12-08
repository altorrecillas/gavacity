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

// A mesh is uploaded to the GPU only when it is first drawn, so the arrays of chunks that never came into view
// would stay in memory. Skip frustum culling for the first frame: every new mesh is drawn (and uploaded) once.
function afterFirst() { this.frustumCulled = true; delete this.onAfterRender; }
export function uploadNextFrame(mesh) {
  mesh.frustumCulled = false;
  mesh.onAfterRender = afterFirst;
  return mesh;
}
