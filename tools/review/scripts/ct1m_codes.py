import sys, pickle, glob
sys.path.insert(0, 'pylibs')
import numpy as np
from PIL import Image, ImageDraw
CT = pickle.load(open(sorted(glob.glob('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/ct1m_*.pkl'))[-1], 'rb'))
img, cx, cz, half, out = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
im = Image.open(img).convert('RGB'); N = im.size[0]; S = N / (2 * half); d = ImageDraw.Draw(im)
P = lambda x, z: ((x - cx + half) * S, (z - cz + half) * S)
seen = {}
cols = [(255, 0, 0), (0, 255, 0), (0, 128, 255), (255, 255, 0), (255, 0, 255), (0, 255, 255), (255, 128, 0), (255, 255, 255), (128, 0, 255), (0, 0, 0), (128, 255, 128), (255, 128, 192)]
for k, v in CT.items():
    if k.startswith(('MED', 'ORO', 'CON_13')): continue
    for it in v:
        W = it[1]
        if not ((abs(W[:, 0] - cx) < half) & (abs(W[:, 2] - cz) < half)).any(): continue
        c = seen.setdefault(k, cols[len(seen) % len(cols)])
        if it[0] == 'pt':
            x, z = P(W[0, 0], W[0, 2]); d.ellipse((x - 5, z - 5, x + 5, z + 5), outline=c, width=2)
        else:
            d.line([P(x, z) for x, y, z in W], fill=c, width=3)
for i, (k, c) in enumerate(seen.items()):
    d.rectangle((5, 30 + i * 16, 20, 42 + i * 16), fill=c); d.text((25, 30 + i * 16), k, fill=(255, 255, 255))
im.save(out, quality=90)
