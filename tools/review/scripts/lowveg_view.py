import sys
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np
from PIL import Image
import lidar
L = lidar.Lidar('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
z = np.load('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/lowveg.npz')
M = np.unpackbits(z['m'], count=L.H * L.W).reshape(L.H, L.W).astype(bool)
cx, cz, half, out = float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
nd, dsm, j0, i0 = L.window(cx - half, cz - half, cx + half, cz + half)
gy, gx = np.gradient(np.nan_to_num(dsm, nan=0))
shade = np.clip(128 + 120 * (gx - gy), 0, 255)
vis = np.stack([shade] * 3, -1).astype(np.uint8)
nd = np.nan_to_num(nd)
vis[nd >= 2.6] = (vis[nd >= 2.6] * 0.5 + np.array([0, 160, 0]) * 0.5).astype(np.uint8)
m = M[j0:j0 + nd.shape[0], i0:i0 + nd.shape[1]]
vis[m] = [255, 0, 255]
Image.fromarray(vis).resize((800, 800), Image.NEAREST).save(out, quality=90)
