// Atmosphere: physical sky dome, sun light with camera-following shadows, PMREM env, haze.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

// The physical sky model is far brighter than the sunlit ground it should match: in a daylight photo a blue sky
// and sunlit asphalt have about the same luminance. skyScale dims the dome (and the env map made from it).
function scaleSky(sky, u, sat = { value: 1 }, hor = { value: new THREE.Vector3(1, 1, 1) }) {
  sky.material.uniforms.skyHor = hor;             // gain at the horizon (photo skies have a flatter gradient)
  sky.material.uniforms.skyScale = u;
  sky.material.uniforms.skySat = sat;             // photo skies are paler than the physical model: chroma gain
  sky.material.uniforms.skyMask = { value: 0 };   // calibration: 1 paints the dome pure magenta (main.js ?mask=sky)
  sky.material.fragmentShader = 'uniform vec3 skyScale;\nuniform vec3 skyHor;\nuniform float skySat;\nuniform float skyMask;\n' + sky.material.fragmentShader
    .replace('gl_FragColor = vec4( texColor, 1.0 );', `vec3 skyC = texColor * skyScale * mix( skyHor, vec3( 1.0 ), smoothstep( 0.0, 0.7, direction.y ) );
      skyC = mix( vec3( dot( skyC, vec3( 0.2126, 0.7152, 0.0722 ) ) ), skyC, skySat );
      gl_FragColor = skyMask > 0.5 ? vec4( 1.0, 0.0, 1.0, 1.0 ) : vec4( skyC, 1.0 );`);
  sky.material.needsUpdate = true;
}

