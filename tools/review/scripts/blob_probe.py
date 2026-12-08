import os, sys
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
import numpy as np
from scipy import ndimage
from shapely.geometry import MultiPoint
import lidar
L = lidar.Lidar('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
cx, cz, rad = float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3])
nd, dsm, j0, i0 = L.window(cx - rad, cz - rad, cx + rad, cz + rad)
nd = np.nan_to_num(nd)
m = (nd > 0.8) & (nd < 2.9)
m &= ndimage.binary_erosion(m, iterations=1) | ndimage.binary_dilation(ndimage.binary_erosion(m, iterations=1), iterations=1)
lab, n = ndimage.label(m)
for k, sl in enumerate(ndimage.find_objects(lab), 1):
    comp = lab[sl] == k
    if comp.sum() * 0.25 < 2.5: continue
    vals = nd[sl][comp]
    pj, pi_ = np.nonzero(comp)
    xs = L.X0 + (i0 + sl[1].start + pi_ + 0.5) * L.res; zs = L.Z0 + (j0 + sl[0].start + pj + 0.5) * L.res
    r = MultiPoint(np.stack([xs, zs], 1)).minimum_rotated_rectangle
    co = np.array(r.exterior.coords)[:4]; a = np.hypot(*(co[1] - co[0])) + 0.8; b = np.hypot(*(co[2] - co[1])) + 0.8
    Lc, Wc = max(a, b), min(a, b)
    if Wc > 3.2 or Lc > 25: continue
    print(f'{xs.mean():8.1f} {zs.mean():8.1f}  L {Lc:4.1f} W {Wc:3.1f}  p10 {np.percentile(vals,10):.2f} p50 {np.percentile(vals,50):.2f} p90 {np.percentile(vals,90):.2f} std {vals.std():.2f} n {comp.sum()}')
