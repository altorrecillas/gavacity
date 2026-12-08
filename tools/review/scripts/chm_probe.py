import os, sys
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
import numpy as np
from scipy import ndimage
from PIL import Image
import lidar, ortho as orthomod
L = lidar.Lidar('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
ort = orthomod.Ortho('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
cx, cz, rad = float(sys.argv[1]), float(sys.argv[2]), 35
nd, dsm, j0, i0 = L.window(cx - rad, cz - rad, cx + rad, cz + rad)
chm = ndimage.grey_closing(np.nan_to_num(nd), size=(5, 5))
m1 = ndimage.uniform_filter(chm, 3); m2 = ndimage.uniform_filter(chm * chm, 3)
rough = np.sqrt(np.maximum(m2 - m1 * m1, 0))
zz = L.Z0 + (np.arange(j0, j0 + chm.shape[0]) + 0.5) * L.res; xx = L.X0 + (np.arange(i0, i0 + chm.shape[1]) + 0.5) * L.res
oj = np.clip((zz - ort.fz0).astype(int), 0, 5999); oi = np.clip((xx - ort.fx0).astype(int), 0, 4999)
rgb = ort.fine[oj[:, None], oi[None, :]].astype(np.float32)
exg = ndimage.uniform_filter(2 * rgb[..., 1] - rgb[..., 0] - rgb[..., 2], 5)
veg = (chm > 2.2) & ((rough > 0.35) | (exg > 6))
print('chm pct', np.percentile(chm, [10, 50, 90, 99]).round(2), 'rough>0.35 frac in chm>2.2', (rough[chm > 2.2] > 0.35).mean().round(2), 'exg>6', (exg[chm > 2.2] > 6).mean().round(2))
def norm(a, lo, hi): return (np.clip((a - lo) / (hi - lo), 0, 1) * 255).astype(np.uint8)
tiles = [norm(chm, 0, 20), norm(rough, 0, 1.5), norm(exg, -10, 30), (veg * 255).astype(np.uint8)]
w = Image.new('L', (chm.shape[1] * 4 + 30, chm.shape[0]))
for k, t in enumerate(tiles): w.paste(Image.fromarray(t), (k * (chm.shape[1] + 10), 0))
w.resize((w.width * 2 // 2 * 1, w.height)).save(sys.argv[3])
