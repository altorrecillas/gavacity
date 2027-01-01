// Atmosphere: physical sky dome, sun light with camera-following shadows, PMREM env, haze.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

// The physical sky model is far brighter than the sunlit ground it should match: in a daylight photo a blue sky
// and sunlit asphalt have about the same luminance. skyScale dims the dome (and the env map made from it).
function scaleSky(sky, u, sat = { value: 1 }, hor = { value: new THREE.Vector3(1, 1, 1) }, wx = null) {
  sky.material.uniforms.skyHor = hor;             // gain at the horizon (photo skies have a flatter gradient)
  sky.material.uniforms.skyScale = u;
  sky.material.uniforms.skySat = sat;             // photo skies are paler than the physical model: chroma gain
  sky.material.uniforms.skyMask = { value: 0 };   // calibration: 1 paints the dome pure magenta (main.js ?mask=sky)
  // night and overcast (world/weather.js through Atmosphere.setWeather): all zero by day, and then not even run
  Object.assign(sky.material.uniforms, wx || SKY_WX_OFF);
  sky.material.fragmentShader = 'uniform vec3 skyScale;\nuniform vec3 skyHor;\nuniform float skySat;\nuniform float skyMask;\n' + SKY_WX_GLSL + sky.material.fragmentShader
    .replace('gl_FragColor = vec4( texColor, 1.0 );', `vec3 skyC = texColor * skyScale * mix( skyHor, vec3( 1.0 ), smoothstep( 0.0, 0.7, direction.y ) );
      skyC = mix( vec3( dot( skyC, vec3( 0.2126, 0.7152, 0.0722 ) ) ), skyC, skySat );
      if ( skyWx.x + skyWx.y + skyWx.z > 0.0 ) skyC = wxSky( skyC, direction );
      gl_FragColor = skyMask > 0.5 ? vec4( 1.0, 0.0, 1.0, 1.0 ) : vec4( skyC, 1.0 );`);
  sky.material.needsUpdate = true;
}

