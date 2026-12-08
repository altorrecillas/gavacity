import sys, os, pickle, time, math
sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np, marks
from PIL import Image, ImageDraw
i, j = int(sys.argv[1]), int(sys.argv[2]); out = sys.argv[3]
RAW = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw'
G = pickle.load(open(os.path.join(RAW, '_cache', 'vectors_geo.pkl'), 'rb'))
T = marks.Tiles(RAW)
t0 = time.time()
st, tr, oc, cr = marks.process_tile(T, i, j, G['asphalt'], None)
print('tile s', round(time.time() - t0, 1), 'strokes', len(st), 'cars', len(cr))
im = Image.open(os.path.join(RAW, 'orto10', f'{i}_{j}.jpg')).convert('RGB'); d = ImageDraw.Draw(im)
for x, z, a, L, W, r, g, b in cr:
    ux, uz = math.cos(a), math.sin(a); vx, vz = -uz, ux
    pts = [((x + sx * ux * L / 2 + sy * vx * W / 2 - i * 100) * 10, (z + sx * uz * L / 2 + sy * vz * W / 2 - j * 100) * 10) for sx, sy in ((1, 1), (1, -1), (-1, -1), (-1, 1))]
    d.polygon(pts, outline=(0, 255, 255), width=2)
    d.rectangle([pts[0][0] - 4, pts[0][1] - 4, pts[0][0] + 4, pts[0][1] + 4], fill=(int(r), int(g), int(b)), outline=(0, 0, 0))
im.save(out, quality=88)
