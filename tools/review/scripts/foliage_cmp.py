"""Foliage colour, game vs Street View, each image classified on its own (calib.py's 'trees' samples Street View
under the GAME's tree mask, which also catches sky and facades where the trees do not line up).

Vegetation pixel: excess green 2G - R - B > 12, not near-white, not dark noise, above the lower fifth (ground
verges excluded). Prints per-channel medians, luminance and saturation of those pixels, pooled over the poses.

usage (from tools/review): PYTHONPATH=../pylibs python3 scripts/foliage_cmp.py <game dir> [sv dir=tour/sv]
"""
import os, sys, numpy as np
from PIL import Image

G = sys.argv[1].rstrip('/') + '/'
S = (sys.argv[2] if len(sys.argv) > 2 else 'tour/sv').rstrip('/') + '/'


def veg(path, size=(400, 250)):
    im = np.asarray(Image.open(path).convert('RGB').resize(size, Image.BILINEAR)).astype(np.float32)
    h = im.shape[0]
    im = im[int(h * 0.12):int(h * 0.8)]          # drop the Street View UI band on top and the ground below
    r, g, b = im[..., 0], im[..., 1], im[..., 2]
    m = (2 * g - r - b > 12) & (im.max(-1) < 235) & (im.max(-1) > 25)
    return im[m]


acc = {'game': [], 'sv': []}
n = 0
for f in sorted(os.listdir(G)):
    if not f.endswith('.jpg') or not os.path.exists(S + f):
        continue
    a, b = veg(G + f), veg(S + f)
    if len(a) < 300 or len(b) < 300:
        continue
    acc['game'].append(a[::4]); acc['sv'].append(b[::4]); n += 1
print('poses with vegetation in both', n)
for k in ('sv', 'game'):
    px = np.concatenate(acc[k])
    lum = px @ np.array([0.2126, 0.7152, 0.0722])
    mx, mn = px.max(-1), px.min(-1)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1), 0)
    print('%-4s median rgb %s  lum p25/p50/p75 %s  sat p50 %.2f  veg share/pose %.3f' % (
        k, np.median(px, 0).round(0), np.percentile(lum, [25, 50, 75]).round(0), np.median(sat),
        np.mean([len(x) * 4 for x in acc[k]]) / (400 * 250 * 0.68)))
