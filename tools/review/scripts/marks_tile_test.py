"""Run the ortho marking detector on one 100 m tile with and without the car-flank filter; draw both."""
import sys, os, pickle
sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np, marks
from PIL import Image, ImageDraw
i, j = int(sys.argv[1]), int(sys.argv[2]); out = sys.argv[3]
RAW = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw'
G = pickle.load(open(os.path.join(RAW, '_cache', 'vectors_geo.pkl'), 'rb'))
T = marks.Tiles(RAW)
res = []
for flt in (False, True):
    marks.HUG_FILTER = flt
    st, tr, oc, cr = marks.process_tile(T, i, j, G["asphalt"], None)
    res.append(st); print('filter', flt, 'strokes', len(st))
im = Image.open(os.path.join(RAW, 'orto10', f'{i}_{j}.jpg')).convert('RGB')
pan = Image.new('RGB', (2000, 1000))
for k, st in enumerate(res):
    c = im.copy(); d = ImageDraw.Draw(c)
    for s in st:
        x0, z0, x1, z1, w, col = s
        d.line([((x0 - i * 100) * 10, (z0 - j * 100) * 10), ((x1 - i * 100) * 10, (z1 - j * 100) * 10)], fill=(255, 0, 255) if col < 1 else (0, 255, 255), width=3)
    pan.paste(c, (k * 1000, 0))
pan.save(out, quality=88)
