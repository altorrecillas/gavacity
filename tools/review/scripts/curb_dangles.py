import sys, pickle
sys.path.insert(0, sys.argv[1])
import numpy as np
from PIL import Image, ImageDraw
from shapely.geometry import LineString, box, Point
from shapely.ops import unary_union
import shapely
import ct1m
img_path, cx, cz, half, out = sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5]), sys.argv[6]
win = box(cx - half - 60, cz - half - 60, cx + half + 60, cz + half + 60)
F = ct1m.load('/media/alejandro/WDBLACK4T/GavaNite/cache/raw', ('COM_17', 'COM_03', 'CON_01', 'CON_03', 'CON_15', 'CON_16', 'CON_17', 'CON_14', 'CON_20', 'CON_23', 'VEG_07', 'CON_24', 'COM_13', 'CON_07', 'CON_08'))
curbs, walls = [], []
for cas, items in F.items():
    for it in items:
        W = it[1]
        if len(W) < 2: continue
        ln = LineString(W[:, [0, 2]])
        if not ln.intersects(win): continue
        (curbs if cas.startswith(('COM_17', 'COM_03')) else walls).append((cas, ln))
blocks = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/catastro_blocks.pkl', 'rb')).intersection(win.buffer(50))
C = [l for _, l in curbs]
tree = shapely.STRtree(C)
other = unary_union([l for _, l in walls] + [blocks.boundary])
dang = []
for i, l in enumerate(C):
    for e in (Point(l.coords[0]), Point(l.coords[-1])):
        near = [j for j in tree.query(e.buffer(0.5)) if j != i and C[j].distance(e) < 0.5]
        # also self-closing rings
        if near or other.distance(e) < 0.5 or (l.is_ring):
            continue
        dang.append(e)
print('curbs', len(C), 'true dangles', len(dang))
im = Image.open(img_path).convert('RGBA'); N = im.size[0]; SC = N / (2 * half)
P = lambda x, z: ((x - cx + half) * SC, (z - cz + half) * SC)
ov = Image.new('RGBA', im.size, (0, 0, 0, 0)); d = ImageDraw.Draw(ov)
for _, l in walls: d.line([P(*c) for c in l.coords], fill=(255, 0, 255, 200), width=1)
for l in C: d.line([P(*c) for c in l.coords], fill=(255, 40, 40, 255), width=2)
for e in dang:
    x, z = P(e.x, e.y); d.ellipse((x - 6, z - 6, x + 6, z + 6), outline=(255, 255, 0, 255), width=2)
Image.alpha_composite(im, ov).convert('RGB').save(out, quality=88)
