// Screen-space ambient occlusion that darkens only the AMBIENT light (sky fill, environment), never the sun.
//
// Every frame, before the main render: a depth-only prepass of the solid world (buildings, streets, walls,
// terrain, cars, props; no foliage or alpha-tested railings, whose cards would occlude as full quads), GTAO on that
// depth (three's GTAOPass with its Poisson denoiser, normals reconstructed from depth), and the result bound as a
// screen-space texture. Materials wrapped with withSSAO() read it in three's aomap_fragment slot, the same place a
// baked aoMap would act: indirect diffuse and specular are occluded, direct sunlight is not (a sunlit corner is
// not dark in a photo; its shaded side is).
//
// The prepass draws each mesh with its customDepthMaterial when it has one (the terrain displaces its vertices
// from the height map in the vertex shader; a generic depth material would leave it flat), else a shared depth
// material.
import * as THREE from 'three';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import './pixelSano.js';            // (no invalid or overflowing pixels from any material)

export const ssaoUniforms = {
  uSSAO: { value: null },
  uSSAORes: { value: new THREE.Vector2(1, 1) },
  uSSAOStr: { value: 1.0 },
};

THREE.ShaderChunk.aomap_pars_fragment += `
#ifdef USE_SSAO
  uniform sampler2D uSSAO;
  uniform vec2 uSSAORes;
  uniform float uSSAOStr;
  #ifndef SSAO_GAIN
    #define SSAO_GAIN 1.0
  #endif
#endif`;
THREE.ShaderChunk.aomap_fragment += `
#ifdef USE_SSAO
  {
    float ssao = texture2D( uSSAO, gl_FragCoord.xy / uSSAORes ).r;
    ssao = mix( 1.0, ssao, uSSAOStr * SSAO_GAIN );
    reflectedLight.indirectDiffuse *= ssao;
    #if defined( USE_CLEARCOAT )
      clearcoatSpecularIndirect *= ssao;
    #endif
    #if defined( STANDARD )
      reflectedLight.indirectSpecular *= computeSpecularOcclusion( saturate( dot( geometryNormal, geometryViewDir ) ), ssao, material.roughness );
    #endif
  }
#endif`;

// Wrap a material so it reads the AO (gain scales the effect for that material).
export function withSSAO(m, gain = 1.0) {
  const prev = m.onBeforeCompile;
  const prevKey = m.customProgramCacheKey;
  m.onBeforeCompile = function (sh, r) {
    if (prev) prev.call(this, sh, r);
    Object.assign(sh.uniforms, ssaoUniforms);
    sh.fragmentShader = `#define USE_SSAO\n#define SSAO_GAIN ${gain.toFixed(3)}\n` + sh.fragmentShader;
  };
  m.customProgramCacheKey = function () { return (prevKey ? prevKey.call(this) : '') + '|ssao' + gain; };
  m.needsUpdate = true;
  return m;
}

export class SSAO {
  constructor(renderer, scene, camera, opts = {}) {
    this.renderer = renderer; this.scene = scene; this.camera = camera;
    this.exclude = opts.exclude || [];                         // objects (groups) left out of the prepass
    this.excludeMats = new Set(opts.excludeMaterials || []);   // + meshes with these materials
    this.enabled = opts.enabled ?? true;
    this.debug = false;
    this.opts = opts;
    this.pass = null;                                         // full-resolution targets: allocated only when enabled (quality tier)
    this._white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this._white.needsUpdate = true;
    this._size = new THREE.Vector2();
    this._list = []; this._mats = []; this._hid = [];
    this.setEnabled(this.enabled);
    // a lost context: release the targets while WebGL ignores deletes, or the first resize after the restore deletes
    // handles of the dead context through three's stale dispose listeners (see render/contextLoss.js)
    renderer.domElement.addEventListener('webglcontextlost', () => { if (this.pass) { this.rt.dispose(); this.pass.dispose(); } });
  }

  _alloc() {
    const opts = this.opts, sz = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.w = sz.x; this.h = sz.y;
    this.depthTex = new THREE.DepthTexture(this.w, this.h, THREE.FloatType);
    this.depthTex.format = THREE.DepthFormat;
    this.rt = new THREE.WebGLRenderTarget(this.w, this.h, { depthTexture: this.depthTex, depthBuffer: true, type: THREE.UnsignedByteType });
    this.depthMat = new THREE.MeshDepthMaterial();
    this.pass = new GTAOPass(this.scene, this.camera, this.w, this.h);
    this.pass.setGBuffer(this.depthTex);                      // no normal texture: reconstructed from depth
    this.pass.output = GTAOPass.OUTPUT.Off;
    // metres: the occlusion search radius (a doorway, balcony, parked car, the foot of a wall)
    this.pass.updateGtaoMaterial({ radius: opts.radius ?? 2.0, distanceExponent: 1.5, thickness: opts.thickness ?? 1.5, scale: 1.0, samples: opts.samples ?? 16, distanceFallOff: 1.0, screenSpaceRadius: false });
    this.pass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, radiusExponent: 1, rings: 2, samples: 16 });
  }

  setEnabled(on) {
    this.enabled = on;
    if (on && !this.pass) this._alloc();
    ssaoUniforms.uSSAO.value = on ? this.pass.gtaoMap : this._white;
  }

  // returns true when it drew the AO debug view to the screen (the caller then skips the frame)
  render() {
    const r = this.renderer;
    r.getDrawingBufferSize(this._size);
    ssaoUniforms.uSSAORes.value.copy(this._size);
    if (!this.enabled) return false;
    if (this._size.x !== this.w || this._size.y !== this.h) {
      this.w = this._size.x; this.h = this._size.y;
      this.rt.setSize(this.w, this.h); this.pass.setSize(this.w, this.h);
    }
    // depth prepass: every visible solid mesh with a depth material, cutouts / transparent ones hidden
    const list = this._list, mats = this._mats, hid = this._hid;
    list.length = 0; mats.length = 0; hid.length = 0;
    const vis = this.exclude.map((o) => o.visible);
    for (const o of this.exclude) o.visible = false;
    this.scene.traverseVisible((o) => {
      if (!o.isMesh) return;
      const m = o.material;
      if (!m || Array.isArray(m) || this.excludeMats.has(m) || m.alphaTest > 0 || m.transparent) { hid.push(o); return; }
      list.push(o); mats.push(m);
      o.material = o.customDepthMaterial || this.depthMat;
    });
    for (const o of hid) o.visible = false;
    const autoUp = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;                           // the sun's shadow map is not re-rendered for this
    const fog = this.scene.fog; this.scene.fog = null;
    this.camera.updateMatrixWorld();
    r.setRenderTarget(this.rt);
    r.clear(true, true, false);
    r.render(this.scene, this.camera);
    for (let i = 0; i < list.length; i++) list[i].material = mats[i];
    for (const o of hid) o.visible = true;
    this.exclude.forEach((o, i) => { o.visible = vis[i]; });
    this.scene.fog = fog;
    r.shadowMap.autoUpdate = autoUp;
    // GTAO + denoise on that depth
    this.pass.render(r, null, null);
    r.setRenderTarget(null);
    if (this.debug) {
      this.pass.copyMaterial.uniforms.tDiffuse.value = this.pass.pdRenderTarget.texture;
      this.pass.copyMaterial.blending = THREE.NoBlending;
      this.pass._renderPass(r, this.pass.copyMaterial, null);
      return true;
    }
    return false;
  }
}
