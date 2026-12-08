import sys
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np, pack, marks
from PIL import Image, ImageDraw
x0, z0, size, out = float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
O = pack.load('/media/alejandro/WDBLACK4T/GavaNite/assets/map/omarks.bin.gz')['arrays']
S = O['strokes'].reshape(-1, 6); T = O['tris'].reshape(-1, 3, 2)
Tl = marks.Tiles('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
N = int(size * 10)
img = Image.new('RGB', (N, N))
for i in range(int(np.floor(x0 / 100)), int(np.floor((x0 + size) / 100)) + 1):
    for j in range(int(np.floor(z0 / 100)), int(np.floor((z0 + size) / 100)) + 1):
        t = Tl.get(i, j)
        if t is not None:
            img.paste(Image.fromarray(t), (int((i * 100 - x0) * 10), int((j * 100 - z0) * 10)))
sc = 1000 / N
img = img.resize((1000, 1000), Image.LANCZOS)
base = img.copy(); d = ImageDraw.Draw(img, 'RGBA')
P = lambda x, z: ((x - x0) * 10 * sc, (z - z0) * 10 * sc)
for s in S:
    a, b = np.array(s[:2]), np.array(s[2:4]); L = np.hypot(*(b - a))
    if L < 1e-3: continue
    u = (b - a) / L; n = np.array([-u[1], u[0]]) * s[4] / 2
    d.polygon([P(*(a + n)), P(*(b + n)), P(*(b - n)), P(*(a - n))], fill=(255, 0, 255, 190) if int(s[5]) == 0 else (255, 160, 0, 210))
for t in T:
    if t[:, 0].min() > x0 + size or t[:, 0].max() < x0 or t[:, 1].min() > z0 + size or t[:, 1].max() < z0: continue
    d.polygon([P(*c) for c in t], fill=(0, 255, 255, 190))
c = Image.new('RGB', (2000, 1000)); c.paste(base, (0, 0)); c.paste(img, (1000, 0)); c.save(out, quality=90)
