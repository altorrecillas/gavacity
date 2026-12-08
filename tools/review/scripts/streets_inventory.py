"""Inventory of every named street of Gavà (OSM highways inside the municipal boundary and the play area)
with Street View viewpoints along each one. Writes tour/streets.json."""
import sys, json, math
sys.path.insert(0, 'pylibs')
sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np, geo
from shapely.geometry import shape, LineString, MultiLineString
from shapely.ops import linemerge, unary_union, transform
RAW = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw/osm/'
d = json.load(open(RAW + 'gava_full.json'))
els = d['elements']
node = {e['id']: (e['lon'], e['lat']) for e in els if e['type'] == 'node'}
bj = json.load(open(RAW + 'boundary.json'))
# boundary: overpass relation geometry or geojson
def boundary():
    if 'elements' in bj:
        from shapely.geometry import Polygon
        from shapely.ops import polygonize
        segs = []
        for e in bj['elements']:
            for m in e.get('members', []):
                if m.get('geometry'):
                    segs.append(LineString([(p['lon'], p['lat']) for p in m['geometry']]))
        return unary_union(list(polygonize(unary_union(segs))))
    return shape(bj.get('geometry', bj))
B = boundary()
toW = lambda lon, lat: tuple(map(float, geo.ll_to_world(np.array(lon), np.array(lat))))
Bw = transform(lambda x, y, z=None: geo.ll_to_world(np.asarray(x), np.asarray(y)), B)
from shapely.geometry import box
Bw = Bw.intersection(box(-2500, -3000, 2500, 3000))      # play area (UTM31 E 415200-420200, N 4568600-4574600)
print('boundary area km2', round(Bw.area / 1e6, 2))
KIND = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street',
        'pedestrian', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'track', 'footway', 'cycleway', 'path', 'steps'}
PED = {'footway', 'path', 'cycleway', 'steps', 'pedestrian', 'track'}
streets = {}
for e in els:
    if e['type'] != 'way': continue
    t = e.get('tags', {})
    hw = t.get('highway'); nm = t.get('name')
    if hw not in KIND or not nm: continue
    pts = [node[n] for n in e['nodes'] if n in node]
    if len(pts) < 2: continue
    ln = LineString([toW(*p) for p in pts])
    ln = ln.intersection(Bw)
    if ln.is_empty or ln.length < 5: continue
    s = streets.setdefault(nm, {'name': nm, 'kinds': set(), 'parts': []})
    s['kinds'].add(hw)
    gs = [g for g in (ln.geoms if hasattr(ln, 'geoms') else [ln]) if g.geom_type == 'LineString' and g.length > 1]
    s['parts'] += gs
    if hw not in PED: s.setdefault('motor', []).extend(gs)
out = []
for nm, s in streets.items():
    if not s['parts']: continue
    L = sum(l.length for l in s['parts'])
    u = unary_union(s.get('motor') or s['parts'])     # viewpoints on the carriageway (where the Street View car drove)
    m = linemerge(u) if hasattr(u, 'geoms') else u
    lines = list(m.geoms) if hasattr(m, 'geoms') else [m]
    vps = []
    for l in lines:
        if l.length < 15: continue
        n = max(1, int(round(l.length / 110)))
        for k in range(n):
            d0 = l.length * (k + 0.5) / n
            p = l.interpolate(d0); q = l.interpolate(min(l.length, d0 + 4)); r = l.interpolate(max(0, d0 - 4))
            h = math.degrees(math.atan2(q.x - r.x, -(q.y - r.y))) % 360
            lon, lat = geo.world_to_ll(p.x, p.y) if hasattr(geo, 'world_to_ll') else (None, None)
            if any(math.hypot(p.x - v[0], p.y - v[1]) < 60 for v in vps): continue     # other carriageway / parallel way
            vps.append([round(p.x, 1), round(p.y, 1), round(h, 1), None if lon is None else round(float(lon), 6), None if lat is None else round(float(lat), 6)])
        slug = ''.join(c if c.isalnum() else '_' for c in __import__('unicodedata').normalize('NFKD', nm).encode('ascii', 'ignore').decode().lower()).strip('_')
    out.append({'name': nm, 'slug': slug, 'kinds': sorted(s['kinds']), 'length': round(L), 'vps': vps})
out.sort(key=lambda s: -s['length'])
json.dump(out, open('tour/streets.json', 'w'), ensure_ascii=False)
car = [s for s in out if set(s['kinds']) - PED]
print('named streets', len(out), 'with motor traffic', len(car), 'total km', round(sum(s['length'] for s in out) / 1000, 1),
      'viewpoints', sum(len(s['vps']) for s in out), 'on motor streets', sum(len(s['vps']) for s in car))
for s in out[:15]: print(s['length'], s['name'], s['kinds'], len(s['vps']))
