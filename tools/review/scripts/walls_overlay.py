import sys
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import pack, numpy as np
from PIL import Image, ImageDraw
img, cx, cz, half, outp = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
im = Image.open(img).convert('RGB'); W, H = im.size
d = ImageDraw.Draw(im)
P_ = lambda x, z: ((x - (cx - half)) / (2 * half) * W, (z - (cz - half)) / (2 * half) * H)
D = pack.load('/media/alejandro/WDBLACK4T/GavaNite/assets/map/walls.bin.gz')
P = D['arrays']['pts'].reshape(-1, 4); R = D['arrays']['walls'].reshape(-1, 4)
COL = [(255, 60, 60), (255, 160, 0), (255, 0, 255), (0, 255, 0), (0, 200, 255), (255, 255, 0), (0, 120, 0), (255, 255, 255)]
for s, n, k, f in R:
    q = P[s:s + n]
    if np.min(np.abs(q[:, 0] - cx)) > half + 5 or np.min(np.abs(q[:, 1] - cz)) > half + 5:
        continue
    d.line([P_(x, z) for x, z in q[:, :2]], fill=COL[k], width=3)
    m = q[len(q) // 2]
    d.text(P_(m[0], m[1]), '%s%.1f' % ('WSRFBGHJ'[k], m[2]), fill=COL[k])
im.save(outp, quality=90)
