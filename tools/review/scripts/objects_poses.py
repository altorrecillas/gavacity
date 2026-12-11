"""Camera poses looking at given street spots for shot/tour.mjs: a street-level view along the road (1.7 m eye
height, 13 m before the spot) and a steep aerial one (24 m up). usage (from tools/review):
  PYTHONPATH=../pylibs python3 scripts/objects_poses.py out.json name:x,z [name:x,z ...]"""
import sys, json, math, pickle
ROOT = '/media/alejandro/WDBLACK4T/GavaNite'
sys.path[:0] = [ROOT + '/tools/mapbuild']
from shapely.geometry import Point
from shapely.strtree import STRtree
import vectors as V
G = pickle.load(open(ROOT + '/cache/raw/_cache/vectors_geo.pkl', 'rb'))
roads = [(ln, cls, w) for ln, cls, w, fl in G['roads'] if (cls in V.MOTOR or cls == 8) and not (fl & 6)]
rt = STRtree([r[0] for r in roads])
out = []
for a in sys.argv[2:]:
    name, xz = a.split(':'); x, z = map(float, xz.split(','))
    ln, cls, w = roads[rt.nearest(Point(x, z))]
    s = ln.project(Point(x, z)); c = ln.interpolate(s)
    p0 = ln.interpolate(max(0, s - 1.5)); p1 = ln.interpolate(min(ln.length, s + 1.5))
    tx, tz = p1.x - p0.x, p1.y - p0.y; n = math.hypot(tx, tz) or 1; tx, tz = tx / n, tz / n
    cx, cz = c.x - tx * 13, c.y - tz * 13                       # on the centreline, 13 m before the spot
    dx, dz = x - cx, z - cz
    h = math.degrees(math.atan2(dx, -dz)) % 360                 # tour.mjs: view direction (sin h, -cos h)
    out.append(dict(id=name + '_st', x=round(cx, 2), z=round(cz, 2), h=round(h, 1), t=92, fov=80, camh=1.7))
    ax, az = x - tx * 16, z - tz * 16
    h2 = math.degrees(math.atan2(tx, -tz)) % 360
    out.append(dict(id=name + '_air', x=round(ax, 2), z=round(az, 2), h=round(h2, 1), t=38, fov=70, camh=24))
json.dump(out, open(sys.argv[1], 'w'), indent=1)
print(len(out), 'poses ->', sys.argv[1])
