import sys, pickle, math, glob
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np, marks, pack
from PIL import Image, ImageDraw
T = marks.Tiles('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
P = pack.load('/media/alejandro/WDBLACK4T/GavaNite/assets/map/props.bin.gz')['arrays']['props'].reshape(-1, 6)
C = P[P[:, 3] == 3]
NAMES = ['rest', 'organic', 'yellow', 'blue', 'green', '?']

def sample(x, z, r=0.45):
    i, j = int(math.floor(x / 100)), int(math.floor(z / 100))
    t = T.get(i, j)
    if t is None:
        return None
    cy, cx = (z - j * 100) / 0.1, (x - i * 100) / 0.1
    R = int(r / 0.1)
    y0, y1, x0, x1 = int(cy) - R, int(cy) + R + 1, int(cx) - R, int(cx) + R + 1
    if y0 < 0 or x0 < 0 or y1 > 1000 or x1 > 1000:
        return None
    p = t[y0:y1, x0:x1].reshape(-1, 3).astype(np.float32)
    return p

def classify(p):
    R, G, B = p[:, 0], p[:, 1], p[:, 2]
    mx, mn = p.max(1), p.min(1)
    sat = (mx - mn) / np.maximum(mx, 1)
    yel = (R > 140) & (G > 120) & (B < 0.78 * G) & (np.abs(R - G) < 60)
    grn = (G > R + 12) & (G > B + 4) & (sat > 0.18)
    blu = (B > R + 20) & (B >= G) & (sat > 0.2)
    brn = (R > G + 22) & (R > B + 35) & (R < 210) & (sat > 0.25)
    cnt = np.array([yel.sum(), brn.sum(), blu.sum(), grn.sum()])
    n = len(p)
    k = int(np.argmax(cnt))
    if cnt[k] >= 0.25 * n:
        return [2, 1, 3, 4][k], cnt / n
    return 0, cnt / n

if __name__ == '__main__':
    cx, cz, rad = map(float, sys.argv[1].split(','))
    sel = C[np.hypot(C[:, 0] - cx, C[:, 1] - cz) < rad]
    for x, z, hd, ty, prm, dy in sel:
        p = sample(x, z)
        if p is None:
            continue
        k, fr = classify(p)
        print('%.1f %.1f now %-8s ortho %-8s' % (x, z, NAMES[int(prm)], NAMES[k]), fr.round(2), p.mean(0).round())