// ---- night and overcast skies (added 2026-12-14 for world/weather.js; nothing here runs while skyWx is zero)
// night: a deep blue zenith over the orange glow of the metropolitan area's lights (stronger towards Barcelona, to
// the north-east), only the brighter stars through it, and the moon. Overcast: a grey ceiling with soft darker
// banks, lighter towards the horizon, lit from below by the town at night. Lightning brightens the clouds.
const SKY_WX_OFF = {
  skyWx: { value: new THREE.Vector4() }, skyMoon: { value: new THREE.Vector3(0, 1, 0) },
  skyNZen: { value: new THREE.Vector3() }, skyNHor: { value: new THREE.Vector3() }, skyOv: { value: new THREE.Vector3() },
};
const SKY_WX_GLSL = /* glsl */`
uniform vec4 skyWx;         // night, overcast, lightning flash, time (s)
uniform vec3 skyMoon, skyNZen, skyNHor, skyOv;
float wxsH( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
float wxsN( vec2 p ) { vec2 i = floor( p ), f = fract( p ), u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( wxsH( i ), wxsH( i + vec2( 1.0, 0.0 ) ), u.x ), mix( wxsH( i + vec2( 0.0, 1.0 ) ), wxsH( i + vec2( 1.0, 1.0 ) ), u.x ), u.y ); }
vec3 wxSky( vec3 day, vec3 dir ) {
  vec3 c = day;
  float up = clamp( dir.y, -1.0, 1.0 );
  if ( skyWx.x > 0.0 ) {
    float glowAz = 1.0 + 0.8 * max( dot( normalize( dir.xz + 1e-5 ), normalize( vec2( 0.72, -0.69 ) ) ), 0.0 );
    // the glow sits low: a band over the horizon a few degrees high, fading into the zenith's deep blue
    vec3 ns = skyNZen * ( 0.6 + 0.4 * smoothstep( 0.0, 0.8, up ) ) + skyNHor * glowAz * ( exp( -max( up, 0.0 ) * 9.0 ) * 0.8 + exp( -max( up, 0.0 ) * 2.5 ) * 0.2 );
    // stars on a cube around the eye (no stretching at the zenith); the light-polluted sky shows only the bright ones
    vec3 a = abs( dir );
    vec2 sq = a.x > a.y && a.x > a.z ? dir.yz / a.x : a.y > a.z ? dir.xz / a.y : dir.xy / a.z;
    vec2 g = sq * 150.0, id = floor( g ), f = fract( g ) - 0.5;
    float h = wxsH( id + ( a.x > a.y && a.x > a.z ? 17.0 : a.y > a.z ? 41.0 : 73.0 ) );
    vec2 o = vec2( wxsH( id + 3.1 ), wxsH( id + 7.7 ) ) - 0.5;
    float star = step( 0.982, h ) * smoothstep( 0.16, 0.0, length( f - o * 0.6 ) ) * ( h - 0.982 ) / 0.018;
    star *= ( 0.75 + 0.25 * sin( skyWx.w * ( 2.0 + h * 9.0 ) + h * 40.0 ) ) * smoothstep( 0.04, 0.4, up );
    ns += vec3( 0.85, 0.9, 1.0 ) * star * 0.035;
    // the moon: a disc with its darker seas, and the glow around it
    float md = dot( dir, skyMoon );
    float disc = smoothstep( 0.999925, 0.99996, md );
    vec3 mp = dir - skyMoon * md;
    float mare = wxsN( mp.xz * 900.0 + 3.0 ) * 0.6 + wxsN( mp.xy * 2300.0 ) * 0.4;
    ns += vec3( 0.9, 0.92, 1.0 ) * disc * ( 0.5 + 0.3 * mare ) * 0.9;
    ns += vec3( 0.55, 0.62, 0.8 ) * ( pow( max( md, 0.0 ), 2200.0 ) * 0.03 + pow( max( md, 0.0 ), 60.0 ) * 0.003 );
    c = mix( day, ns, skyWx.x );
  }
  if ( skyWx.y > 0.0 ) {
    vec2 cp = dir.xz / ( max( up, 0.0 ) + 0.12 );
    float banks = wxsN( cp * 1.3 + skyWx.w * 0.004 ) * 0.6 + wxsN( cp * 3.7 - skyWx.w * 0.007 ) * 0.4;
    vec3 ov = skyOv * mix( 1.18, 0.78, smoothstep( 0.0, 0.85, up ) ) * mix( 1.08, 0.82, banks );
    ov *= mix( 1.0, 0.55, smoothstep( -0.02, -0.4, up ) );          // below the horizon (seen from above): darker
    c = mix( c, ov, skyWx.y );
  }
  if ( skyWx.z > 0.0 ) {
    vec2 cp = dir.xz / ( max( up, 0.0 ) + 0.12 );
    c += vec3( 0.55, 0.6, 0.78 ) * skyWx.z * ( 0.5 + wxsN( cp * 2.1 ) ) * 1.6;
  }
  return c;
}
`;

