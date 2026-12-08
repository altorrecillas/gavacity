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
# gray: dsm hillshade for context
gy, gx = np.gradient(np.nan_to_num(dsm, nan=0))
shade = np.clip(128 + 120 * (gx - gy), 0, 255)
vis = np.stack([shade] * 3, -1).astype(np.uint8)
band = (nd > 0.45) & (nd < 2.6)
vis[band] = [255, 0, 255]
vis[(nd >= 2.6)] = [0, 160, 0]
Image.fromarray(vis).resize((800, 800), Image.NEAREST).save(out, quality=90)
