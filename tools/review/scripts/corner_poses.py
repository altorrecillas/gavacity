"""Street View poses that look at street corners: design reference for the street-name plates (where they hang,
how high, what they look like in Gavà, Viladecans and Castelldefels) for tools/mapbuild/streetnames.py.

usage (from tools/review): PYTHONPATH=../pylibs:../mapbuild python3 scripts/corner_poses.py [n=30] [out=tour/corner_poses.json]
then: node shot/sv_tour.mjs tour/corner_poses.json tour/sv_corner     (stops on Google's CAPTCHA page)

The viewpoint is the junction node (Street View panoramas sit on the carriageway), looking into the corner between
two differently named streets (the bisector of their directions) at a building within 18 m, pitched up 8 degrees,
fov 55. Pose ids: corner_<town>_<k>.
"""
import json, math, os, pickle, sys, random, collections
from shapely.geometry import Point
from shapely.strtree import STRtree
from shapely.prepared import prep
from pyproj import Transformer

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
n = int(sys.argv[1]) if len(sys.argv) > 1 else 30
outp = sys.argv[2] if len(sys.argv) > 2 else 'tour/corner_poses.json'
O = pickle.load(open(os.path.join(ROOT, 'cache/raw/_cache/osm.pkl'), 'rb'))
pieces, _ = pickle.load(open(os.path.join(ROOT, 'cache/raw/_cache/catastro.pkl'), 'rb'))
bp = [p['poly'] for p in pieces]; bt = STRtree(bp)
to_ll = Transformer.from_crs('EPSG:25831', 'EPSG:4326', always_xy=True)
E0, N0 = 417700.0, 4571600.0
STREETS = {'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'pedestrian'}
towns = [(t.get('name'), prep(g)) for _, t, g in O.areas(lambda t: t.get('boundary') == 'administrative' and t.get('admin_level') == '8')]

def bat(x, z):
    q = Point(x, z); return any(bp[j].contains(q) for j in bt.query(q))

inc = collections.defaultdict(list)          # node -> [(name, neighbour node)]
for w in O.ways.values():
    t = w.get('tags', {})
    if t.get('highway') in STREETS and t.get('name'):
        ns = w['nodes']
        for i, nd in enumerate(ns):
            for j in (i - 1, i + 1):
                if 0 <= j < len(ns):
                    inc[nd].append((t['name'], ns[j]))
cands = collections.defaultdict(list)
for nd, lst in inc.items():
    if len({nm for nm, _ in lst}) < 2 or nd not in O.node_xy:
        continue
    x, z = O.node_xy[nd]
    if abs(x) > 2500 or abs(z) > 3000:
        continue
    tw = next((nm for nm, g in towns if g.contains(Point(x, z))), None)
    if tw not in ('Gavà', 'Viladecans', 'Castelldefels'):
        continue
    dirs = []
    for nm, nb in lst:
        if nb in O.node_xy:
            a, b = O.node_xy[nb][0] - x, O.node_xy[nb][1] - z; L = math.hypot(a, b) or 1
            dirs.append((nm, a / L, b / L))
    for i in range(len(dirs)):
        for j in range(i + 1, len(dirs)):
            if dirs[i][0] == dirs[j][0]:
                continue
            cx, cz = dirs[i][1] + dirs[j][1], dirs[i][2] + dirs[j][2]; L = math.hypot(cx, cz)
            if L < 0.5:
                continue
            cx, cz = cx / L, cz / L
            hit = next((u for u in range(4, 19) if bat(x + cx * u, z + cz * u)), None)
            if hit:
                cands[tw].append((x, z, cx, cz, hit, dirs[i][0], dirs[j][0]))
rnd = random.Random(11)
quota = {'Gavà': n // 2, 'Viladecans': n // 4, 'Castelldefels': n - n // 2 - n // 4}
poses = []
for tw, q in quota.items():
    for k, (x, z, cx, cz, hit, a, b) in enumerate(rnd.sample(cands[tw], min(q, len(cands[tw])))):
        h = math.degrees(math.atan2(cx, -cz)) % 360
        lon, lat = to_ll.transform(E0 + x, N0 - z)
        poses.append({'id': f"corner_{tw[:4].lower().replace('à', 'a')}_{k:02d}", 'street': f'{a} / {b}', 'x': round(x, 1), 'z': round(z, 1),
                      'lat': round(lat, 7), 'lon': round(lon, 7), 'h': round(h, 1), 'pitch': 8, 'fov': 55, 'building_at': hit})
json.dump(poses, open(outp, 'w'), indent=1, ensure_ascii=False)
print(len(poses), 'poses ->', outp, {tw: len(v) for tw, v in cands.items()})
