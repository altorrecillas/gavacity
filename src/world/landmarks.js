// Hand-modelled landmarks: single places rebuilt detail by detail from Street View (a bar's shopfront, the
// escalator to the archaeological park, …). Each one is built when the camera comes within BUILD m and freed
// beyond FREE m; meshes are merged per material, so a landmark costs a handful of draw calls.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { withSSAO } from '../render/ssao.js';
import { setClipRegions } from './clip.js';
import { buildWoodpeckers } from './landmarks/woodpeckers.js';
import { buildEscalator, escalatorFootprint } from './landmarks/escalator.js';

const BUILD = 260, FREE = 360;

// facade frame: origin on the facade line at a (y = 0 is sea level), local x along a→b, local z out of the
// facade (the street is on the left walking from a to b), local y up. Shapes are written in (u, y, w) metres.
export function facadeFrame(a, b) {
  const g = new THREE.Group();
  const tx = b[0] - a[0], tz = b[1] - a[1], L = Math.hypot(tx, tz);
  g.position.set(a[0], 0, a[1]);
  g.rotation.y = Math.atan2(-tz / L, tx / L);
  g.userData.T = new THREE.Vector3(tx / L, 0, tz / L);
  g.userData.N = new THREE.Vector3(-tz / L, 0, tx / L);
  g.userData.toWorld = (u, w) => [a[0] + g.userData.T.x * u + g.userData.N.x * w, a[1] + g.userData.T.z * u + g.userData.N.z * w];
  return g;
}

// geometry collector: boxes / any geometry in local metres, merged per material key on build()
export class Kit {
  constructor() { this.parts = new Map(); }
  add(key, geo) {
    if (!this.parts.has(key)) this.parts.set(key, []);
    this.parts.get(key).push(geo.index ? geo.toNonIndexed() : geo);
    return geo;
  }
  // axis-aligned box from (u0, y0, w0) to (u1, y1, w1); UVs in metres / scale, grain along the longest side
  box(key, u0, u1, y0, y1, w0, w1, scale = 1, grain = true) {
    const g = new THREE.BoxGeometry(Math.abs(u1 - u0), Math.abs(y1 - y0), Math.abs(w1 - w0));
    g.translate((u0 + u1) / 2, (y0 + y1) / 2, (w0 + w1) / 2);
    metricUV(g, scale, grain);
    return this.add(key, g);
  }
  build(mats, shadows = true) {
    const grp = new THREE.Group();
    for (const [key, list] of this.parts) {
      const m = mats[key];
      if (!m) { console.warn('landmark: no material', key); continue; }
      const geo = mergeGeometries(list, false);
      for (const g of list) g.dispose();
      const mesh = new THREE.Mesh(geo, m);
      mesh.castShadow = shadows && !m.userData.noShadow; mesh.receiveShadow = true;
      mesh.name = key;
      grp.add(mesh);
    }
    this.parts.clear();
    return grp;
  }
}

// planar UVs from local positions (metres / scale): each face picks the two axes it spans; with grain the
// texture's v (the wood grain) follows the longer of them
export function metricUV(g, scale = 1, grain = true) {
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  g.computeBoundingBox();
  const sz = g.boundingBox.getSize(new THREE.Vector3());
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i));
    let a, b, la, lb;
    if (ax > 0.5) { a = p.getZ(i); b = p.getY(i); la = sz.z; lb = sz.y; }
    else if (ay > 0.5) { a = p.getX(i); b = p.getZ(i); la = sz.x; lb = sz.z; }
    else { a = p.getX(i); b = p.getY(i); la = sz.x; lb = sz.y; }
    if (grain && la > lb) [a, b] = [b, a];
    uv.setXY(i, a / scale, b / scale);
  }
  uv.needsUpdate = true;
}

const texCache = new Map();
const texLoader = new THREE.TextureLoader();
export function landmarkTex(name, { srgb = true, repeat = false, aniso = 8 } = {}) {
  const key = name + srgb + repeat;
  if (!texCache.has(key)) {
    const t = texLoader.load('assets/landmarks/' + name);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = aniso;
    texCache.set(key, t);
  }
  return texCache.get(key);
}

export function aoMat(m) { return withSSAO(m); }

const SITES = [
  // Woodpecker's, Av. de l'Eramprunyà 16 (Gavà): shopfront, sign and awning
  { name: 'woodpeckers', at: [-1532, -1996], build: buildWoodpeckers },
  // escalator beside the stairs up to the Parc Arqueològic Mines de Gavà (Av. de l'Eramprunyà)
  { name: 'escalator_minas', at: [-1572, -2015], build: buildEscalator },
];

export class Landmarks {
  constructor(terrain) {
    this.terrain = terrain;
    this.group = new THREE.Group();
    this.sites = SITES.map((s) => ({ ...s, obj: null }));
  }
  // ground cut under the built landmarks (clip.js)
  _clip() { setClipRegions(this.sites.flatMap((s) => (s.obj && s.obj.userData.clip) || [])); }
  update(camera) {
    const cx = camera.position.x, cz = camera.position.z;
    for (const s of this.sites) {
      const d = Math.hypot(s.at[0] - cx, s.at[1] - cz);
      if (!s.obj && d < BUILD) {
        s.obj = s.build(this.terrain);
        this.group.add(s.obj);
        this._clip();
      } else if (s.obj && d > FREE) {
        this.group.remove(s.obj);
        s.obj.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); } });
        s.obj = null;
        this._clip();
      }
      if (s.obj && s.obj.userData.tick && d < 150) s.obj.userData.tick(performance.now() / 1000);   // moving parts
    }
  }
}

// the surveyed walls, fences and rails (walls pack) inside a landmark's footprint are replaced by its model:
// segments whose midpoint falls inside go, the rest of each wall is kept as separate runs (same points)
function inside(x, z, ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
  }
  return c;
}
export function excludeWalls(wallPack) {
  if (!wallPack) return 0;
  const rings = escalatorFootprint();
  const box = rings.map((r) => [Math.min(...r.map((p) => p[0])), Math.max(...r.map((p) => p[0])), Math.min(...r.map((p) => p[1])), Math.max(...r.map((p) => p[1]))]);
  const P = wallPack.arrays.pts, WR = wallPack.arrays.walls, out = [];
  let cut = 0;
  const hit = (x, z) => rings.some((r, i) => x >= box[i][0] && x <= box[i][1] && z >= box[i][2] && z <= box[i][3] && inside(x, z, r));
  for (let i = 0; i < WR.length / 4; i++) {
    const s = WR[i * 4], n = WR[i * 4 + 1], kind = WR[i * 4 + 2], fl = WR[i * 4 + 3];
    if (n < 2) { out.push(s, n, kind, fl); continue; }
    let run = -1;
    for (let k = 0; k < n - 1; k++) {
      const a = (s + k) * 4, b = (s + k + 1) * 4;
      const gone = hit((P[a] + P[b]) / 2, (P[a + 1] + P[b + 1]) / 2);
      if (gone) cut++;
      if (!gone && run < 0) run = k;
      if ((gone || k === n - 2) && run >= 0) {
        const end = gone ? k : k + 1;
        if (end > run) out.push(s + run, end - run + 1, kind, fl);
        run = -1;
      }
    }
  }
  wallPack.arrays.walls = new WR.constructor(out);
  return cut;
}
