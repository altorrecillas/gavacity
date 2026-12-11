"""Global QA of parked cars and street furniture against the game's own street geometry.

Every car (assets/map/cars.bin.gz) and every bin container / standing prop (assets/map/props.bin.gz) is checked
against the asphalt edge (= the curb the game draws), the carriageway width across it, painted crossings, junctions,
building footprints and each other. Prints the count per problem and writes every flagged object, worst first, to
tour/objects_qa.json (objects_poses.py turns them into camera poses for shot/tour.mjs).

usage (from tools/review): PYTHONPATH=../pylibs nice python3 scripts/street_objects_qa.py [x z radius]
"""
import sys, os, json, math, pickle, collections
ROOT = '/media/alejandro/WDBLACK4T/GavaNite'
sys.path[:0] = [ROOT + '/tools/mapbuild']
import numpy as np
import shapely
from shapely.geometry import Point, LineString, Polygon
from shapely.strtree import STRtree
from scipy.spatial import cKDTree
import pack, osm as osmmod, vectors as V

CACHE = ROOT + '/cache/raw/_cache'
G = pickle.load(open(CACHE + '/vectors_geo.pkl', 'rb'))
asph, sw = G['asphalt'], G['sidewalk']
shapely.prepare(asph); shapely.prepare(sw)


