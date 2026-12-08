// Procedural traffic lights, signal cabinet and sign posts (types placed by tools/mapbuild/signals.py).
// Local frame: origin at the foot of the post, +y up, +x = where the head / sign face points (toward the traffic it
// serves), +z = toward the carriageway for kerbside columns (the arm of tl_arm reaches over the lanes along +z; the
// facade of sign_wall is on -z).
// Each builder returns { body: [{geo, pbr}] (car material, PROP_PBR slots), lens: geometry with aLamp | null,
// face: sign quad | null }. Sizes from Street View in Gavà: light grey galvanised columns (Ø 11-13 cm, 3.4 m;
// 6.6 m with arm), black 3 x 200 mm heads with visors, small 2-aspect pedestrian heads, signs on Ø 7.6 cm posts with
// the plate's lower edge at ~2.1 m.
// Bus stops (tools/mapbuild/busstops.py) use the same frame: +x along the kerb, +z toward the carriageway; their
// panels pick fixed atlas cells (aCell) and the shelter adds glass panes ({ glass }).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FACES } from './signFaces.js';
import { PLATE } from './streetNames.js';

export const PARAM_TYPES = new Set(['tl_veh', 'tl_arm', 'tl_ped', 'tl_box', 'sign', 'sign_wall', 'bus_pole', 'bus_shelter', 'bus_shelter_ad',
  'bus_totem', 'bus_shelter_grey', 'bus_shelter_grey_ad', 'street_name', 'street_name_v', 'street_name_c']);
const F = Object.fromEntries(FACES.map((f, i) => [f, i]));

const M4 = () => new THREE.Matrix4();
function at(geo, x, y, z, rx = 0, ry = 0, rz = 0) {
  geo.applyMatrix4(M4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  geo.applyMatrix4(M4().makeTranslation(x, y, z));
  return geo;
}
// open shells (visors) are seen from both sides: add the flipped copy
function twoSided(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  const b = g.clone();
  const p = b.attributes.position.array, n = b.attributes.normal.array;
  for (let i = 0; i < p.length; i += 9) {
    for (let k = 0; k < 3; k++) { const t = p[i + 3 + k]; p[i + 3 + k] = p[i + 6 + k]; p[i + 6 + k] = t; }
    for (let k = 0; k < 3; k++) { const t = n[i + 3 + k]; n[i + 3 + k] = n[i + 6 + k]; n[i + 6 + k] = t; }
  }
  for (let i = 0; i < n.length; i++) n[i] = -n[i];
  for (const x of [g, b]) for (const k of Object.keys(x.attributes)) if (k !== 'position' && k !== 'normal') x.deleteAttribute(k);
  return mergeGeometries([g, b]);
}
const cyl = (r0, r1, h, seg) => new THREE.CylinderGeometry(r0, r1, h, seg, 1);
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);

// a signal head facing +x, centred at (x, y, z): n lenses of radius lr, spacing sp; lamps = aLamp per lens (top first)
function head(x, y, z, w, h, d, lr, sp, lamps, lod) {
  const body = [{ geo: at(box(d, h, w), x, y, z), pbr: 'tlblack' }];
  const lens = [];
  lamps.forEach((L, i) => {
    const ly = y + sp * ((lamps.length - 1) / 2 - i);
    const c = at(new THREE.CircleGeometry(lr, lod ? 8 : 18), x + d / 2 + 0.003, ly, z, 0, Math.PI / 2, 0);
    const a = new Float32Array(c.attributes.position.count).fill(L);
    c.setAttribute('aLamp', new THREE.BufferAttribute(a, 1));
    for (const k of Object.keys(c.attributes)) if (!['position', 'normal', 'aLamp'].includes(k)) c.deleteAttribute(k);
    lens.push(c);
    if (!lod) {
      // visor: upper half tube in front of the lens
      const v = new THREE.CylinderGeometry(lr * 1.18, lr * 1.18, lr * 1.9, 14, 1, true, Math.PI, Math.PI);
      body.push({ geo: twoSided(at(v, x + d / 2 + lr * 0.95, ly + 0.004, z, 0, 0, -Math.PI / 2)), pbr: 'tlblack' });
    }
  });
  return { body, lens };
}

function column(h, r, lod) {
  const seg = lod ? 6 : 14;
  const parts = [{ geo: at(cyl(r, r * 1.08, h, seg), 0, h / 2, 0), pbr: 'galv' }];
  if (!lod) parts.push({ geo: at(cyl(r * 1.9, r * 2.1, 0.1, seg), 0, 0.05, 0), pbr: 'galv' },
    { geo: at(cyl(r * 1.05, r * 1.05, 0.04, seg), 0, h, 0), pbr: 'galv' });
  return parts;
}

