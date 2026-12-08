import os, sys, pickle
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
import numpy as np
from scipy import ndimage
from PIL import Image, ImageDraw
import lidar, osm as osmmod
L = lidar.Lidar('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
cx, cz, rad = float(sys.argv[1]), float(sys.argv[2]), 40
nd, dsm, j0, i0 = L.window(cx - rad, cz - rad, cx + rad, cz + rad)
nd = np.nan_to_num(nd)
G = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/vectors_geo.pkl', 'rb'))
img = Image.new('L', (nd.shape[1], nd.shape[0]), 0); d = ImageDraw.Draw(img)
X0, Z0 = L.X0 + i0 * L.res, L.Z0 + j0 * L.res
for p in osmmod.polys_of(G['asphalt']):
    d.polygon([((x - X0) / L.res, (z - Z0) / L.res) for x, z in p.exterior.coords], fill=255)
am = np.asarray(img) > 0
band = (nd > 1.05) & (nd < 2.9)
print('band px', band.sum(), 'on asphalt', (band & am).sum())
vals = nd[band & ~ndimage.binary_dilation(nd > 3, iterations=2)]
print('nd in band pct', np.percentile(vals, [10, 50, 90]).round(2) if len(vals) else None)
S = 4
def up(a): return np.repeat(np.repeat(a, S, 0), S, 1)
v = np.clip(nd / 4.0, 0, 1)
rgb = np.stack([v, v, v], -1)
rgb[band] = [1, 0.3, 0.2]
rgb[am & ~band] *= [0.6, 0.6, 1.0]
Image.fromarray((up(rgb) * 255).astype(np.uint8)).save(sys.argv[3])