export class Atmosphere {
  constructor(renderer, scene, opts = {}) {
    this.renderer = renderer; this.scene = scene;
    // camera white balance (daylight photos of Gavà are warm: the blue sky fill is balanced out) as a gain on
    // every light, and the sky dome brightness relative to the sun
    // (calibrated on the Joan Carles I and Pompeu Fabra Street View captures: sunlit asphalt, sky, hedge)
    this.wb = new THREE.Vector3(...(opts.wb ?? [1.14, 1.0, 0.80]));
    this.skyBright = opts.skyBright ?? 0.28;
    // light in the shade is not the blue sky alone: sunlit facades and paving bounce warm light into it, and
    // photos keep shaded walls warm. Gain on the sky fill (env + hemisphere), calibrated on the street tour.
    this.shadeTint = new THREE.Vector3(...(opts.shadeTint ?? [1, 1, 1]));
    this.skyScale = { value: new THREE.Vector3() };       // visible dome: stays a deep blue
    this.domeTint = new THREE.Vector3(...(opts.domeTint ?? [0.97, 1.0, 1.06]));
    // visible dome relative to the light it casts. 1.08: the camera curve's shoulder (grade.js) dims the sky a little;
    // this brings it back to Street View's (154 183 213 vs 155 178 213, 261 poses, 2026-12-08)
    this.domeBright = opts.domeBright ?? 1.08;
    this.skySat = { value: opts.skySat ?? 0.68 };
    this.skyHor = { value: new THREE.Vector3(...(opts.skyHor ?? [0.38, 0.32, 0.26])) };   // warm grey haze low down
    this.envSkyScale = { value: new THREE.Vector3() };    // the light it casts: white-balanced
    this.envIntensity = opts.envIntensity ?? 0.35;
    this.hemiGain = opts.hemiGain ?? 0.6;   // less fill: shadows as deep as in the photos
    // the fill is two lights: the sky from above and the sunlit ground bouncing back from below. Ground in
    // shadow faces the sky only (deep shadows); shaded walls also see the sunlit street (warm, luminous shade).
    // gain on the sky half (env dome + hemisphere sky colour). Stays 1: 2026-12-08, with a working auto exposure, less
    // fill does not deepen the shadows (the exposure rises to compensate) but brightens the sky; the shadow tail is
    // the camera curve's job (grade.js toe)
    this.skyFill = opts.skyFill ?? 1.0;
    this.bounce = opts.bounce ?? 1.0;        // gain on the ground half (env ground + hemisphere ground colour)
    this.bounceCol = new THREE.Color(...(opts.bounceCol ?? [0.112, 0.091, 0.061]));   // linear; ×bounce, ×sun strength
    this.sky = new Sky();
    scaleSky(this.sky, this.skyScale, this.skySat, this.skyHor);
    this.sky.scale.setScalar(40000);
    this.sky.material.depthWrite = false;
    this.sky.material.depthTest = false;   // drawn first as background (z=w breaks with reversed depth)
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    scene.add(this.sky);
    const u = this.sky.material.uniforms;
    // clear Mediterranean summer sky (calibrated against Street View captures in Gavà)
    u.turbidity.value = opts.turbidity ?? 2.6; u.rayleigh.value = opts.rayleigh ?? 1.6;
    u.mieCoefficient.value = opts.mie ?? 0.003; u.mieDirectionalG.value = opts.mieG ?? 0.8;
    u.cloudCoverage.value = opts.clouds ?? 0;   // Street View summer skies over Gavà: clear
    u.cloudDensity.value = opts.cloudDensity ?? 0.4;
    this.sunDir = new THREE.Vector3();
    this.sun = new THREE.DirectionalLight(0xfff1dc, 3.2);
    this.sun.castShadow = true;
    const s = this.sun.shadow;
    s.mapSize.set(opts.shadowSize || 4096, opts.shadowSize || 4096);
    this.shadowRange = opts.shadowRange || 180;
    s.camera.left = -this.shadowRange; s.camera.right = this.shadowRange; s.camera.top = this.shadowRange; s.camera.bottom = -this.shadowRange;
    s.camera.near = 10; s.camera.far = 2500;
    // contact shadows: awnings, balconies, cars and parapets sit 0.2-1.5 m from what they shade; the old
    // bias -0.0004 (~1 m over the 2490 m depth range) + normalBias 0.6 m erased all of them. A texel is 8.8 cm
    // on 'high' (360 m / 4096); ~0.7 texel of normal offset is acne-free with PCF even at 8 deg sun (checked
    // 2026-12-08), and scales with the coarser maps of the low/medium tiers.
    // bias stays 0: three r186 PCF adds it without the reversed-depth sign flip (only VSM flips it).
    s.bias = 0; s.normalBias = 0.7 * (2 * this.shadowRange) / s.mapSize.x;
    scene.add(this.sun); scene.add(this.sun.target);
    // sky fill: the physical sky env map is very blue and strong; daylight photos are white-balanced, so the
    // fill is kept low and nearly neutral (shadows stay cool, sunlit asphalt keeps its warm ortho colour)
    this.hemi = new THREE.HemisphereLight(0xdfe4ea, 0x8a7a5e, 0.25);
    this.baseExposure = opts.exposure ?? 2.5;
    scene.add(this.hemi);
    this.fogColor = new THREE.Color(0xb9c9d6);
    scene.fog = new THREE.FogExp2(this.fogColor.getHex(), 0.00016);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.setSun(opts.elevation ?? 38, opts.azimuth ?? 215);
    // a lost WebGL context empties the env map (three recreates the render target, not what was drawn into it): the
    // shade then gets no sky light and glass no reflections. Seen in the headless Vulkan harness, which loses and
    // restores the context once at boot (2026-12-08); any browser can (GPU reset, driver update, mobile).
    // The old target is dropped, not disposed: its GL objects died with the context, and deleting them on the new one
    // only raises "object does not belong to this context" warnings.
    renderer.domElement.addEventListener('webglcontextrestored', () => { this.envRT = null; this._updateEnv(); });
  }

