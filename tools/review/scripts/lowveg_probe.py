import sys
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np
from scipy import ndimage
from PIL import Image
import lidar, ortho as O
RAW = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw'
L = lidar.Lidar(RAW); ort = O.Ortho(RAW)
cx, cz, half, out = float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
nd, dsm, j0, i0 = L.window(cx - half, cz - half, cx + half, cz + half)
nd = np.nan_to_num(nd, nan=0)
res = L.res
zz = L.Z0 + (np.arange(j0, j0 + nd.shape[0]) + 0.5) * res; xx = L.X0 + (np.arange(i0, i0 + nd.shape[1]) + 0.5) * res
oj = np.clip(((zz - ort.fz0) / ort.fres).astype(int), 0, ort.fine.shape[0] - 1); oi = np.clip(((xx - ort.fx0) / ort.fres).astype(int), 0, ort.fine.shape[1] - 1)
rgb = ort.fine[oj[:, None], oi[None, :]].astype(np.float32)
exg = 2 * rgb[..., 1] - rgb[..., 0] - rgb[..., 2]
exg_s = ndimage.uniform_filter(exg, 3)
m1 = ndimage.uniform_filter(nd, 3); m2 = ndimage.uniform_filter(nd * nd, 3); rough = np.sqrt(np.maximum(m2 - m1 * m1, 0))
low = (nd > 0.35) & (nd < 2.6) & (exg_s > float(sys.argv[5]) if len(sys.argv) > 5 else 8)
low = ndimage.binary_opening(low, iterations=1)
print('fres', ort.fres, 'low frac', low.mean().round(3), 'exg pct', np.percentile(exg, [10, 50, 90]).round(1))
vis = np.clip(rgb, 0, 255).astype(np.uint8).copy()
vis[low] = (vis[low] * 0.4 + np.array([255, 0, 255]) * 0.6).astype(np.uint8)
Image.fromarray(vis).resize((800, 800), Image.NEAREST).save(out, quality=90)
