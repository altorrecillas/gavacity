// Near-field ground detail: the ICGC 10 cm orthophoto (CC BY 4.0) resampled to 512 px per 100 m tile
// (assets/map/ortho_hi, tools/mapbuild/ortho_hi.py), streamed into a toroidal 4 x 4 tile atlas around the camera.
// Tile (i, j) covers x in [100 i, 100 i + 100), z likewise; it lives in atlas slot (i mod 4, j mod 4), so the
// atlas is sampled at uv = xz / 400 with repeat wrapping (continuous derivatives, mips across tile seams).
// A 4 x 4 slot table tells the terrain shader which tile each slot holds (terrain.js transfers the fine detail).
import * as THREE from 'three';

const N = 4, PX = 512, TILE = 100;

export class GroundDetail {
  constructor(renderer, index, base = 'assets/map/ortho_hi/') {
    this.renderer = renderer;
    this.base = base;
    this.have = new Set(index.tiles.map(([i, j]) => i + ',' + j));
    const S = N * PX;
    this.atlas = new THREE.DataTexture(new Uint8Array(S * S * 4).fill(128), S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.atlas.colorSpace = THREE.SRGBColorSpace;
    this.atlas.wrapS = this.atlas.wrapT = THREE.RepeatWrapping;
    this.atlas.magFilter = THREE.LinearFilter; this.atlas.minFilter = THREE.LinearMipmapLinearFilter;
    this.atlas.generateMipmaps = true; this.atlas.flipY = false;
    this.atlas.anisotropy = renderer.capabilities.getMaxAnisotropy();
    this.atlas.needsUpdate = true;
    renderer.initTexture(this.atlas);
    this.atlas.image.data = null;   // uploaded: drop the CPU copy
    // slot table: (i, j, valid) per slot
    this.slotData = new Float32Array(N * N * 4);
    this.slots = new THREE.DataTexture(this.slotData, N, N, THREE.RGBAFormat, THREE.FloatType);
    this.slots.magFilter = this.slots.minFilter = THREE.NearestFilter; this.slots.generateMipmaps = false;
    this.slots.needsUpdate = true;
    this.want = new Array(N * N).fill(null);   // tile key each slot should hold
    this.loading = new Map();                  // key -> promise
    this.enabled = true;
    this._pos = new THREE.Vector2();
    // a lost WebGL context takes the atlas's contents (its CPU copy is gone): re-allocate it and stream the tiles
    // around the camera again
    this.lost = false;
    const cv = renderer.domElement;
    cv.addEventListener('webglcontextlost', () => { this.lost = true; });
    cv.addEventListener('webglcontextrestored', () => {
      this.atlas.image.data = new Uint8Array(S * S * 4).fill(128);
      this.atlas.needsUpdate = true;
      this.renderer.initTexture(this.atlas);
      this.atlas.image.data = null;
      this.slotData.fill(0); this.slots.needsUpdate = true;
      this.want.fill(null);
      this.lost = false;
    });
  }

  update(cx, cz) {
    if (!this.enabled) return;
    const i0 = Math.floor(cx / TILE - 1.5), j0 = Math.floor(cz / TILE - 1.5);
    let dirty = false;
    for (let j = j0; j < j0 + N; j++) for (let i = i0; i < i0 + N; i++) {
      const s = (((j % N) + N) % N) * N + (((i % N) + N) % N);
      const key = i + ',' + j;
      if (this.want[s] === key) continue;
      this.want[s] = key;
      if (this.slotData[s * 4 + 2] > 0) { this.slotData[s * 4 + 2] = 0; dirty = true; }
      if (this.have.has(key)) this._load(i, j, s, key);
    }
    if (dirty) this.slots.needsUpdate = true;
  }

  async _load(i, j, s, key) {
    if (this.loading.has(key)) return;
    const p = (async () => {
      try {
        const blob = await (await fetch(`${this.base}${i}_${j}.webp`)).blob();
        const bmp = await createImageBitmap(blob, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
        if (this.want[s] !== key || this.lost) { bmp.close(); return; }       // the camera moved on / no context
        const src = new THREE.Texture(bmp);
        src.flipY = false; src.colorSpace = THREE.SRGBColorSpace; src.generateMipmaps = false;
        this._pos.set((((i % N) + N) % N) * PX, (((j % N) + N) % N) * PX);
        this.renderer.copyTextureToTexture(src, this.atlas, null, this._pos);
        src.dispose(); bmp.close();
        this.slotData[s * 4] = i; this.slotData[s * 4 + 1] = j; this.slotData[s * 4 + 2] = 1;
        this.slots.needsUpdate = true;
      } catch (e) { /* missing tile: the slot stays on the 2 m ground */ }
    })();
    this.loading.set(key, p);
    await p;
    this.loading.delete(key);
  }
}