function vehicleHead(x, y, z, lod) {
  const hd = head(x, y, z, 0.3, 0.9, 0.22, 0.1, 0.29, [0, 1, 2], lod);
  if (!lod) hd.body.push({ geo: at(box(x - 0.06, 0.06, 0.06), (x - 0.11) / 2 + 0.06, y + 0.3, z), pbr: 'tlblack' },
    { geo: at(box(x - 0.06, 0.06, 0.06), (x - 0.11) / 2 + 0.06, y - 0.3, z), pbr: 'tlblack' });
  return hd;
}

function merge(...hs) {
  const body = [], lens = [];
  for (const h of hs) { body.push(...h.body); if (h.lens) lens.push(...h.lens); }
  return { body, lens: lens.length ? mergeGeometries(lens) : null, face: null };
}

// atlas quads [w, h, x, y, z, ry, cell]: PlaneGeometry faces +z, ry = PI/2 turns it to +x. aCell is added to the
// instance's face index (sign material): 0 for the traffic signs, whose face comes with the instance
function faces(list) {
  return mergeGeometries(list.map(([w, h, x, y, z, ry, cell]) => {
    const g = at(new THREE.PlaneGeometry(w, h), x, y, z, 0, ry, 0);
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    g.setAttribute('aCell', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(cell), 1));
    return g;
  }));
}
const signFace = (x, y, z) => faces([[0.75, 0.75, x, y, z, Math.PI / 2, 0]]);
// glass panes [w, h, x, y, z, ry]
function panes(list) {
  return mergeGeometries(list.map(([w, h, x, y, z, ry]) => {
    const g = at(new THREE.PlaneGeometry(w, h), x, y, z, 0, ry, 0);
    g.deleteAttribute('uv');
    return g;
  }));
}

function namePlate(W, H) {
  const Y = 2.75;
  const g = at(new THREE.PlaneGeometry(W, H), 0, Y, 0.0125);
  return { body: [{ geo: at(box(W + 0.012, H + 0.012, 0.012), 0, Y, 0.006), pbr: 'name_plate' }], lens: null, face: null, name: g };
}

