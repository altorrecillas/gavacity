import os, sys
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
import numpy as np
from scipy import ndimage
import lidar, ortho as orthomod
L = lidar.Lidar('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
ort = orthomod.Ortho('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
cx, cz = -929, -1674
j, i = L.ij(cx, cz)
j0, i0 = int(j) - 540, int(i) - 540
class Sub:  # restrict detect_trees to a 400x400 window
    pass
S = Sub(); S.res = L.res; S.X0 = L.X0 + i0 * L.res; S.Z0 = L.Z0 + j0 * L.res
S.dsm = np.asarray(L.dsm[j0:j0 + 1080, i0:i0 + 1080]); S.dtm = np.asarray(L.dtm[j0:j0 + 1080, i0:i0 + 1080]); S.H = S.W = 1080
t = lidar.detect_trees(S, lambda a, b, h, w: np.zeros((h, w), bool), ort, log=lambda *a: None, tile=1000, overlap=40)
print('n', len(t)); print('r pct', np.percentile(t[:, 2], [10, 50, 90]).round(2), 'h pct', np.percentile(t[:, 3], [10, 50, 90]).round(1))
d = np.hypot(t[:, 0] - cx, t[:, 1] - cz); o = np.argsort(d)[:12]
print(np.round(t[o], 2))
