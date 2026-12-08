"""Street View poses that look at the OSM bus stops (design reference for the AMB poles and shelters, and a check
of the shelter guess in tools/mapbuild/busstops.py).

usage (from tools/review): PYTHONPATH=../pylibs:../mapbuild python3 scripts/busstop_poses.py [n=60] [out=tour/bus_poses.json]
then: node shot/sv_tour.mjs tour/bus_poses.json tour/sv_bus     (WAIT=ms, stops on Google's CAPTCHA page)

The viewpoint is on the road line 11 m along the road from the stop (Street View panoramas are taken from the
carriageway), looking at the stop, fov 60. The sample mixes shelter=yes / no / unknown in OSM, spread over the town.
Pose ids: bus_<ref>_<yes|no|unk>.
"""
import json, math, os, pickle, sys, random
from shapely.geometry import Point, LineString
from shapely.strtree import STRtree
from pyproj import Transformer
from signals import MOTOR_HW

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
n = int(sys.argv[1]) if len(sys.argv) > 1 else 60
outp = sys.argv[2] if len(sys.argv) > 2 else 'tour/bus_poses.json'
O = pickle.load(open(os.path.join(ROOT, 'cache/raw/_cache/osm.pkl'), 'rb'))
to_ll = Transformer.from_crs('EPSG:25831', 'EPSG:4326', always_xy=True)
E0, N0 = 417700.0, 4571600.0                      # world origin (README): +x east, +z south

lines = []
for w in O.ways.values():
    if w.get('tags', {}).get('highway') in MOTOR_HW:
        pts = [O.node_xy[k] for k in w['nodes'] if k in O.node_xy]
        if len(pts) >= 2:
            lines.append(LineString(pts))
tree = STRtree(lines)

stops = {}
for nid, (x, z, t) in O.nodes.items():
    if t.get('highway') == 'bus_stop' or (t.get('public_transport') == 'platform' and t.get('bus') == 'yes'):
        stops.setdefault(t.get('ref') or f'n{nid}', (x, z, t))
groups = {'yes': [], 'no': [], 'unk': []}
for ref, (x, z, t) in stops.items():
    if abs(x) > 2500 or abs(z) > 3000:              # play area
        continue
    groups[{'yes': 'yes', 'no': 'no'}.get(t.get('shelter'), 'unk')].append((ref, x, z, t))
rnd = random.Random(7)
quota = {'unk': n // 2, 'yes': n // 4, 'no': n - n // 2 - n // 4}
poses = []
for g, q in quota.items():
    for ref, x, z, t in rnd.sample(groups[g], min(q, len(groups[g]))):
        p = Point(x, z)
        cand = tree.query(p, predicate='dwithin', distance=25.0)
        if not len(cand):
            continue
        L = lines[min(cand, key=lambda i: lines[i].distance(p))]
        s = L.project(p)
        v = L.interpolate(min(L.length, s + 11.0)) if s + 11.0 <= L.length else L.interpolate(max(0.0, s - 11.0))
        h = math.degrees(math.atan2(x - v.x, -(z - v.y))) % 360
        lon, lat = to_ll.transform(E0 + v.x, N0 - v.y)
        poses.append({'id': f'bus_{ref}_{g}', 'street': t.get('name', ''), 'x': round(v.x, 1), 'z': round(v.y, 1),
                      'lat': round(lat, 7), 'lon': round(lon, 7), 'h': round(h, 1), 'pitch': 3, 'fov': 60,
                      'stop': [round(x, 1), round(z, 1)], 'shelter': t.get('shelter'), 'routes': t.get('route_ref', '')})
json.dump(poses, open(outp, 'w'), indent=1, ensure_ascii=False)
print(len(poses), 'poses ->', outp, {g: sum(p['id'].endswith(g) for p in poses) for g in quota})