// AMB bus shelter (Street View, Gavà: Colomeres, Av. Europa, La Murtra): 4 m long, grey steel posts, a thin flat
// roof overhanging the kerb with a yellow fascia all round, a glass back wall with rails, the network map behind
// the glass, yellow seats, a name plate on the roof; some carry a lit advertising panel at one end (ad).
// Origin: centre of the footprint on the sidewalk; the open front faces +z (the road).
// grey: Viladecans / Castelldefels (Av. de la Constitució): the same frame all grey, steel seats.
function shelter(lod, ad, grey = false) {
  const trim = grey ? 'shelter' : 'amb_yellow';
  const L = 4.0, x0 = -L / 2, x1 = L / 2, zb = -0.7, zf = 0.35, H = 2.45;
  const P = [], post = (x, z) => P.push({ geo: at(box(0.07, H, 0.07), x, H / 2, z), pbr: 'shelter' });
  post(x0 + 0.1, zb); post(x1 - 0.1, zb); post(x0 + 0.1, zf); post(x1 - 0.1, zf);
  P.push({ geo: at(box(L + 0.2, 0.06, 1.75), 0, H + 0.03, 0), pbr: 'shelter' },
    { geo: at(box(L + 0.26, 0.14, 0.03), 0, H + 0.04, 0.89), pbr: trim });
  if (!lod) P.push({ geo: at(box(L + 0.26, 0.14, 0.03), 0, H + 0.04, -0.89), pbr: trim },
    { geo: at(box(0.03, 0.14, 1.75), x0 - 0.115, H + 0.04, 0), pbr: trim },
    { geo: at(box(0.03, 0.14, 1.75), x1 + 0.115, H + 0.04, 0), pbr: trim });
  // back wall rails, the map's frame, the roof plate on two legs
  for (const y of lod ? [0.12] : [0.12, 0.95, 2.36]) P.push({ geo: at(box(L - 0.2, 0.05, 0.04), 0, y, zb), pbr: 'shelter' });
  P.push({ geo: at(box(1.38, 0.93, 0.05), 0.8, 1.6, zb + 0.045), pbr: 'shelter' },
    { geo: at(box(0.9, 0.3, 0.06), x0 + 0.6, H + 0.28, 0.45), pbr: 'shelter' });
  if (!lod) {
    P.push({ geo: at(box(0.04, 0.12, 0.04), x0 + 0.35, H + 0.09, 0.45), pbr: 'shelter' }, { geo: at(box(0.04, 0.12, 0.04), x0 + 0.85, H + 0.09, 0.45), pbr: 'shelter' });
    // yellow seats on a bar (AMB)
    P.push({ geo: at(box(2.3, 0.05, 0.05), -0.75, 0.38, zb + 0.22), pbr: 'shelter' });
    for (const x of [-1.85, 0.35]) P.push({ geo: at(box(0.05, 0.38, 0.05), x, 0.19, zb + 0.22), pbr: 'shelter' });
    for (let i = 0; i < 4; i++) {
      const x = -1.6 + i * 0.56;
      P.push({ geo: at(box(0.44, 0.04, 0.36), x, 0.44, zb + 0.24), pbr: trim },
        { geo: at(box(0.44, 0.34, 0.03), x, 0.65, zb + 0.07, -0.12, 0, 0), pbr: trim });
    }
  }
  const glass = [[L - 0.3, 2.2, 0, 1.25, zb, 0]];
  const fl = [[1.3, 0.85, 0.8, 1.6, zb + 0.072, 0, F.BUS_INFO],
    [0.9, 0.3, x0 + 0.6, H + 0.28, 0.481, 0, F.BUS_NAME], [0.9, 0.3, x0 + 0.6, H + 0.28, 0.419, Math.PI, F.BUS_NAME]];
  if (ad) {
    // lit panel across the downstream end, under the roof
    P.push({ geo: at(box(0.16, 1.9, 1.3), x1 - 0.1, 1.07, zb + 0.66), pbr: 'shelter' });
    fl.push([1.2, 1.75, x1 - 0.019, 1.07, zb + 0.66, Math.PI / 2, F.BUS_AD1], [1.2, 1.75, x1 - 0.181, 1.07, zb + 0.66, -Math.PI / 2, F.BUS_AD2]);
    glass.push([0.95, 2.2, x0 + 0.1, 1.25, zb + 0.5, Math.PI / 2]);
  } else glass.push([0.95, 2.2, x0 + 0.1, 1.25, zb + 0.5, Math.PI / 2], [0.95, 2.2, x1 - 0.1, 1.25, zb + 0.5, Math.PI / 2]);
  return { body: P, lens: null, face: faces(fl), glass: panes(glass) };
}