  // elevation/azimuth in degrees (azimuth from north, clockwise)
  setSun(elev, azim) {
    const phi = THREE.MathUtils.degToRad(90 - elev);
    const th = THREE.MathUtils.degToRad(azim);
    // world: +x east, -z north
    this.sunDir.set(Math.sin(phi) * Math.sin(th), Math.cos(phi), -Math.sin(phi) * Math.cos(th)).normalize();
    this.sky.material.uniforms.sunPosition.value.copy(this.sunDir);
    const low = THREE.MathUtils.clamp((elev - 2) / 25, 0, 1);
    this.sun.color.setRGB(1.0 * this.wb.x, (0.76 + 0.17 * low) * this.wb.y, (0.55 + 0.27 * low) * this.wb.z);
    this.hemi.color.setHex(0xdfe4ea).multiply(new THREE.Color(this.wb.x * this.shadeTint.x, this.wb.y * this.shadeTint.y, this.wb.z * this.shadeTint.z)).multiplyScalar(this.skyFill);
    this.hemi.groundColor.setHex(0x8a7a5e).multiplyScalar(this.bounce);
    this.skyScale.value.copy(this.domeTint).multiplyScalar(this.skyBright * this.domeBright);
    this.envSkyScale.value.copy(this.wb).multiply(this.shadeTint).multiplyScalar(this.skyBright * this.skyFill);
    this.sun.intensity = 3.4 * THREE.MathUtils.smoothstep(elev, -2, 10);
    this.hemi.intensity = (0.1 + 0.15 * THREE.MathUtils.smoothstep(elev, -5, 20)) * this.hemiGain;
    // like a camera's auto exposure: a high sun does not burn the street, a low one does not darken it
    const se = Math.max(Math.sin(THREE.MathUtils.degToRad(elev)), 0.05);
    this.exposure = this.baseExposure * (Math.sin(THREE.MathUtils.degToRad(38)) + 0.25) / (se + 0.25);
    this.renderer.toneMappingExposure = this.exposure;     // refined each frame by the auto exposure
    this.elev = elev;
    this._updateEnv();
  }

  _updateEnv() {
    const sc = new THREE.Scene();
    const sky2 = new Sky();
    sky2.scale.setScalar(1000);
    scaleSky(sky2, this.envSkyScale);
    for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG', 'cloudCoverage', 'cloudDensity', 'cloudScale', 'cloudElevation'])
      sky2.material.uniforms[k].value = this.sky.material.uniforms[k].value;
    sky2.material.uniforms.sunPosition.value.copy(this.sunDir);
    sc.add(sky2);
    // simple ground bounce hemisphere below horizon
    const gc = this.bounceCol.clone().multiplyScalar(this.bounce * Math.max(this.sun.intensity / 3.4, 0.15));
    const ground = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), new THREE.MeshBasicMaterial({ color: gc, side: THREE.BackSide }));
    sc.add(ground);
    if (this.envRT) this.envRT.dispose();
    this.envRT = this.pmrem.fromScene(sc, 0.02);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = this.envIntensity;
    // fog colour from the sky near the horizon, away from the sun
    const e = THREE.MathUtils.clamp(this.elev / 40, 0, 1);
    this.fogColor.setRGB(0.62 + 0.1 * (1 - e), 0.70 + 0.02 * e, 0.78 + 0.04 * e);
    this.scene.fog.color.copy(this.fogColor);
  }

  update(focus) {
    // shadow frustum follows the focus point, snapped to texels to avoid shimmering
    const s = this.sun.shadow;
    const r = this.shadowRange;
    const texel = (2 * r) / s.mapSize.x;
    const d = this.sunDir;
    const lightRot = new THREE.Matrix4().lookAt(new THREE.Vector3(), d.clone().negate(), new THREE.Vector3(0, 1, 0));
    const inv = lightRot.clone().invert();
    const p = focus.clone().applyMatrix4(inv);
    p.x = Math.round(p.x / texel) * texel; p.y = Math.round(p.y / texel) * texel;
    p.applyMatrix4(lightRot);
    this.sun.target.position.copy(p);
    this.sun.position.copy(p).addScaledVector(d, 1200);
    this.sun.target.updateMatrixWorld();
  }
}
