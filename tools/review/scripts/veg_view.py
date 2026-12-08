import sys
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import pack, numpy as np, marks
from PIL import Image, ImageDraw
x0, z0, size, out = float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
cam = [float(v) for v in sys.argv[5].split(',')] if len(sys.argv) > 5 else None
T = pack.load('/media/alejandro/WDBLACK4T/GavaNite/assets/map/trees.bin.gz')
A = list(T['arrays'].values())[0].reshape(-1, 6)
Tl = marks.Tiles('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
N = int(size * 10); img = Image.new('RGB', (N, N))
for i in range(int(np.floor(x0 / 100)), int(np.floor((x0 + size) / 100)) + 1):
    for j in range(int(np.floor(z0 / 100)), int(np.floor((z0 + size) / 100)) + 1):
        t = Tl.get(i, j)
        if t is not None:
            img.paste(Image.fromarray(t), (int((i * 100 - x0) * 10), int((j * 100 - z0) * 10)))
img = img.resize((1000, 1000)); sc = 1000 / size
d = ImageDraw.Draw(img, 'RGBA')
sel = (A[:, 0] > x0) & (A[:, 0] < x0 + size) & (A[:, 1] > z0) & (A[:, 1] < z0 + size)
for x, z, a, b, sp, c in A[sel]:
    r = 0.4 * sc if int(sp) == 7 else 0.8 * sc
    col = (255, 0, 255, 200) if int(sp) == 7 else (0, 255, 255, 200)
    X, Z = (x - x0) * sc, (z - z0) * sc
    d.ellipse((X - r, Z - r, X + r, Z + r), outline=col, width=2)
if cam:
    X, Z = (cam[0] - x0) * sc, (cam[1] - z0) * sc
    d.ellipse((X - 6, Z - 6, X + 6, Z + 6), fill=(255, 0, 0, 255))
img.save(out, quality=90)
print(T['meta'])
