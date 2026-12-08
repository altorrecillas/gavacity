"""Ortho (ICGC 10 cm) around a pose with building footprints (red), sidewalk/asphalt outlines (cyan) and the
camera (yellow). topdown.py <pose id | x,z,h> [R=35] -> tour/top_<name>.jpg"""
import sys, os, json, math, pickle
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np
from PIL import Image, ImageDraw
import marks
a = sys.argv[1]; R = float(sys.argv[2]) if len(sys.argv) > 2 else 35
if ',' in a: x, z, h = map(float, a.split(',')); name = a.replace(',', '_')
else:
    P = {p['id']: p for p in json.load(open('tour/game_poses.json'))}; p = P[a]; x, z, h = p['x'], p['z'], p['h']; name = a
T = marks.Tiles('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
S = 10  # px per m
N = int(2 * R * S)
img = np.zeros((N, N, 3), np.uint8)
x0, z0 = x - R, z - R
for j in range(int(math.floor(z0 / 100)), int(math.floor((z0 + 2 * R) / 100)) + 1):
    for i in range(int(math.floor(x0 / 100)), int(math.floor((x0 + 2 * R) / 100)) + 1):
        t = T.get(i, j)
        if t is None: continue
        ox, oz = int(round((i * 100 - x0) * S)), int(round((j * 100 - z0) * S))
        sx0, sz0 = max(0, -ox), max(0, -oz); dx0, dz0 = max(0, ox), max(0, oz)
        w = min(1000 - sx0, N - dx0); hh = min(1000 - sz0, N - dz0)
        if w > 0 and hh > 0: img[dz0:dz0 + hh, dx0:dx0 + w] = t[sz0:sz0 + hh, sx0:sx0 + w]
im = Image.fromarray(img); d = ImageDraw.Draw(im)
P2 = lambda X, Z: ((X - x0) * S, (Z - z0) * S)
recs = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/buildings_recs.pkl', 'rb'))
for r in recs:
    c = r[0].centroid
    if abs(c.x - x) > R + 40 or abs(c.y - z) > R + 40: continue
    d.line([P2(*q) for q in r[0].exterior.coords], fill=(255, 40, 40), width=2)
try:
    G = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/vectors_geo.pkl', 'rb'))
except Exception:
    G = None
if G:
    from shapely.geometry import box
    bb = box(x0, z0, x0 + 2 * R, z0 + 2 * R)
    for k, col in (('asphalt', (0, 220, 255)), ('sidewalk', (255, 0, 255))):
        g = G.get(k)
        if g is None: continue
        g = g.intersection(bb)
        for poly in getattr(g, 'geoms', [g]):
            if poly.is_empty or poly.geom_type != 'Polygon': continue
            d.line([P2(*q) for q in poly.exterior.coords], fill=col, width=1)
            for hole in poly.interiors: d.line([P2(*q) for q in hole.coords], fill=col, width=1)
cx, cz = P2(x, z); hr = math.radians(h)
d.ellipse([cx - 5, cz - 5, cx + 5, cz + 5], outline=(255, 255, 0), width=2)
for s in (-40, 0, 40):
    a2 = hr + math.radians(s); d.line([cx, cz, cx + math.sin(a2) * 120, cz - math.cos(a2) * 120], fill=(255, 255, 0), width=1 if s else 2)
os.makedirs('tour', exist_ok=True); im.save(f'tour/top_{name}.jpg', quality=88); print(f'tour/top_{name}.jpg')
