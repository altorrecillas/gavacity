// Loading the map's images. The two big ground images (ground.webp and splat.webp, 3500×4000) are decoded off the main
// thread (createImageBitmap): with TextureLoader the decode happened inside the upload and froze the loading screen
// (2 s with a phone's processor, most of the wait). As soon as one is on the GPU its decoded copy is let go (56 MB that
// would otherwise stay in the phone's memory) and a one-pixel stand-in of its mean colour takes its place; if the WebGL
// context is lost, the image is fetched again (from the cache) on restore and the ground has that colour meanwhile.
// Without createImageBitmap, as TextureLoader does. (Moved here from Gavá Circuit's src/game/world.js on 2026-12-20,
// so the map viewer gets it too.)
//
// mobileLite (core/quality.js: phones and tablets, and 'low'): the ground photo is drawn at half size, 2 m a pixel
// instead of 1, 19 MB of GPU memory instead of 75 (the 10 cm orthophoto covers the near ground on 'medium' and up).
// The splat map too, but halved on the GPU (halveOnGpu): its alpha is a weight, and a browser resize goes through
// premultiplied alpha and would spoil the colour where the alpha is low. 56 MB less each on a phone.
import * as THREE from 'three';
import { mobileLite } from './quality.js';

export function textureLoaders(renderer) {
  const texLoader = new THREE.TextureLoader();
  const fit = (t, srgb) => { t.flipY = false; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy(); t.needsUpdate = true; return t; };
  const loadTex = (url, srgb = true) => new Promise((res, rej) => texLoader.load(url, (t) => res(fit(t, srgb)), undefined, rej));
  const decode = async (url, srgb, scale) => {
    const blob = await (await fetch(url)).blob();
    const opt = { premultiplyAlpha: 'none', colorSpaceConversion: srgb ? 'default' : 'none' };
    let bmp;
    try { bmp = await createImageBitmap(blob, opt); } catch (_) { bmp = await createImageBitmap(blob); }   // (options not supported)
    if (scale < 1) {
      try {
        const small = await createImageBitmap(bmp, { ...opt, resizeWidth: Math.max(1, Math.round(bmp.width * scale)), resizeHeight: Math.max(1, Math.round(bmp.height * scale)), resizeQuality: 'high' });
        bmp.close(); bmp = small;
      } catch (_) { /* this browser cannot resize: full size */ }
    }
    return bmp;
  };
  // Half size on the GPU, with no premultiplied alpha on the way: the image goes up as it is, without mipmaps, and is
  // drawn into a target half its size where every pixel samples right between four of the image's, so the bilinear
  // filter gives their mean (a 2×2 box filter, exact for even sizes). The target keeps mipmaps and is the texture.
  const halveInto = (rt, bmp) => {
    const src = new THREE.Texture(bmp);
    src.flipY = false; src.generateMipmaps = false; src.minFilter = src.magFilter = THREE.LinearFilter; src.needsUpdate = true;
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { map: { value: src } }, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main() { gl_FragColor = texture2D(map, vUv); }',
    }));
    const scene = new THREE.Scene(); scene.add(quad);
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(rt); renderer.render(scene, new THREE.OrthographicCamera()); renderer.setRenderTarget(prev);   // (an OrthographicCamera: three updates the projection of whatever camera it is given, for the reversed depth)
    src.dispose(); quad.geometry.dispose(); quad.material.dispose(); if (bmp.close) bmp.close();
  };
  const halveOnGpu = (bmp, url, srgb) => {
    const rt = new THREE.WebGLRenderTarget(bmp.width >> 1, bmp.height >> 1, {
      depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      colorSpace: srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace,
    });
    rt.texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    rt.texture.userData = { size: [rt.width, rt.height], rt };
    halveInto(rt, bmp);
    // a lost context takes the target's pixels with it: drawn again from the image (from the cache) once it is back
    renderer.domElement.addEventListener('webglcontextrestored', () => { decode(url, srgb, 1).then((b) => halveInto(rt, b)).catch(() => {}); });
    return rt.texture;
  };
  // mean: the stand-in pixel (RGBA 0..255); half: under mobileLite, drawn at half size: true for images without alpha
  // (the browser resizes them while decoding), 'gpu' for images whose alpha is data (halveOnGpu)
  const loadBig = async (url, srgb = true, mean = [0, 0, 0, 255], half = false) => {
    if (typeof createImageBitmap !== 'function' || typeof ImageData !== 'function') return loadTex(url, srgb);
    const lite = half && mobileLite(), scale = lite && half !== 'gpu' ? 0.5 : 1;
    let bmp;
    try { bmp = await decode(url, srgb, scale); } catch (e) { return loadTex(url, srgb); }
    if (lite && half === 'gpu' && !(bmp.width & 1) && !(bmp.height & 1)) return halveOnGpu(bmp, url, srgb);
    const t = fit(new THREE.Texture(bmp), srgb), pixel = new ImageData(new Uint8ClampedArray(mean), 1, 1);
    t.userData.size = [bmp.width, bmp.height];          // (what went to the GPU, for the review tools)
    const release = () => { const b = t.image; if (b && b.close) { t.image = pixel; b.close(); } };
    t.onUpdate = release;
    renderer.domElement.addEventListener('webglcontextrestored', () => {
      if (t.image !== pixel) return;                       // not uploaded yet: three uploads what it has
      // dispose once the image is back: meanwhile the pixel will have taken a 1×1 slot on the GPU and the whole image
      // needs one of its size. First the 'dispose' listener left by three's dead context goes (the same trouble as
      // render/contextLoss.js has with geometries): it would delete an object that no longer exists ("delete: object
      // does not belong to this context"). Right after the restore it is the only one there.
      if (t._listeners && t._listeners.dispose) t._listeners.dispose.length = 0;
      decode(url, srgb, scale).then((b) => { t.dispose(); t.image = b; t.needsUpdate = true; }).catch(() => {});
    });
    return t;
  };
  return { loadTex, loadBig };
}
