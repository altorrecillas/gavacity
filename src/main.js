// GAVÁ CITY — entry point.
import * as THREE from 'three';
import { fetchGz, loadPack } from './core/gpack.js';
import { textureLoaders } from './core/bigTexture.js';
import { frameCap } from './core/frameCap.js';
import { Terrain } from './world/terrain.js';
import { AutoExposure } from './render/exposure.js';
import { installGrade, parseGrade } from './render/grade.js';
import { Buildings } from './world/buildings.js';
import { Atmosphere } from './world/sky.js';
import { Water } from './world/water.js';
import { Streets } from './world/streets.js';
import { Trees, treeUniforms } from './world/trees.js';
import { Cars } from './world/cars.js';
import { Props } from './world/props.js';
import { Landmarks, excludeWalls } from './world/landmarks.js';
import { extractStatics } from './world/collision.js';
import { openCrossings } from './world/crossings.js';
import { buildRoadGraph } from './world/roadGraph.js';
import { Traffic, loadTrafficModels } from './world/traffic.js';
import { propUniforms } from './world/props.js';
import { FlyCam } from './debug/flycam.js';
import { TouchPad } from './debug/touchpad.js';
import { facadeUniforms } from './world/buildingMaterials.js';
import { SSAO, withSSAO } from './render/ssao.js';
import { releaseOnLoss } from './render/contextLoss.js';
import { GroundDetail } from './world/groundDetail.js';
import { Weather } from './world/weather.js';
import { Grass } from './world/grass.js';
import { Q, setTier, detectTier, ResolutionGovernor, pixelRatioCap } from './core/quality.js';

const params = new URLSearchParams(location.search);
// quality tier (core/quality.js): decided before the WebGL context, MSAA is fixed at its creation
setTier(detectTier(params));
console.info('quality', Q.tier, Q.gpu);
// the sky env map gives a moderate, white-balanced diffuse fill (sky.js) but full-strength reflections on glossy
// surfaces: glass and car paint keep mirroring the sky, rough ones (foliage, plaster) get no extra sheen
THREE.ShaderChunk.lights_fragment_maps = THREE.ShaderChunk.lights_fragment_maps
  .replace('radiance += iblRadiance;', 'radiance += iblRadiance * mix(2.9, 1.0, smoothstep(0.3, 0.7, material.roughness));')
  .replace('clearcoatRadiance += getIBLRadiance( geometryViewDir, geometryClearcoatNormal, material.clearcoatRoughness );',
    'clearcoatRadiance += 2.9 * getIBLRadiance( geometryViewDir, geometryClearcoatNormal, material.clearcoatRoughness );');
const $ = (id) => document.getElementById(id);
// loading screen (index.html, src/ui/loading.js): progress 0..1, a detail line and the stage name
const setLoad = (p, t, s) => { $('loadbar').style.transform = `scaleX(${p})`; $('loadpct').textContent = Math.round(p * 100); if (t) $('loadtext').textContent = t; if (s) $('loadstage').textContent = s; };

const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: Q.msaa, powerPreference: 'high-performance', reversedDepthBuffer: true });
renderer.setPixelRatio(params.has('pr') ? Math.min(devicePixelRatio, +params.get('pr')) : pixelRatioCap());
renderer.setSize(innerWidth, innerHeight);
// camera response: base curve (&tm=agx|neutral, default ACES filmic) + the photographic grade (&grade=..., see grade.js)
installGrade(renderer, { ...(params.has('tm') ? { base: { agx: 'AgX', neutral: 'Neutral', aces: 'ACESFilmic' }[params.get('tm')] } : {}), ...parseGrade(params.get('grade')) });
renderer.toneMappingExposure = params.has('exp') ? +params.get('exp') : 0.5;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.25, 30000);
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });

// (core/bigTexture.js: the big ground images decoded off the main thread, their decoded copy let go once uploaded, and
// the ground photo at half size on phones)
const { loadTex, loadBig } = textureLoaders(renderer);

