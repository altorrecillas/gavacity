"""Roadside ground stats (colour, fine texture) of game renders vs Street View on the same poses.
usage: sidetex.py <game_dir> [sv_dir] [substring filters...]   (regions: lower left/right fifths, y 0.66-0.9)"""
import sys, os
import numpy as np
from PIL import Image
from scipy import ndimage as nd
G = sys.argv[1].rstrip('/') + '/'; S = (sys.argv[2] if len(sys.argv) > 2 else 'tour/sv').rstrip('/') + '/'
flt = sys.argv[3:]
def stats(path):
    a = np.asarray(Image.open(path).convert('RGB').resize((640, 400))).astype(float)
    L = a.mean(2); hp = L - nd.gaussian_filter(L, 4)
    cols, tex = [], []
    for y0, y1, x0, x1 in ((0.66, 0.9, 0.0, 0.2), (0.66, 0.9, 0.8, 1.0)):
        sl = (slice(int(y0 * 400), int(y1 * 400)), slice(int(x0 * 640), int(x1 * 640)))
        cols.append(np.median(a[sl].reshape(-1, 3), 0)); tex.append(np.std(hp[sl]))
    return np.mean(cols, 0), np.mean(tex)
rows = []
for f in sorted(os.listdir(G)):
    if f.endswith('.jpg') and os.path.exists(S + f) and (not flt or any(k in f for k in flt)):
        (gc, gt), (sc, st) = stats(G + f), stats(S + f)
        rows.append((f, gc, gt, sc, st))
        print(f'{f[:40]:40s} game {gc.round()} tex {gt:5.1f} | sv {sc.round()} tex {st:5.1f}')
g = np.array([r[1] for r in rows]); s = np.array([r[3] for r in rows])
print(len(rows), 'median colour game', np.median(g, 0).round(), 'sv', np.median(s, 0).round(),
      '| texture game', np.median([r[2] for r in rows]).round(1), 'sv', np.median([r[4] for r in rows]).round(1))
