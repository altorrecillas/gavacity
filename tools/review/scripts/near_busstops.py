"""Street View captures (tour/poses.json) that look at an OSM bus stop: for checking the stops' look and placement.
usage: PYTHONPATH=tools/pylibs:tools/mapbuild python3 tools/review/scripts/near_busstops.py [maxdist=30]"""
import json, math, pickle, sys, os
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
O = pickle.load(open(os.path.join(ROOT, 'cache/raw/_cache/osm.pkl'), 'rb'))
poses = json.load(open(os.path.join(ROOT, 'tools/review/tour/poses.json')))
maxd = float(sys.argv[1]) if len(sys.argv) > 1 else 30
stops = [(x, z, t) for x, z, t in O.nodes.values() if t.get('highway') == 'bus_stop']
for p in poses:
    if not os.path.exists(os.path.join(ROOT, 'tools/review/tour/sv', p['id'] + '.jpg')):
        continue
    fx, fz = math.sin(math.radians(p['h'])), -math.cos(math.radians(p['h']))
    for x, z, t in stops:
        dx, dz = x - p['x'], z - p['z']
        d = math.hypot(dx, dz)
        if 4 < d < maxd and (dx * fx + dz * fz) / d > math.cos(math.radians(p.get('fov', 80) / 2 - 5)):
            print(f"{p['id']:50s} {d:5.1f} m  shelter={t.get('shelter', '?'):3s} {t.get('name')} [{t.get('route_ref', '')}]")
