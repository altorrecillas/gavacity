import os, sys
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
import numpy as np, pickle
from PIL import Image, ImageDraw
import lidar, ortho as orthomod
L = lidar.Lidar('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
ort = orthomod.Ortho('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
class Sub: pass
S = Sub(); S.res = L.res; S.X0 = L.X0 + 2960 * L.res; S.Z0 = L.Z0 + 1960 * L.res
S.dsm = L.dsm[1960:3040, 2960:4040]; S.dtm = L.dtm[1960:3040, 2960:4040]; S.H, S.W = 1080, 1080
recs = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/buildings_recs.pkl', 'rb'))
img = Image.new('L', (L.W, L.H), 0); d = ImageDraw.Draw(img)
for poly, roof, style, height, ni in recs:
    d.polygon([((x - L.X0) / L.res, (z - L.Z0) / L.res) for x, z in poly.buffer(0.5).exterior.coords], fill=255)
bm = np.asarray(img)[1960:3040, 2960:4040] > 0
t = lidar.detect_trees(S, lambda a, b, h, w: bm[a:a + h, b:b + w], ort, log=lambda *a: None, tile=1080, overlap=0)
d_ = np.hypot(t[:, 0] + 929, t[:, 1] + 1674); o = np.argsort(d_)[:4]
print(np.round(t[o], 2))
