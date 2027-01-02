// The cars' models, for the parked ones (cars.js) and the traffic (traffic.js).
//
// They are asked for by their usual name, 'assets/models/cars.glb', and it is here that it becomes the compressed file,
// cars.min.glb. For some minutes after a release a browser may mix its cached modules with the new ones: an old cars.js
// or traffic.js, which cannot open the compressed file, still gets the plain one, which stays on the web. For the same
// reason this is a module of its own and not one more export of cars.js.
import * as THREE from 'three';
import { loadGLB } from '../core/gltf.js';

export const TYPES = ['city', 'hatch', 'sedan', 'suv', 'van'];
export const TYPE_DIMS = [[3.70, 1.70, 1.51], [4.28, 1.79, 1.48], [4.65, 1.81, 1.47], [4.42, 1.84, 1.65], [4.40, 1.85, 1.85]];   // length, width, height (no mirrors)

// If the file cannot be opened (the network, or a browser without the WebAssembly its decoder needs), boxes of the same
// size: the map opens, and what a game's cars crash into can be seen.
export async function loadCarScene(url = 'assets/models/cars.glb') {
  const file = url.replace(/cars\.glb$/, 'cars.min.glb');
  for (let i = 0; i < 3; i++) {
    try { return (await loadGLB(file)).scene; } catch (e) {
      if (i === 2 || typeof WebAssembly === 'undefined') { console.warn('no car models (' + file + '), drawing boxes:', e.message || e); break; }
      await new Promise((r) => setTimeout(r, i ? 2500 : 800));
    }
  }
  const scene = new THREE.Group(), paint = new THREE.Material(); paint.name = 'paint';
  TYPES.forEach((t, i) => {
    const [l, w, h] = TYPE_DIMS[i];
    for (let lod = 0; lod < 3; lod++) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(l, h - 0.25, w).translate(0, 0.25 + (h - 0.25) / 2, 0), paint);
      m.name = `car_${t}_lod${lod}`; scene.add(m);
    }
  });
  return scene;
}
