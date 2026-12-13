// What three.js leaves behind when the WebGL context is lost (GPU reset, driver update, a phone reclaiming memory).
// After the restore three.js re-creates its GL objects lazily, but every geometry and render target that lived
// through the loss keeps the 'dispose' listener of the dead context's renderer internals. Disposing one later (the
// streaming dropping a landmark, the resolution governor resizing the SSAO targets, three re-allocating a shadow map)
// then deletes handles of the old context: "WebGL: INVALID_OPERATION: delete: object does not belong to this
// context", and a GL error left set. Seen 2026-12-13 in the browser pane (tools/review/shot/ctxloss.mjs, TRACE=1).
//
// releaseOnLoss() runs on 'webglcontextlost': it disposes them while the context is gone, when WebGL ignores deletes,
// which drops those listeners. three.js uploads everything again on first use after the restore, as it would anyway.
// Geometry whose CPU arrays were dropped (gpuOnly) still has to be rebuilt: Buildings / Streets rebuildLost().
// GPU state outside the scene graph releases itself: SSAO targets, the sky's env map, the exposure's framebuffers.
export function releaseOnLoss(scene) {
  const geos = new Set();
  scene.traverse((o) => {
    if (o.geometry) geos.add(o.geometry);
    if (o.isLight && o.shadow && o.shadow.map) o.shadow.map.dispose();
  });
  for (const g of geos) g.dispose();
  return geos.size;
}
