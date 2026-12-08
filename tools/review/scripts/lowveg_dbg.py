import sys, pickle, glob
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np
from scipy import ndimage
from PIL import Image, ImageDraw
import lidar, ortho as O, ct1m
RAW = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw'
L = lidar.Lidar(RAW); ort = O.Ortho(RAW)
cx, cz, half = -1650, -1136, 30
nd, dsm, j0, i0 = L.window(cx - half, cz - half, cx + half, cz + half)
nd = np.nan_to_num(nd)
H, W = nd.shape
CT = pickle.load(open(sorted(glob.glob(RAW + '/_cache/ct1m_*.pkl'))[-1], 'rb'))
img = Image.new('L', (W, H), 0); d = ImageDraw.Draw(img)
P = lambda c: [((x - L.X0) / L.res - i0, (z - L.Z0) / L.res - j0) for x, z in c]
for ln in ct1m.lines2d(CT, ('CON_14', 'CON_15', 'CON_16', 'CON_17', 'CON_20', 'COM_16', 'CON_32', 'CON_09')):
    if ln.distance(__import__('shapely').geometry.Point(cx, cz)) < half * 1.5:
        d.line(P(ln.coords), fill=255, width=3)
block = np.asarray(img) > 0
band0 = (nd > 0.4) & (nd < 2.6)
b1 = band0 & ~block
b2 = b1 & ~ndimage.binary_dilation(nd >= 2.6, iterations=1)
b3 = ndimage.binary_opening(b2, iterations=1)
print('band', band0.sum(), 'after block', b1.sum(), 'after fringe', b2.sum(), 'after opening', b3.sum())
vis = np.zeros((H, W, 3), np.uint8)
vis[band0] = [80, 80, 80]; vis[b1] = [0, 0, 255]; vis[b2] = [0, 255, 0]; vis[b3] = [255, 0, 255]; vis[block] = [255, 0, 0]
Image.fromarray(vis).resize((800, 800), Image.NEAREST).save('lv_dbg.jpg', quality=90)