// What the sun's shadow map covers, refreshed by Atmosphere.update(): a box of half width r around (x, y) on the plane
// across the light, whose axes are ax and ay. Whoever draws many casters (trees.js, terrain.js) asks it which ones can
// leave a shadow there. r = 0 until the first update.
export const sunBox = { ax: new THREE.Vector3(1, 0, 0), ay: new THREE.Vector3(0, 0, 1), x: 0, y: 0, r: 0 };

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
    // night and overcast (setWeather): uniforms shared by the dome and the env map's sky, zero by day
    this.skyWxU = { skyWx: { value: new THREE.Vector4() }, skyMoon: { value: new THREE.Vector3(0, 1, 0) },
      skyNZen: { value: new THREE.Vector3() }, skyNHor: { value: new THREE.Vector3() }, skyOv: { value: new THREE.Vector3() } };
    scaleSky(this.sky, this.skyScale, this.skySat, this.skyHor, this.skyWxU);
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
    // what the weather (setWeather) starts from: this day's light
    this._day = { sunDir: this.sunDir.clone(), sunColor: this.sun.color.clone(), sunI: this.sun.intensity, hemiColor: this.hemi.color.clone(),
      hemiGround: this.hemi.groundColor.clone(), hemiI: this.hemi.intensity, exposure: this.exposure, fogDensity: this.scene.fog.density };
    this._updateEnv();
    if (this.wx) this._wxLights();
  }

  _updateEnv() {
    const sc = new THREE.Scene();
    const sky2 = new Sky();
    sky2.scale.setScalar(1000);
    scaleSky(sky2, this.envSkyScale, undefined, undefined, this.skyWxU);
    for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG', 'cloudCoverage', 'cloudDensity', 'cloudScale', 'cloudElevation'])
      sky2.material.uniforms[k].value = this.sky.material.uniforms[k].value;
    sky2.material.uniforms.sunPosition.value.copy(this.sunDir);
    sc.add(sky2);
    // simple ground bounce hemisphere below horizon
    const gc = this.bounceCol.clone().multiplyScalar(this.bounce * Math.max((this._day ? this._day.sunI : this.sun.intensity) / 3.4, 0.15));
    if (this.wx && this.wx.on) this._wxBounce(gc);
    const ground = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), new THREE.MeshBasicMaterial({ color: gc, side: THREE.BackSide }));
    sc.add(ground);
    if (this.envRT) this.envRT.dispose();
    this.envRT = this.pmrem.fromScene(sc, 0.02);
    sky2.geometry.dispose(); sky2.material.dispose(); ground.geometry.dispose(); ground.material.dispose();
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = this.envIntensity;
    // fog colour from the sky near the horizon, away from the sun
    const e = THREE.MathUtils.clamp(this.elev / 40, 0, 1);
    this.fogColor.setRGB(0.62 + 0.1 * (1 - e), 0.70 + 0.02 * e, 0.78 + 0.04 * e);
    this.scene.fog.color.copy(this.fogColor);
    if (this._day) this._day.fogColor = this.fogColor.clone();
  }

  // ---- night and rain (world/weather.js). Added 2026-12-14; never called by day, and with everything at zero it
  // puts back exactly the light setSun() gave (the calibrated day look). w = { night 0..1, overcast 0..1, rain 0..1 }.
  // Night: the sun light becomes the moon's (cool, faint, from the south-east), the fill the sky glow of the town,
  // the exposure that of a night photo. Overcast: no direct sun to speak of, a grey even fill, fog that thickens
  // with the rain. Shadows stop updating when there is no light to cast them (one pass of the whole scene saved).
  setWeather(w, force = false) {
    const x = this.wx || (this.wx = { night: 0, overcast: 0, rain: 0, flash: 0, on: false, envN: -1, envO: -1 });
    x.night = w.night || 0; x.overcast = w.overcast || 0; x.rain = w.rain || 0;
    const on = x.night > 0.001 || x.overcast > 0.001;
    // the env map is the sky's: drawn again only when it has changed enough (or turned off: back to the day one)
    if (force || on !== x.on || Math.abs(x.night - x.envN) > 0.04 || Math.abs(x.overcast - x.envO) > 0.04) {
      x.on = on; x.envN = x.night; x.envO = x.overcast;
      this._wxSkyU();
      this._updateEnv();
    }
    x.on = on;
    this._wxLights();
  }
  setFlash(f) {
    if (!this.wx) return;
    this.wx.flash = f;
    this.skyWxU.skyWx.value.z = f;
    this._wxLights();
  }
  _wxSkyU() {
    const x = this.wx, u = this.skyWxU, n = x.night, o = x.overcast;
    u.skyWx.value.set(n, o, x.flash, performance.now() / 1000);
    u.skyMoon.value.set(0.46, 0.64, 0.61).normalize();                    // south-east, 40 degrees up
    u.skyNZen.value.set(0.00035, 0.0006, 0.0013);
    u.skyNHor.value.set(0.0052, 0.0036, 0.0024);
    // the cloud ceiling: grey by day, by night lit from below by the town (a dull amber, not much of it)
    u.skyOv.value.set(0.27, 0.28, 0.3).multiplyScalar(1 - n).add(new THREE.Vector3(0.0092, 0.0071, 0.0056).multiplyScalar(n));
  }
  _wxBounce(gc) {
    const x = this.wx, n = x.night, o = x.overcast;
    gc.multiplyScalar(1 - 0.55 * o).lerp(new THREE.Color(0.0065, 0.0045, 0.0028), n);
    return gc;
  }
  _wxLights() {
    const x = this.wx, d = this._day;
    if (!x || !d) return;
    const n = x.night, o = x.overcast, L = THREE.MathUtils.lerp;
    if (!x.on && x.flash <= 0) {
      // back to the day exactly
      this.sunDir.copy(d.sunDir); this.sun.color.copy(d.sunColor); this.sun.intensity = d.sunI;
      this.hemi.color.copy(d.hemiColor); this.hemi.groundColor.copy(d.hemiGround); this.hemi.intensity = d.hemiI;
      this.exposure = d.exposure; this.scene.fog.density = d.fogDensity;
      if (d.fogColor) { this.fogColor.copy(d.fogColor); this.scene.fog.color.copy(d.fogColor); }
      this.scene.environmentIntensity = this.envIntensity;
      this.skyWxU.skyWx.value.set(0, 0, 0, 0);
      this.sun.shadow.autoUpdate = true; this._shadowOff = false;
      return;
    }
    this.skyWxU.skyWx.value.x = n; this.skyWxU.skyWx.value.y = o; this.skyWxU.skyWx.value.z = x.flash;
    this.skyWxU.skyWx.value.w = performance.now() / 1000;
    const moon = this.skyWxU.skyMoon.value;
    this.sunDir.copy(n >= 0.5 ? moon : d.sunDir);
    const moonC = new THREE.Color(0.55, 0.66, 1.0);
    this.sun.color.copy(d.sunColor).lerp(new THREE.Color(0.86, 0.88, 0.92), o).lerp(moonC, n);
    // (moonlight is about a hundredth of a lit street, the sky glow of the town less still)
    this.sun.intensity = L(d.sunI * (1 - 0.9 * o), 0.012 * (1 - 0.9 * o), n);
    const ovSky = new THREE.Color(0.78, 0.8, 0.83), ovGround = new THREE.Color(0.42, 0.40, 0.37);
    this.hemi.color.copy(d.hemiColor).lerp(ovSky, o).lerp(new THREE.Color(0.42, 0.40, 0.48), n);
    this.hemi.groundColor.copy(d.hemiGround).lerp(ovGround, o).lerp(new THREE.Color(0.30, 0.24, 0.17), n);
    this.hemi.intensity = L(d.hemiI * (1 + 1.1 * o), 0.007 * (1 + 0.8 * o), n) + x.flash * 0.25;
    // a night photo is exposed for the lit street (the auto exposure, held in a narrow range, refines it)
    this.exposure = L(d.exposure, 6.0, n);
    this.scene.environmentIntensity = this.envIntensity * L(1 + 0.5 * o, 1.0, n);
    // fog: haze lit by the town at night, the rain's grey veil
    const fogDay = d.fogColor || this.fogColor;
    const ovFog = new THREE.Color(0.36, 0.37, 0.39).multiplyScalar(1.12);
    this.fogColor.copy(fogDay).lerp(ovFog, o).lerp(new THREE.Color(0.0075, 0.0068, 0.0072).lerp(new THREE.Color(0.0105, 0.0085, 0.0068), o), n);
    this.fogColor.r += x.flash * 0.12; this.fogColor.g += x.flash * 0.13; this.fogColor.b += x.flash * 0.16;
    this.scene.fog.color.copy(this.fogColor);
    this.scene.fog.density = L(L(d.fogDensity, 0.00045, n), 0.0021 + 0.0009 * n, x.rain);
    // no light to cast shadows: stop drawing the shadow map (cleared once, so nothing stale is left in it)
    const off = n > 0.6 || o > 0.85;
    if (off && !this._shadowOff) { this._shadowOff = true; this._shadowClear = true; this.sun.shadow.autoUpdate = false; this.sun.shadow.needsUpdate = true; }
    else if (!off && this._shadowOff) { this._shadowOff = false; this.sun.shadow.autoUpdate = true; }
  }

  update(focus) {
    // shadow frustum follows the focus point, snapped to texels to avoid shimmering
    const s = this.sun.shadow;
    if (this._shadowClear) {
      // (weather: the shadow map is drawn once more looking at nothing, which leaves it empty: lit everywhere)
      this._shadowClear = false;
      this.sun.target.position.set(focus.x, -1e6, focus.z); this.sun.position.set(focus.x, -1e6 + 1200, focus.z);
      this.sun.target.updateMatrixWorld();
      return;
    }
    const r = this.shadowRange;
    const texel = (2 * r) / s.mapSize.x;
    const d = this.sunDir;
    const lightRot = new THREE.Matrix4().lookAt(new THREE.Vector3(), d.clone().negate(), new THREE.Vector3(0, 1, 0));
    const inv = lightRot.clone().invert();
    const p = focus.clone().applyMatrix4(inv);
    p.x = Math.round(p.x / texel) * texel; p.y = Math.round(p.y / texel) * texel;
    sunBox.ax.setFromMatrixColumn(lightRot, 0); sunBox.ay.setFromMatrixColumn(lightRot, 1); sunBox.x = p.x; sunBox.y = p.y; sunBox.r = r;
    p.applyMatrix4(lightRot);
    this.sun.target.position.copy(p);
    this.sun.position.copy(p).addScaledVector(d, 1200);
    this.sun.target.updateMatrixWorld();
  }
}