export const PROC = {
  tl_veh: (lod) => merge({ body: column(3.4, 0.06, lod) }, vehicleHead(0.2, 2.75, 0, lod)),
  tl_ped: (lod) => {
    const h = head(0.17, 2.45, 0, 0.25, 0.56, 0.18, 0.085, 0.26, [3, 4], lod);
    if (!lod) h.body.push({ geo: at(box(0.11, 0.05, 0.05), 0.08, 2.45, 0), pbr: 'tlblack' });
    return merge({ body: column(3.0, 0.055, lod) }, h);
  },
  tl_arm: (lod) => {
    const parts = column(6.6, 0.095, lod);
    const seg = lod ? 5 : 10;
    // arm over the lanes, rising slightly, and a diagonal brace
    const arm = at(cyl(0.05, 0.06, 4.7, seg), 0, 6.2, 2.3, Math.PI / 2 - 0.06, 0, 0);
    parts.push({ geo: arm, pbr: 'galv' });
    if (!lod) parts.push({ geo: at(cyl(0.03, 0.03, 2.0, 6), 0, 5.7, 0.85, Math.PI / 2 - 0.62, 0, 0), pbr: 'galv' },
      { geo: at(box(0.05, 0.35, 0.05), 0, 6.15, 4.25), pbr: 'tlblack' });
    return merge({ body: parts }, vehicleHead(0.08, 5.55, 4.25, lod), vehicleHead(0.24, 2.75, 0, lod));
  },
  tl_box: (lod) => ({
    body: [{ geo: at(box(0.42, 1.25, 0.85), 0, 0.725, 0), pbr: 'cabinet' }, { geo: at(box(0.5, 0.1, 0.93), 0, 0.05, 0), pbr: 'concrete' },
      ...(lod ? [] : [{ geo: at(box(0.47, 0.04, 0.9), 0, 1.37, 0), pbr: 'cabinet' }, { geo: at(box(0.01, 1.0, 0.012), 0.215, 0.75, 0), pbr: 'darkmetal' }])],
    lens: null, face: null,
  }),
  sign: (lod) => ({
    body: [{ geo: at(cyl(0.038, 0.038, 2.85, lod ? 5 : 10), 0, 1.425, 0), pbr: 'galv' },
      ...(lod ? [] : [{ geo: at(box(0.03, 0.05, 0.1), 0.03, 2.2, 0), pbr: 'galv' }, { geo: at(box(0.03, 0.05, 0.1), 0.03, 2.7, 0), pbr: 'galv' }])],
    lens: null, face: signFace(0.05, 2.47, 0),
  }),
  // AMB stop pole: dark post, a double-sided plate across the kerb line (seen by the bus driver coming along it),
  // the timetable case at eye height
  bus_pole: (lod) => ({
    body: [{ geo: at(cyl(0.035, 0.035, 3.0, lod ? 5 : 10), 0, 1.5, 0), pbr: 'darkmetal' },
      { geo: at(box(0.03, 0.56, 0.42), 0, 2.66, -0.25), pbr: 'galv' },
      ...(lod ? [] : [{ geo: at(box(0.07, 0.5, 0.22), 0, 1.5, -0.14), pbr: 'galv' }, { geo: at(box(0.02, 0.04, 0.22), 0, 2.85, -0.12), pbr: 'galv' }])],
    lens: null,
    face: faces([[0.42, 0.56, 0.017, 2.66, -0.25, Math.PI / 2, F.BUS_POLE], [0.42, 0.56, -0.017, 2.66, -0.25, -Math.PI / 2, F.BUS_POLE]]),
  }),
  bus_shelter: (lod) => shelter(lod, false),
  bus_shelter_ad: (lod) => shelter(lod, true),
  bus_shelter_grey: (lod) => shelter(lod, false, true),
  bus_shelter_grey_ad: (lod) => shelter(lod, true, true),
  // AMB totem: a 2.7 m dark box column, its broad faces along the kerb, a bright steel strip down the road side,
  // a small solar panel tilted on top; pictogram + display above the timetable on both faces
  bus_totem: (lod) => ({
    body: [{ geo: at(box(0.11, 2.62, 0.3), 0, 1.31, 0), pbr: 'darkmetal' },
      ...(lod ? [] : [{ geo: at(box(0.115, 2.5, 0.035), 0, 1.27, 0.14), pbr: 'galv' },
        { geo: at(box(0.04, 0.1, 0.04), 0, 2.67, 0), pbr: 'darkmetal' },
        { geo: at(box(0.42, 0.025, 0.34), 0, 2.74, 0, 0, 0, 0.35), pbr: 'tlblack' }])],
    lens: null,
    face: faces([[0.28, 1.05, 0.0555, 1.98, -0.01, Math.PI / 2, F.BUS_TOTEM], [0.28, 1.05, -0.0555, 1.98, -0.01, -Math.PI / 2, F.BUS_TOTEM],
      [0.28, 0.75, 0.0555, 1.0, -0.01, Math.PI / 2, F.BUS_TT], [0.28, 0.75, -0.0555, 1.0, -0.01, -Math.PI / 2, F.BUS_TT]]),
  }),
  // street-name plates on a facade or garden wall (tools/mapbuild/streetnames.py): origin on the wall surface, the
  // plate's centre 2.75 m up (dy moves it for garden walls and posts), its face toward the street (+z); the
  // lettering is the name atlas (src/world/streetNames.js), picked by instanceColor.r. One shape per town style.
  street_name: () => namePlate(...PLATE[0]),
  street_name_v: () => namePlate(...PLATE[1]),
  street_name_c: () => namePlate(...PLATE[2]),
  // the post a plate stands on at an open corner (Viladecans, Castelldefels); the plates come as their own props
  name_post: (lod) => ({
    body: [{ geo: at(cyl(0.03, 0.03, 2.55, lod ? 5 : 8), 0, 1.275, 0), pbr: 'galv' },
      ...(lod ? [] : [{ geo: at(cyl(0.034, 0.034, 0.03, 8), 0, 2.565, 0), pbr: 'galv' }])],
    lens: null, face: null,
  }),
  sign_wall: (lod) => ({
    body: lod ? [{ geo: at(box(0.03, 0.04, 0.12), 0, 2.6, -0.42), pbr: 'galv' }]
      : [{ geo: at(box(0.03, 0.04, 0.14), 0, 2.85, -0.42), pbr: 'galv' }, { geo: at(box(0.03, 0.04, 0.14), 0, 2.35, -0.42), pbr: 'galv' }],
    lens: null, face: signFace(0.0, 2.6, 0),
  }),
};
