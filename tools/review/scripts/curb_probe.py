import os, sys, pickle, math
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
import numpy as np
from shapely.geometry import Point
from scipy import ndimage
import lidar
L = lidar.Lidar('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
G = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/vectors_geo.pkl', 'rb'))
x, z = float(sys.argv[1]), float(sys.argv[2])
p = Point(x, z)
best = min(G['roads'], key=lambda r: r[0].distance(p) if r[1] <= 7 else 1e9)
ln, cls, w, fl = best
print('road cls', cls, 'w', w, 'dist', round(ln.distance(p), 1))
s0 = ln.project(p)
for ds in (-20, -10, 0, 10, 20):
    s_ = s0 + ds
    a = ln.interpolate(s_ - 1); b = ln.interpolate(s_ + 1); c = ln.interpolate(s_)
    dx, dz = b.x - a.x, b.y - a.y; l = math.hypot(dx, dz); dx, dz = dx / l, dz / l
    nx, nz = -dz, dx
    offs = np.arange(-14, 14.01, 0.25)
    xs, zs = c.x + nx * offs, c.y + nz * offs
    j = ((zs - L.Z0) / L.res).astype(int); i = ((xs - L.X0) / L.res).astype(int)
    dtm = np.asarray(L.dtm[j, i], np.float32)
    dsm = np.asarray(L.dsm[j, i], np.float32)
    base = np.median(dtm[np.abs(offs) < 1.5])
    line = ' '.join(f'{(h - base) * 100:+4.0f}' for h in dtm[::2])
    print(f'ds {ds:+3d}', line)
    print('   nd  ', ' '.join(f'{(s - t) * 10:4.0f}' for s, t in zip(dsm[::2], dtm[::2])))
print('offsets', ' '.join(f'{o:4.1f}' for o in np.arange(-14, 14.01, 0.5)))
