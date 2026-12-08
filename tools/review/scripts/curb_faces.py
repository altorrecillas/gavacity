# prototype: polygonize CT1M curbs inside the street space and classify faces as carriageway / sidewalk
import sys, pickle, time
sys.path.insert(0, sys.argv[1])
import numpy as np
from PIL import Image, ImageDraw
from shapely.geometry import LineString, box, Point
from shapely.ops import unary_union, polygonize, snap
import shapely
import ct1m, osm as osmmod
img_path, cx, cz, half, out = sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5]), sys.argv[6]
win = box(cx - half - 60, cz - half - 60, cx + half + 60, cz + half + 60)
F = ct1m.load('/media/alejandro/WDBLACK4T/GavaNite/cache/raw', ('COM_17', 'COM_18', 'COM_03', 'COM_23'))
curbs, axes = [], []
for cas, items in F.items():
    for it in items:
        W = it[1]
        if len(W) < 2: continue
        ln = LineString(W[:, [0, 2]])
        if not ln.intersects(win): continue
        (curbs if cas.startswith(('COM_17', 'COM_03')) else axes).append(ln)
print('curbs', len(curbs), 'axes', len(axes))
blocks = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/catastro_blocks.pkl', 'rb')).intersection(win)
t = time.time()
net = unary_union(curbs + [blocks.boundary, win.boundary])
faces = [f for f in polygonize(net) if not blocks.buffer(-0.3).contains(f.representative_point())]
print('faces', len(faces), '%.1fs' % (time.time() - t))
# dangles
ends = []
for c in curbs:
    for p in (c.coords[0], c.coords[-1]): ends.append(p)
ends = np.array(ends)
from scipy.spatial import cKDTree
kd = cKDTree(ends); cnt = np.array([len(kd.query_ball_point(e, 0.05)) for e in ends])
print('curb ends', len(ends), 'unmatched ends', int((cnt == 1).sum()))
ax_u = unary_union(axes)
im = Image.open(img_path).convert('RGBA'); N = im.size[0]; SC = N / (2 * half)
P = lambda x, z: ((x - cx + half) * SC, (z - cz + half) * SC)
ov = Image.new('RGBA', im.size, (0, 0, 0, 0)); d = ImageDraw.Draw(ov)
for f in faces:
    L = f.intersection(ax_u).length
    car = L > 2.0
    col = (255, 200, 0, 110) if car else (0, 220, 255, 90)
    d.polygon([P(*c) for c in f.exterior.coords], fill=col, outline=(0, 0, 0, 255))
    for h in f.interiors: d.polygon([P(*c) for c in h.coords], fill=(0, 0, 0, 0))
for e, c in zip(ends, cnt):
    if c == 1:
        x, z = P(*e); d.ellipse((x - 4, z - 4, x + 4, z + 4), outline=(255, 0, 0, 255), width=2)
Image.alpha_composite(im, ov).convert('RGB').save(out, quality=88)
print('ok')