def tiles(g, T=48.0):
    """A big (multi)polygon cut into T-metre tiles: area queries against it stay local."""
    out = []
    for p in osmmod.polys_of(g):
        x0, z0, x1, z1 = p.bounds
        for i in range(int(x0 // T), int(x1 // T) + 1):
            for j in range(int(z0 // T), int(z1 // T) + 1):
                c = p.intersection(shapely.box(i * T, j * T, (i + 1) * T, (j + 1) * T))
                out.extend(q for q in osmmod.polys_of(c) if q.area > 0.01)
    return out


swt = tiles(sw)
swtree = STRtree(swt)


def sw_area(f):
    return sum(swt[j].intersection(f).area for j in swtree.query(f))
pieces, _ = pickle.load(open(CACHE + '/catastro.pkl', 'rb'))
bpolys = [p['poly'] for p in pieces]
btree = STRtree(bpolys)
O = pickle.load(open(CACHE + '/osm.pkl', 'rb'))
lots = [g for k, t, g in O.areas(lambda t: t.get('amenity') == 'parking')]
lot_u = shapely.union_all(lots) if lots else None
if lot_u is not None:
    shapely.prepare(lot_u)
CA = pack.load(ROOT + '/assets/map/cars.bin.gz')['arrays']['cars'].reshape(-1, 8).astype(np.float64)
PK = pack.load(ROOT + '/assets/map/props.bin.gz')
PA = PK['arrays']['props'].reshape(-1, 6).astype(np.float64); PT = PK['meta']['types']
VP = pack.load(ROOT + '/assets/map/vectors.bin.gz')
CR = VP['arrays']['crossings'].reshape(-1, 6).astype(np.float64)
JN = VP['arrays']['junctions'].reshape(-1, 2).astype(np.float64)
roads = [(ln, cls, w, fl) for ln, cls, w, fl in G['roads'] if cls in V.MOTOR and not (fl & 6)]
rtree = STRtree([r[0] for r in roads])
AREA = None
if len(sys.argv) >= 4:
    AREA = (float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3]))

# curb = edge of the asphalt, cut in short pieces for nearest-point queries
kp = []
for poly in osmmod.polys_of(asph):
    for r_ in [poly.exterior, *poly.interiors]:
        cs = list(r_.coords)
        for i0 in range(0, len(cs) - 1, 32):
            if len(cs[i0:i0 + 33]) >= 2:
                kp.append(LineString(cs[i0:i0 + 33]))
ktree = STRtree(kp)


def curb_frame(x, z):
    """Nearest curb point, normal into the road, tangent; lat = signed distance of (x, z) into the road."""
    p = Point(x, z)
    pc = kp[ktree.nearest(p)]
    s = pc.project(p); q = pc.interpolate(s)
    a = pc.interpolate(max(0.0, s - 2.0)); b = pc.interpolate(min(pc.length, s + 2.0))
    tx, tz = b.x - a.x, b.y - a.y; tl = math.hypot(tx, tz) or 1.0
    ux, uz = -tz / tl, tx / tl
    if not asph.contains(Point(q.x + ux * 0.6, q.y + uz * 0.6)):
        ux, uz = -ux, -uz
    return q.x, q.y, ux, uz, uz, -ux, (x - q.x) * ux + (z - q.y) * uz


def across(qx, qz, ux, uz, maxd=40.0):
    """Width of asphalt from a curb point straight across the road."""
    d = np.arange(0.3, maxd, 0.25)
    ins = shapely.contains_xy(asph, qx + ux * d, qz + uz * d)
    out = np.nonzero(~ins)[0]
    return float(d[out[0]]) if len(out) else maxd


def obox(x, z, hd, L, W):
    c, s = math.cos(hd), math.sin(hd)
    return Polygon([(x + c * a - s * b, z + s * a + c * b) for a, b in ((-L / 2, -W / 2), (L / 2, -W / 2), (L / 2, W / 2), (-L / 2, W / 2))])


def ext_along(poly, qx, qz, ux, uz):
    """Farthest reach of a footprint into the road from the curb point."""
    co = np.asarray(poly.exterior.coords)
    v = (co[:, 0] - qx) * ux + (co[:, 1] - qz) * uz
    return float(v.max()), float(v.min())


def cross_rect(c):
    x, z, ang, w, kind, dep = c
    # stripes run across the road (length w + a margin), dep along it
    return obox(x, z, ang, dep, w + 2.0)


CRP = [cross_rect(c) for c in CR]
crtree = STRtree(CRP)

objs = []          # dicts: kind, i, x, z, hd, foot (Polygon)
for i, (x, z, hd, ty, rnd, L, h, rgb) in enumerate(CA):
    if AREA and math.hypot(x - AREA[0], z - AREA[1]) > AREA[2]:
        continue
    objs.append(dict(kind='car', i=i, x=x, z=z, hd=hd, L=L, foot=obox(x, z, hd, L, 1.85)))
POLE = {'lamp_pole', 'lamp_rambla', 'tl_veh', 'tl_arm', 'tl_ped', 'sign', 'bus_pole', 'bus_totem', 'name_post', 'bollard'}
for i, (x, z, hd, ty, prm, dy) in enumerate(PA):
    t = PT[int(ty)]
    if AREA and math.hypot(x - AREA[0], z - AREA[1]) > AREA[2]:
        continue
    if t == 'container':
        objs.append(dict(kind='container', i=i, x=x, z=z, hd=hd, foot=obox(x, z, hd, 1.32, 1.80)))
    elif t in POLE:
        objs.append(dict(kind=t, i=i, x=x, z=z, hd=hd, foot=Point(x, z).buffer(0.15 if t != 'bollard' else 0.1, 6)))
    elif t in ('bench', 'bus_shelter', 'bus_shelter_ad', 'bus_shelter_grey', 'bus_shelter_grey_ad', 'bin', 'tl_box'):
        Lw = {'bench': (1.8, 0.6), 'bin': (0.5, 0.5), 'tl_box': (0.6, 0.4)}.get(t, (3.6, 1.5))
        objs.append(dict(kind=t, i=i, x=x, z=z, hd=hd, foot=obox(x, z, hd, Lw[1], Lw[0])))
print('objects', collections.Counter(o['kind'] for o in objs).most_common())

feet = [o['foot'] for o in objs]
ftree = STRtree(feet)
flags = collections.Counter()
bad = []
for k, o in enumerate(objs):
    x, z, f = o['x'], o['z'], o['foot']
    pr = []
    qx, qz, ux, uz, tx, tz, lat = curb_frame(x, z)
    on_a = asph.contains(Point(x, z))
    in_lot = lot_u is not None and lot_u.contains(Point(x, z))
    hi, lo = ext_along(f, qx, qz, ux, uz)
    W = across(qx, qz, ux, uz) if on_a else 0.0
    o.update(lat=lat, W=W, reach=hi, in_lot=in_lot, on_a=on_a)
    if o['kind'] == 'car':
        rel = abs(((o['hd'] - math.atan2(tz, tx) + math.pi / 2) % math.pi) - math.pi / 2)
        o['rel'] = math.degrees(rel)
        if on_a and not in_lot:
            if lat > 3.2 and W - hi > 2.0 and hi < W - 0.3:
                pr.append(('car off the curb, in a lane', lat))
            elif lat > 2.4 and rel < math.radians(25):
                pr.append(('parallel car far from the curb', lat - 1.05))
            if 0.45 < rel < 0.7 or (rel > 0.2 and rel < 0.6 and lat < 2.4):
                pr.append(('odd angle to the curb', math.degrees(rel)))
        # its body over the sidewalk (the game's curb is 14 cm high: the car would sink into it)
        a_sw = sw_area(f)
        if a_sw > 0.8 and not in_lot:
            pr.append(('body over the sidewalk', a_sw))
    elif o['kind'] == 'container':
        rel = abs(((o['hd'] - math.atan2(uz, ux) + math.pi / 2) % math.pi) - math.pi / 2)  # front faces the road
        o['rel'] = math.degrees(rel)
        if on_a and not in_lot:
            if lat > 2.2:
                pr.append(('container off the curb, in a lane', lat))
            if rel > math.radians(20):
                pr.append(('container not square to the curb', math.degrees(rel)))
            if lo < -0.25:
                pr.append(('container half on the curb', -lo))
    else:
        if on_a and lat > 0.6 and not in_lot and o['kind'] not in ('tl_arm',):
            pr.append(('%s standing in the road' % o['kind'], lat))
    if on_a and not in_lot and o['kind'] in ('car', 'container'):
        # what is left of the carriageway between this object and the far curb (cars parked opposite included)
        free = W - hi
        for j in ftree.query(Point(qx + ux * (W / 2), qz + uz * (W / 2)).buffer(W / 2 + 0.5)):
            if j == k or objs[j]['kind'] not in ('car', 'container'):
                continue
            hj, lj = ext_along(feet[j], qx, qz, ux, uz)
            if lj > hi - 0.2 and abs((objs[j]['x'] - x) * tx + (objs[j]['z'] - z) * tz) < 2.5:
                free = min(free, lj - hi)
        o['free'] = free
        if W > 4.0 and free < 2.6:
            pr.append(('street blocked (free width)', 2.6 - free))
    # crossings / buildings / overlaps
    if o['kind'] in ('car', 'container'):
        for j in crtree.query(f):
            if CRP[j].intersection(f).area > 0.4:
                pr.append(('on a zebra crossing', CRP[j].intersection(f).area)); break
        for j in btree.query(f):
            a_ = bpolys[j].intersection(f).area
            if a_ > 0.3:
                pr.append(('inside a building', a_)); break
    for j in ftree.query(f):
        if j <= k:
            continue
        a_ = f.intersection(feet[j]).area
        if a_ > (0.25 if o['kind'] in ('car', 'container') and objs[j]['kind'] in ('car', 'container') else 0.02):
            pr.append(('overlaps %s' % objs[j]['kind'], a_))
    for name, sev in pr:
        flags[name if name.startswith(o['kind']) else o['kind'] + ': ' + name] += 1
    if pr:
        bad.append(dict(kind=o['kind'], i=int(o['i']), x=round(x, 2), z=round(z, 2), hd=round(o['hd'], 3),
                        lat=round(lat, 2), W=round(W, 2), reach=round(hi, 2), rel=round(o.get('rel', -1), 1),
                        free=round(o.get('free', -1), 2), problems=[(n, round(float(s), 2)) for n, s in pr]))
for k_, v in sorted(flags.items(), key=lambda kv: -kv[1]):
    print('%6d  %s' % (v, k_))
ncar = sum(1 for o in objs if o['kind'] == 'car'); ncon = sum(1 for o in objs if o['kind'] == 'container')
print('cars flagged %d / %d, containers flagged %d / %d' % (sum(1 for b in bad if b['kind'] == 'car'), ncar,
                                                           sum(1 for b in bad if b['kind'] == 'container'), ncon))
os.makedirs(ROOT + '/tools/review/tour', exist_ok=True)
json.dump(bad, open(ROOT + '/tools/review/tour/objects_qa.json', 'w'), indent=0)
print('written tour/objects_qa.json', len(bad))
