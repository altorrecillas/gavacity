import sys, pickle
sys.path.insert(0, 'pylibs')
import numpy as np
from scipy import ndimage as ndi
from PIL import Image, ImageDraw
img, x0, z0, size, out = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
im = Image.open(img).convert('RGB'); N = im.size[0]; res = size / N
a = np.asarray(im).astype(np.float32)
G = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/vectors_geo.pkl', 'rb'))
from shapely.geometry import box
A = G['asphalt'].intersection(box(x0, z0, x0 + size, z0 + size))
mk = Image.new('L', (N, N), 0); d = ImageDraw.Draw(mk)
def polys(g):
    return [g] if g.geom_type == 'Polygon' else [p for p in getattr(g, 'geoms', []) if p.geom_type == 'Polygon']
for p in polys(A.buffer(0.15)):
    d.polygon([((x - x0) / res, (z - z0) / res) for x, z in p.exterior.coords], fill=255)
    for r in p.interiors: d.polygon([((x - x0) / res, (z - z0) / res) for x, z in r.coords], fill=0)
asph = np.asarray(mk) > 0
L = a.mean(2); mx = a.max(2); mn = a.min(2); sat = (mx - mn) / np.maximum(mx, 1)
# background = typical asphalt brightness around: 60th percentile in a 3 m window, asphalt pixels only
Lf = np.where(asph, L, np.nan)
small = Lf[::3, ::3]
from scipy.ndimage import generic_filter
def p60(v):
    v = v[~np.isnan(v)]
    return np.percentile(v, 60) if v.size > 8 else np.nan
bgs = np.where(np.isnan(small), np.nanmedian(small), small)
bgs = ndi.percentile_filter(bgs, 60, size=11)
bg = np.kron(bgs, np.ones((3, 3)))[:L.shape[0], :L.shape[1]]
th = L - bg
ratio = L / np.maximum(bg, 1)
white = (((th > 45) & (L > 145)) | ((ratio > 1.55) & (th > 25))) & (sat < 0.25)
yellow = (th > 25) & (a[..., 0] > a[..., 2] + 40) & (a[..., 1] > a[..., 2] + 25)
paint = (white | yellow) & asph
# bright structures wider than ~0.8 m are vehicles / roofs, not paint: remove them and their 0.2 m rim
disk = lambda r: (np.add.outer(np.arange(-r, r + 1) ** 2, np.arange(-r, r + 1) ** 2) <= r * r)
wide = ndi.binary_opening(paint, structure=disk(4))
paint &= ~ndi.binary_dilation(wide, iterations=2)
lab, n = ndi.label(paint, structure=np.ones((3, 3)))
idx = np.arange(1, n + 1)
sz = ndi.sum(paint, lab, idx)
sl = ndi.find_objects(lab)
keep = np.zeros(n + 1, bool)
for k, s_ in enumerate(sl):
    if sz[k] < 5:
        continue
    yy, xx = np.nonzero(lab[s_] == k + 1)
    c = np.cov(np.c_[xx, yy].T) if len(xx) > 2 else np.eye(2)
    ev = np.linalg.eigvalsh(c)
    length = np.sqrt(12 * ev[-1]) * res
    keep[k + 1] = length >= 0.6 or sz[k] * res * res >= 0.25
paint = keep[lab]
vis = (a * 0.55).astype(np.uint8)
vis[paint] = (255, 40, 40)
vis[~asph] = (vis[~asph] * 0.5).astype(np.uint8)
Image.fromarray(np.concatenate([a.astype(np.uint8), vis], 1)).save(out, quality=92)
print('components', n, 'kept', keep.sum())