async function boot() {
  setLoad(0.02, 'Modelo del terreno · IGN MDT05 y LiDAR del ICGC', 'Relieve');
  const tmeta = await (await fetch('assets/map/terrain.json')).json();
  const [nearBuf, farBuf] = await Promise.all([fetchGz('assets/map/height_near.bin.gz'), fetchGz('assets/map/height_far.bin.gz')]);
  setLoad(0.12, 'Imagen aérea · ICGC', 'Ortofoto');
  const [groundTex, farTex, splatTex] = await Promise.all([loadBig('assets/map/ground.webp', true, [92, 90, 80, 255], true), loadTex('assets/map/far.webp'), loadBig('assets/map/splat.webp', false, [0, 0, 0, 255], 'gpu')]);
  setLoad(0.2, 'Plantas y alturas · Catastro', 'Edificios');
  const [bpack, vpack, spack] = await Promise.all([loadPack('assets/map/buildings.bin.gz'), loadPack('assets/map/vectors.bin.gz'), loadPack('assets/map/sidewalks.bin.gz')]);
  setLoad(0.26, 'Árboles, coches aparcados y mobiliario', 'Calles');
  const [tpack, cpack, ppack, wpack, mpack, opack] = await Promise.all([loadPack('assets/map/trees.bin.gz'), loadPack('assets/map/cars.bin.gz'), loadPack('assets/map/props.bin.gz'), loadPack('assets/map/walls.bin.gz'), loadPack('assets/map/marks.bin.gz').catch(() => null), loadPack('assets/map/omarks.bin.gz').catch(() => null)]);
  // retaining-wall cells split on the wall line (tools/mapbuild retaining_feet); older builds have none
  const feetArr = tmeta.feet ? new Float32Array(await fetchGz('assets/map/feet.bin.gz')) : null;
  const terrain = new Terrain(tmeta, new Uint16Array(nearBuf), new Uint16Array(farBuf), feetArr);
  terrain.build({ groundTex, groundInfo: [-3500, -4000, 7000, 8000], farTex, farInfo: [-12000, -12000, 24000, 24000] });
  terrain.uniforms.splatMap.value = splatTex;
  // near-field 10 cm orthophoto detail (fields, verges, tracks); &hi=0 turns it off
  let groundDetail = null;
  if (params.has('hi') ? params.get('hi') !== '0' : Q.hi) {
    try {
      groundDetail = new GroundDetail(renderer, await (await fetch('assets/map/ortho_hi/index.json')).json());
      terrain.uniforms.hiMap.value = groundDetail.atlas; terrain.uniforms.hiSlots.value = groundDetail.slots; terrain.uniforms.hiOn.value = 1;
    } catch (e) { console.warn('no near-field ortho detail', e); }
  }
  scene.add(terrain.group);
  const atmoOpts = { shadowSize: Q.shadowSize, shadowRange: Q.shadowRange };
  if (params.has('exp')) atmoOpts.exposure = +params.get('exp');
  if (params.has('shade')) atmoOpts.shadeTint = params.get('shade').split(',').map(Number);
  // calibration overrides: &atmo=turbidity:4,rayleigh:1,clouds:0,skyBright:0.3,wb:1.1/1/0.85 (vectors with /)
  if (params.has('atmo')) for (const kv of params.get('atmo').split(',')) {
    const [k, v] = kv.split(':'); atmoOpts[k] = v.includes('/') ? v.split('/').map(Number) : +v;
  }
  const atmo = new Atmosphere(renderer, scene, atmoOpts);
  const autoExp = new AutoExposure(renderer, { enabled: params.get('ae') !== '0', target: params.has('aet') ? +params.get('aet') : undefined });
  const water = new Water(terrain);
  scene.add(water.mesh);
  // what is solid in the map (world/collision.js), read from the packs before the engine takes them: the camera
  // does not go through walls, and the games built on this map get their collisions from the same place
  // bridges are drawn flat: without this the barriers of the road above close the road below (Av. del Mar under the C-32)
  console.info('crossings opened', openCrossings(wpack, vpack).crossings);
  const statics = extractStatics({ bpack, wpack, cpack, ppack, tpack, vpack, spack }, (x, z) => terrain.heightAt(x, z));
  const buildings = new Buildings(bpack);
  await buildings.init();
  scene.add(buildings.group);
  console.info('landmarks: surveyed wall segments replaced', excludeWalls(wpack));
  // traffic (?trafico=1, or ?trafico=N cars; world/traffic.js): the road network is read from the vectors pack
  // before the streets take it
  const roadGraph = params.has('trafico') && params.get('trafico') !== '0' ? buildRoadGraph(vpack, ppack, { heightAt: (x, z) => terrain.heightAt(x, z), parked: cpack, statics }) : null;
  const streets = new Streets(terrain.near, spack, vpack, wpack, mpack, opack);
  await streets.init();
  scene.add(streets.group);
  // grass and weeds near the camera (&grass=0 turns them off)
  const grass = (params.has('grass') ? params.get('grass') !== '0' : Q.grass) ? new Grass(renderer, terrain) : null;
  if (grass) scene.add(grass.mesh);
  const trees = new Trees(tpack, terrain);
  trees.build(renderer);
  scene.add(trees.group);
  const cars = new Cars(cpack, terrain);
  await cars.load('assets/models/cars.glb');
  scene.add(cars.group);
  const props = new Props(ppack, terrain);
  await props.load('assets/models/props.glb');
  scene.add(props.group);
  // the cars obey the traffic lights the props show: the same clock as their lenses
  const traffic = roadGraph ? new Traffic(roadGraph, { scene, models: await loadTrafficModels('assets/models/cars.glb'), count: +params.get('trafico') > 1 ? +params.get('trafico') : undefined, signalTime: () => propUniforms.uTime.value }) : null;
  if (traffic) traffic.camera = camera;
  // hand-modelled places (world/landmarks/): built near the camera
  const landmarks = new Landmarks(terrain);
  scene.add(landmarks.group);
  // night and rain (world/weather.js): ?hora=noche|anochecer, ?lluvia=0..1, ?mojado=0..1 (wet ground, no rain),
  // ?rayos=1 (lightning). By day and dry nothing of it runs.
  const weather = new Weather(renderer, scene, { atmo, terrain, props, autoExp });
  weather.iblGain = 2.9;                  // the glossy env gain above (lights_fragment_maps): undone on wet ground
  const hora = params.get('hora');
  const wx = { night: hora === 'noche' ? 1 : hora === 'anochecer' ? 0.62 : 0, instant: true };
  if (params.has('lluvia')) wx.rain = params.get('lluvia') === '' ? 1 : +params.get('lluvia');
  if (params.has('mojado')) wx.wet = +params.get('mojado') || 0;
  if (params.has('rayos')) wx.lightning = params.get('rayos') !== '0';
  weather.set(wx);

  // ambient occlusion on the sky fill (render/ssao.js): every solid, opaque lit material reads it
  const noAO = new Set([buildings.barsMat, streets.fenceMat, water.material, atmo.sky.material]);
  const aoMats = new Set([buildings.facadeMat, buildings.roofMat, buildings.balcMat, streets.mat, streets.markMat, streets.wallMat, terrain.material]);
  for (const g of [cars.group, props.group, ...(traffic ? [traffic.group] : [])]) g.traverse((o) => {
    const m = o.material;
    if (o.isMesh && m && !Array.isArray(m) && m.isMeshStandardMaterial && !(m.alphaTest > 0) && !m.transparent) aoMats.add(m);
  });
  for (const m of aoMats) if (!noAO.has(m)) withSSAO(m);
  weather.patch(water.material, { wet: false });
  weather.patchScene(scene);              // the lit materials the map's factories do not hook (bark, glass, grass...)
  const ssao = new SSAO(renderer, scene, camera, {
    enabled: params.has('ao') ? params.get('ao') !== '0' : Q.ssao,
    radius: params.has('aor') ? +params.get('aor') : undefined,
    exclude: [trees.group],
    excludeMaterials: [...noAO],
  });
  ssao.debug = params.has('aodbg');
  // calibration harness (tools/review/scripts/calib.py): ?mask=sky paints the sky dome pure magenta
  // and the trees pure green (leaves through their shader, trunks as an unlit green)
  // foliage calibration: &leaf=tint r/g/b,shadow floor,sky fill,transmission
  if (params.has('leaf')) {
    const [t, sh, sk, tr] = params.get('leaf').split(',');
    if (t) treeUniforms.uLeafTint.value.set(...t.split('/').map(Number));
    if (sh) treeUniforms.uLeafShMin.value = +sh;
    if (sk) treeUniforms.uLeafSky.value = +sk;
    if (tr) treeUniforms.uLeafTr.value = +tr;
  }
  if (params.get('mask') === 'sky') {
    atmo.sky.material.uniforms.skyMask.value = 1; atmo.sky.material.toneMapped = false; atmo.sky.material.needsUpdate = true;
    treeUniforms.uMask.value = 1;
    const green = new THREE.MeshBasicMaterial({ color: 0x00ff00, toneMapped: false, fog: false });
    trees.group.traverse((o) => { if (o.isMesh && !(o.material.alphaTest > 0)) o.material = green; });
  }

  const fly = new FlyCam(camera, canvas, (x, z) => terrain.heightAt(x, z), statics);   // never under eye height, never through walls; G = walk
  if (params.get('col') === '0') fly.collide = false;                            // ?col=0: fly through everything (inspection)
  if (params.has('eye')) fly.setEye(+params.get('eye'));                         // eye height over the sidewalk, m
  if (navigator.maxTouchPoints > 0) new TouchPad(fly, canvas);                   // phones/tablets: stick + drag to look
  const cam = (params.get('cam') || '-1540,60,-1500,0.6,-0.25').split(',').map(Number);
  if (cam[1] < 0) cam[1] = terrain.heightAt(cam[0], cam[2]) - cam[1];
  fly.set(cam[0], cam[1], cam[2], cam[3], cam[4]);
  if (params.has('fov')) { camera.fov = +params.get('fov'); camera.updateProjectionMatrix(); }   // vertical degrees
  if (params.has('fdbg')) facadeUniforms.uDebug.value = +params.get('fdbg');
  if (params.has('env')) scene.environmentIntensity = +params.get('env');
  if (params.has('sun')) { const [e, a] = params.get('sun').split(',').map(Number); atmo.setSun(e, a); }
  buildings.requestAll(camera.position.x, camera.position.z);
  streets.requestAll(camera.position.x, camera.position.z);
  buildings.onProgress = (n, t) => setLoad(0.3 + 0.7 * n / t, `${n.toLocaleString('es')} de ${t.toLocaleString('es')} manzanas`, 'Construyendo la ciudad');

  let hidden = false, coverN = 0;
  const clock = new THREE.Timer();
  let frames = 0, acc = 0, fps = 0, nLandmarks = -1;
  // dynamic resolution, except when the pixel ratio is pinned (?pr=, the review harness)
  const gpuShort = (Q.gpu || '?').replace(/^ANGLE \((.*)\)$/, '$1').replace(/\s*\(0x[0-9a-f]+\)|Direct3D.*$|OpenGL.*$|, *$/gi, '').replace(/^[^,]*,\s*/, '').replace(/[,\s]+$/, '').slice(0, 36);
  const governor = params.has('pr') ? null : new ResolutionGovernor(renderer, { cap: pixelRatioCap(), min: Q.prMin });
  if (governor) addEventListener('resize', () => governor.setCap(pixelRatioCap()));
  window.__game = { scene, camera, renderer, terrain, buildings, streets, trees, cars, props, landmarks, atmo, autoExp, fly, ssao, groundDetail, grass, quality: Q, governor, statics, weather };
  window.__game.traffic = traffic; window.__game.roadGraph = roadGraph;
  // a lost WebGL context (GPU reset, driver update, a phone reclaiming memory): three.js restores its own objects
  // when it comes back; geometry whose CPU arrays were dropped is rebuilt (sky, exposure, ortho atlas, SSAO: their
  // own listeners). On the loss the scene's GL bookkeeping is released, or disposing anything that lived through it
  // would later delete handles of the dead context (render/contextLoss.js). Registered after the renderer's, so
  // three.js is ready when the restore handler runs.
  // While it is lost nothing is drawn: three.js skips render() itself but not setRenderTarget(), so the SSAO prepass
  // would set its targets up again on the dead context (and bring the stale listeners back).
  let ctxLost = false;
  canvas.addEventListener('webglcontextlost', () => { ctxLost = true; console.warn('WebGL context lost'); releaseOnLoss(scene); });
  canvas.addEventListener('webglcontextrestored', () => {
    ctxLost = false;
    const nb = buildings.rebuildLost(), ns = streets.rebuildLost();
    console.info('WebGL context restored: rebuilding', nb, 'building and', ns, 'street chunks');
  });
  // on phones and tablets, at most 60 frames a second on 90/120/144 Hz screens (core/frameCap.js; ?fps=N, ?fps=0 lifts it)
  const capFrame = frameCap();
  function frame(now) {
    if (!capFrame(now)) { requestAnimationFrame(frame); return; }
    clock.update();
    const rawDt = clock.getDelta(), dt = Math.min(rawDt, 0.1);
    if (governor && hidden) governor.update(rawDt * 1000, performance.now());
    const t = clock.getElapsed();
    fly.update(dt);
    if (groundDetail) groundDetail.update(camera.position.x, camera.position.z);
    if (grass) grass.update(camera, t);
    water.update(t);
    buildings.update(camera);
    streets.update(camera);
    cars.update(camera);
    props.update(camera);
    if (traffic) { traffic.lights = weather.night; traffic.update(dt, camera.position); }
    landmarks.update(camera);
    // landmarks are built as the camera nears: the weather hooks go on as soon as one appears, before it is drawn
    // (otherwise its shaders were compiled twice, plain when first seen and hooked a moment later)
    if (landmarks.group.children.length !== nLandmarks || (frames & 63) === 0) { nLandmarks = landmarks.group.children.length; weather.patchScene(landmarks.group); }
    weather.update(dt, camera);
    treeUniforms.uTime.value = t;
    treeUniforms.uSunDir.value.copy(atmo.sunDir);
    treeUniforms.uSunCol.value.copy(atmo.sun.color).multiplyScalar(atmo.sun.intensity);
    facadeUniforms.uTime.value = t;
    facadeUniforms.uSunDir.value.copy(atmo.sunDir);
    const focus = camera.position.clone();
    focus.y = terrain.heightAt(focus.x, focus.z);
    atmo.update(focus.addScaledVector(new THREE.Vector3(-Math.sin(fly.yaw), 0, -Math.cos(fly.yaw)), 60));
    terrain.update(camera); trees.update(camera);      // after the sky: in the sun's pass they draw what its shadow map covers
    renderer.toneMappingExposure = atmo.exposure * autoExp.scale;
    // behind the loading screen the city is drawn only every 8th frame: enough to upload chunks and compile
    // shaders as they come, while the build and the screen's own background get the rest of the machine
    const covered = window.__loadingCovers && !window.__grab && (++coverN & 7);
    if (!ctxLost && !covered && !ssao.render()) renderer.render(scene, camera);
    // test harness: grab the frame right after rendering it (no extra frame, no preserveDrawingBuffer)
    if (window.__grab && !ctxLost) { window.__grabbed = canvas.toDataURL('image/jpeg', 0.92); window.__grab = false; }
    autoExp.update(dt);
    frames++; acc += dt;
    if (acc > 0.5) { fps = frames / acc; frames = 0; acc = 0; }
    const p = camera.position;
    $('debug').textContent = `${fps.toFixed(0)} fps  ${fly.walk ? 'andando (G)' : 'vuelo (G: andar)'}  x ${p.x.toFixed(0)} y ${p.y.toFixed(0)} z ${p.z.toFixed(0)}  calls ${renderer.info.render.calls} tris ${(renderer.info.render.triangles / 1e6).toFixed(2)}M  edif ${buildings.chunks.size}+${buildings.built}/${buildings.total}  árboles ${trees.visible}  coches ${cars.visible}  props ${props.visible}${traffic ? `  tráfico ${traffic.count} ${traffic.stats.ms.toFixed(2)}+${traffic.stats.msDraw.toFixed(2)}ms` : ''}  exp ${renderer.toneMappingExposure.toFixed(2)}  ${Q.tier}${Q.forced ? '*' : ''} pr ${renderer.getPixelRatio().toFixed(2)}/${devicePixelRatio.toFixed(2)}  ${gpuShort}`;
    if (!hidden && (buildings.done || params.has('fast'))) { setLoad(1, 'Gavà está lista', 'Listo'); if (window.__loadingDone) window.__loadingDone(); else $('loading').classList.add('hidden'); hidden = true; }
    window.__ready = buildings.done && streets.done;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
boot().catch((e) => { console.error(e); $('loading').classList.add('error'); $('loadstage').textContent = 'Error'; $('loadtext').textContent = e.message; });
