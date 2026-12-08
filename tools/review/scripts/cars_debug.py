# Car detections around a point vs the road they'd park on: angle vs road, distance, width, source.
# usage: PYTHONPATH=tools/pylibs python3 tools/review/scripts/cars_debug.py <x> <z> [radius]
import pickle, sys, math, os
sys.path[:0] = ['tools/mapbuild']
import vectors as V
from shapely.geometry import Point
from shapely.strtree import STRtree
cx, cz = float(sys.argv[1]), float(sys.argv[2]); R = float(sys.argv[3]) if len(sys.argv) > 3 else 30
C = 'cache/raw/_cache'
G = pickle.load(open(os.path.join(C, 'vectors_geo.pkl'), 'rb'))
vlist, _ = pickle.load(open(os.path.join(C, 'cars_vlist.pkl'), 'rb'))
roads = [(ln, cls, w, fl) for ln, cls, w, fl in G['roads'] if (cls in V.MOTOR or cls == 8) and not (fl & 6)]
rtree = STRtree([r[0] for r in roads])
for x, z, ang, Lc, h, src, rgb in vlist:
    if math.hypot(x - cx, z - cz) > R: continue
    p = Point(x, z); j = rtree.nearest(p); ln, cls, w, fl = roads[j]
    s_ = ln.project(p); a_ = ln.interpolate(max(0, s_ - 1.5)); b_ = ln.interpolate(min(ln.length, s_ + 1.5))
    rd = math.atan2(b_.y - a_.y, b_.x - a_.x)
    rel = ((ang - rd + math.pi / 2) % math.pi) - math.pi / 2
    print('%8.1f %8.1f rel %6.1f dist %5.1f w %4.1f road %5d s %6.1f L %.1f %s' % (x, z, math.degrees(rel), ln.distance(p), w, j, s_, Lc, 'ortho' if src else 'lidar'))
