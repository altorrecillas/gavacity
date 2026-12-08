import os, sys, pickle, collections
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
import numpy as np
import lidar
L = lidar.Lidar('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
G = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/vectors_geo.pkl', 'rb'))
rng = np.random.default_rng(1)
from PIL import Image, ImageDraw
import osm as osmmod
blocks = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/catastro_blocks.pkl', 'rb'))
img = Image.new('1', (L.W, L.H), 0); dr = ImageDraw.Draw(img)
for p in osmmod.polys_of(blocks):
    dr.polygon([((x - L.X0) / L.res, (z - L.Z0) / L.res) for x, z in p.exterior.coords], fill=1)
bmask = np.asarray(img, bool)
def BLK(X, Z):
    j = np.clip(((Z - L.Z0) / L.res).astype(int), 0, L.H - 1); i = np.clip(((X - L.X0) / L.res).astype(int), 0, L.W - 1)
    return bmask[j, i]
roads = [r for r in G['roads'] if r[1] in (3, 4, 5, 6) and r[3] & 1 and not r[3] & 38 and r[0].length > 30]
idx = rng.choice(len(roads), 60, replace=False)
fr = []
for k in idx:
    ln, cls, w, fl = roads[k]
    c = ln.interpolate(0.5, normalized=True)
    if not L.covers(c.x, c.y): continue
    s, a, b = lidar.measure_carriageway(L, ln, 10.0, 4.0, BLK)
    fa, fb = np.isfinite(a).mean(), np.isfinite(b).mean()
    fr.append((fa, fb))
    print(f'{c.x:8.1f} {c.y:8.1f} cls {cls} w {w:4.1f} len {ln.length:5.0f}  left {fa:.2f} right {fb:.2f}  medL {np.nanmedian(a) if fa else 0:4.1f} medR {np.nanmedian(b) if fb else 0:4.1f}')
fr = np.array(fr)
print('mean valid', fr.mean(0), 'sides <0.35:', (fr < 0.35).mean())
