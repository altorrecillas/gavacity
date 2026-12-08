import sys, pickle, time
sys.path.insert(0, sys.argv[1])
import numpy as np
from PIL import Image, ImageDraw
from shapely.geometry import LineString, box, Point
from shapely.ops import unary_union, polygonize
import shapely
import ct1m
img_path, cx, cz, half, out = sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5]), sys.argv[6]
win = box(cx - half - 60, cz - half - 60, cx + half + 60, cz + half + 60)
F = ct1m.load('/media/alejandro/WDBLACK4T/GavaNite/cache/raw', ('COM_17', 'COM_03', 'COM_18', 'COM_23', 'COM_22', 'CON_01', 'CON_03', 'CON_15', 'CON_16', 'CON_17', 'CON_14', 'CON_07', 'CON_08', 'VEG_07'))
curbs, walls, axes, planters = [], [], [], []
for cas, items in F.items():
    for it in items:
        W = it[1]
        if len(W) < 2: continue
        ln = LineString(W[:, [0, 2]])
        if not ln.intersects(win): continue
        if cas.startswith(('COM_17', 'COM_03')): curbs.append(ln)
        elif cas.startswith(('COM_18', 'COM_23', 'COM_22')): axes.append(ln)
        elif cas.startswith('VEG_07'): planters.append(ln)
        else: walls.append(ln)
blocks = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/catastro_blocks.pkl', 'rb')).intersection(win.buffer(50))
t0 = time.time()
# --- close curb gaps: extend dangling ends along their direction, else bridge to the nearest line
frame = unary_union(walls + [blocks.boundary])
C = list(curbs)
tree = shapely.STRtree(C)
bridges = []
def dangling(i, e):
    if C[i].is_ring: return False
    near = [j for j in tree.query(e.buffer(0.4)) if j != i and C[j].distance(e) < 0.4]
    return not near and frame.distance(e) >= 0.4
allL = shapely.STRtree(C + list(shapely.get_parts(frame)))
allG = C + list(shapely.get_parts(frame))
nd = 0
for i, l in enumerate(C):
    cs = np.asarray(l.coords)
    for end, a, b in ((cs[0], cs[1], cs[0]), (cs[-1], cs[-2], cs[-1])):
        e = Point(end)
        if not dangling(i, e): continue
        nd += 1
        v = b - a; n = np.hypot(*v)
        if n < 1e-6: continue
        v = v / n
        ray = LineString([end + v * 0.05, end + v * 5.0])
        best = None
        for j in allL.query(ray):
            if j == i: continue
            x = ray.intersection(allG[j])
            if x.is_empty: continue
            dd = e.distance(x)
            if best is None or dd < best[0]:
                best = (dd, x)
        if best is not None:
            p = shapely.ops.nearest_points(best[1], e)[0]
            bridges.append(LineString([end, (p.x, p.y)]))
            continue
        # bridge to the nearest other geometry within 3 m
        best = None
        for j in allL.query(e.buffer(3.0)):
            if j == i: continue
            dd = allG[j].distance(e)
            if dd < 3.0 and (best is None or dd < best[0]): best = (dd, j)
        if best is not None:
            p = shapely.ops.nearest_points(allG[best[1]], e)[0]
            bridges.append(LineString([end, (p.x, p.y)]))
print('dangles', nd, 'bridges', len(bridges))
net = unary_union(C + bridges + walls + [blocks.boundary, win.boundary])
faces = [f for f in polygonize(net)]
inner = blocks.buffer(-0.3)
ax_u = unary_union(axes)
cls = []
for f in faces:
    rp = f.representative_point()
    if inner.contains(rp): cls.append(None); continue
    L = f.intersection(ax_u).length
    cls.append('car' if L > 1.0 else 'side')
print('faces', len(faces), 'car', cls.count('car'), 'side', cls.count('side'), '%.1fs' % (time.time() - t0))
im = Image.open(img_path).convert('RGBA'); N = im.size[0]; SC = N / (2 * half)
P = lambda x, z: ((x - cx + half) * SC, (z - cz + half) * SC)
ov = Image.new('RGBA', im.size, (0, 0, 0, 0)); d = ImageDraw.Draw(ov)
for f, c in zip(faces, cls):
    if c is None: continue
    col = (255, 200, 0, 120) if c == 'car' else (0, 220, 255, 100)
    d.polygon([P(*q) for q in f.exterior.coords], fill=col, outline=(0, 0, 0, 255))
    for h in f.interiors: d.polygon([P(*q) for q in h.coords], fill=(0, 0, 0, 0))
for b in bridges: d.line([P(*q) for q in b.coords], fill=(255, 0, 0, 255), width=3)
for a in axes: d.line([P(*q) for q in a.coords], fill=(255, 255, 255, 255), width=2)
for l in C: d.line([P(*q) for q in l.coords], fill=(200, 0, 0, 255), width=1)
Image.alpha_composite(im, ov).convert('RGB').save(out, quality=88)
