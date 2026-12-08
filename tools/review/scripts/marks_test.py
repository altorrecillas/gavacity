import sys, pickle, time
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np
from PIL import Image, ImageDraw
import marks
marks.DEBUG_ON = True
marks.DEBUG_ON = True
i, j = int(sys.argv[1]), int(sys.argv[2]); out = sys.argv[3]
crop = [float(v) for v in sys.argv[4].split(',')] if len(sys.argv) > 4 else None   # x0,z0,size (m) inside the tile
G = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/vectors_geo.pkl', 'rb'))
T = marks.Tiles('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
t0 = time.time()
import ct1m
CT = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/ct1m_119.pkl', 'rb'))
curbs = marks.curb_index(ct1m.lines2d(CT, ('COM_17',)))
S, TR, occ = marks.process_tile(T, i, j, G['asphalt'], curbs)
print('tile time %.1fs' % (time.time() - t0), 'strokes', len(S), 'tris', len(TR))
S2 = marks.merge_strokes(marks.harmonise_widths(marks.merge_strokes(S))); print('merged', len(S2))
import math
M = marks.PX // int(round(marks.OCC_RES / marks.RES)); OM = np.unpackbits(occ)[:M * M].reshape(M, M)
def occ_of(x, z):
    if math.floor(x / 100) != i or math.floor(z / 100) != j:
        return 0.0
    return float(OM[min(M - 1, int((z - j * 100) / marks.OCC_RES)), min(M - 1, int((x - i * 100) / marks.OCC_RES))])
S2 = marks.occluded_widths(S2, occ_of, asphalt=G["asphalt"])
import math
M = marks.PX // int(round(marks.OCC_RES / marks.RES)); OM = np.unpackbits(occ)[:M * M].reshape(M, M)
def occ_of(x, z):
    if math.floor(x / 100) != i or math.floor(z / 100) != j:
        return 0.0
    return float(OM[min(M - 1, int((z - j * 100) / marks.OCC_RES)), min(M - 1, int((x - i * 100) / marks.OCC_RES))])
S2 = marks.occluded_widths(S2, occ_of, asphalt=G["asphalt"])
im = Image.fromarray(T.get(i, j)).convert('RGB')
x0, z0 = i * 100, j * 100
sc = 10
if crop:
    cx, cz, cs = crop
    im = im.crop((int(cx * 10), int(cz * 10), int((cx + cs) * 10), int((cz + cs) * 10)))
    k = 1000 / im.size[0]; im = im.resize((1000, 1000), Image.LANCZOS); x0 += cx; z0 += cz; sc = 10 * k
base = im.copy()
d = ImageDraw.Draw(im, 'RGBA')
veh = marks.DEBUG['veh'][marks.PAD:marks.PAD + 1000, marks.PAD:marks.PAD + 1000]
vm = Image.fromarray((veh * 255).astype(np.uint8))
if crop:
    vm = vm.crop((int(cx * 10), int(cz * 10), int((cx + cs) * 10), int((cz + cs) * 10))).resize((1000, 1000))
im.paste(Image.new('RGB', im.size, (0, 80, 255)), (0, 0), vm.point(lambda v: 90 if v > 127 else 0))
d = ImageDraw.Draw(im, 'RGBA')
P = lambda x, z: ((x - x0) * sc, (z - z0) * sc)
for s in S2:
    a, b = np.array([s[0], s[1]]), np.array([s[2], s[3]]); u = (b - a) / max(np.hypot(*(b - a)), 1e-6); n = np.array([-u[1], u[0]]) * s[4] / 2
    d.polygon([P(*(a + n)), P(*(b + n)), P(*(b - n)), P(*(a - n))], fill=(255, 0, 255, 170) if int(s[5]) == 0 else (255, 160, 0, 200))
for cs, col in TR:
    d.polygon([P(*c) for c in cs], fill=(0, 255, 255, 170))
W = im.size[0]
c = Image.new('RGB', (2 * W, W)); c.paste(base, (0, 0)); c.paste(im, (W, 0)); c.save(out, quality=90)
