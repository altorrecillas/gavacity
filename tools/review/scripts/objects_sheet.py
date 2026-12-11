"""Contact sheet of flagged street objects (tour/objects_qa.json) drawn over the 10 cm ortho (2020): asphalt edge
cyan, sidewalk magenta, buildings red, crossings white; cars yellow boxes, containers green, poles white dots; the
flagged object in red. usage (from tools/review):
  PYTHONPATH=../pylibs python3 scripts/objects_sheet.py "<problem substring>" [n=24] [R=14] [seed] -> tour/qa_<slug>.jpg
"""
import sys, os, json, math, pickle, re
ROOT = '/media/alejandro/WDBLACK4T/GavaNite'
sys.path[:0] = [ROOT + '/tools/mapbuild']
import numpy as np
from PIL import Image, ImageDraw
import shapely
from shapely.strtree import STRtree
import marks, pack, osm as osmmod

key = sys.argv[1]; N = int(sys.argv[2]) if len(sys.argv) > 2 else 24
R = float(sys.argv[3]) if len(sys.argv) > 3 else 14.0
seed = int(sys.argv[4]) if len(sys.argv) > 4 else 0
QA = os.environ.get('QA_FILE', ROOT + '/tools/review/tour/objects_qa.json')
bad = [b for b in json.load(open(QA)) if any(key in n for n, s in b['problems'])]
rng = np.random.default_rng(seed)
pick = [bad[i] for i in sorted(rng.choice(len(bad), min(N, len(bad)), replace=False))] if bad else []
print(len(bad), 'flagged with', repr(key))
T = marks.Tiles(ROOT + '/cache/raw')
CACHE = ROOT + '/cache/raw/_cache'
G = pickle.load(open(CACHE + '/vectors_geo.pkl', 'rb'))
pieces, _ = pickle.load(open(CACHE + '/catastro.pkl', 'rb'))
bp = [p['poly'] for p in pieces]; bt = STRtree(bp)
CA = pack.load(ROOT + '/assets/map/cars.bin.gz')['arrays']['cars'].reshape(-1, 8)
PK = pack.load(ROOT + '/assets/map/props.bin.gz'); PA = PK['arrays']['props'].reshape(-1, 6); PT = PK['meta']['types']
CR = pack.load(ROOT + '/assets/map/vectors.bin.gz')['arrays']['crossings'].reshape(-1, 6)
S = 10
NPX = int(2 * R * S)


def ortho(x0, z0):
    img = np.zeros((NPX, NPX, 3), np.uint8)
    for j in range(int(math.floor(z0 / 100)), int(math.floor((z0 + 2 * R) / 100)) + 1):
        for i in range(int(math.floor(x0 / 100)), int(math.floor((x0 + 2 * R) / 100)) + 1):
            t = T.get(i, j)
            if t is None:
                continue
            ox, oz = int(round((i * 100 - x0) * S)), int(round((j * 100 - z0) * S))
            sx0, sz0 = max(0, -ox), max(0, -oz); dx0, dz0 = max(0, ox), max(0, oz)
            w = min(1000 - sx0, NPX - dx0); hh = min(1000 - sz0, NPX - dz0)
            if w > 0 and hh > 0:
                img[dz0:dz0 + hh, dx0:dx0 + w] = t[sz0:sz0 + hh, sx0:sx0 + w]
    return img


def box(x, z, hd, L, W):
    c, s = math.cos(hd), math.sin(hd)
    return [(x + c * a - s * b, z + s * a + c * b) for a, b in ((-L / 2, -W / 2), (L / 2, -W / 2), (L / 2, W / 2), (-L / 2, W / 2), (-L / 2, -W / 2))]


cells = []
for b in pick:
    x, z = b['x'], b['z']; x0, z0 = x - R, z - R
    im = Image.fromarray(ortho(x0, z0)); d = ImageDraw.Draw(im)
    P = lambda X, Z: ((X - x0) * S, (Z - z0) * S)
    bb = shapely.box(x0, z0, x0 + 2 * R, z0 + 2 * R)
    for k, col in (('asphalt', (0, 230, 255)), ('sidewalk', (255, 0, 255))):
        g = G[k].intersection(bb)
        for p in osmmod.polys_of(g):
            for r_ in [p.exterior, *p.interiors]:
                d.line([P(*q) for q in r_.coords], fill=col, width=1)
    for j in bt.query(bb):
        d.line([P(*q) for q in bp[j].exterior.coords], fill=(255, 50, 50), width=2)
    for c in CR:
        if abs(c[0] - x) < R + 8 and abs(c[1] - z) < R + 8:
            d.line([P(*q) for q in box(c[0], c[1], c[2], c[5], c[3] + 2.0)], fill=(255, 255, 255), width=1)
    for r in CA:
        if abs(r[0] - x) < R + 4 and abs(r[1] - z) < R + 4:
            me = b['kind'] == 'car' and abs(r[0] - x) < 0.02 and abs(r[1] - z) < 0.02
            d.line([P(*q) for q in box(r[0], r[1], r[2], r[5], 1.85)], fill=(255, 30, 30) if me else (255, 230, 0), width=3 if me else 2)
            hx, hz = r[0] + math.cos(r[2]) * r[5] / 2, r[1] + math.sin(r[2]) * r[5] / 2
            d.ellipse([P(hx, hz)[0] - 2, P(hx, hz)[1] - 2, P(hx, hz)[0] + 2, P(hx, hz)[1] + 2], fill=(255, 230, 0))
    for r in PA:
        if abs(r[0] - x) < R + 4 and abs(r[1] - z) < R + 4:
            t = PT[int(r[3])]
            me = b['kind'] == t and abs(r[0] - x) < 0.02 and abs(r[1] - z) < 0.02
            col = (255, 30, 30) if me else (40, 255, 60) if t == 'container' else (255, 255, 255)
            if t == 'container':
                d.line([P(*q) for q in box(r[0], r[1], r[2], 1.32, 1.80)], fill=col, width=2)
                fx, fz = r[0] + math.cos(r[2]) * 0.66, r[1] + math.sin(r[2]) * 0.66
                d.ellipse([P(fx, fz)[0] - 2, P(fx, fz)[1] - 2, P(fx, fz)[0] + 2, P(fx, fz)[1] + 2], fill=col)
            else:
                px, pz = P(r[0], r[1]); rr = 4 if me else 3
                d.ellipse([px - rr, pz - rr, px + rr, pz + rr], outline=col, width=2)
    if 'L' in b:                                   # an object no longer in the packs (a dropped car)
        d.line([P(*q) for q in box(b['x'], b['z'], b['hd'], b['L'], 1.85)], fill=(255, 30, 30), width=3)
    txt = '%.0f,%.0f lat %.1f W %.1f free %.1f rel %.0f' % (x, z, b.get('lat', 0), b.get('W', 0), b.get('free', 0), b.get('rel', 0))
    pr = '; '.join('%s %.1f' % (n, s) for n, s in b['problems'])
    d.rectangle([0, 0, NPX, 26], fill=(0, 0, 0)); d.text((3, 1), txt, fill=(255, 255, 255)); d.text((3, 13), pr[:52], fill=(255, 200, 120))
    cells.append(im.transpose(Image.FLIP_TOP_BOTTOM) if False else im)
cols = 6
rows = max(1, (len(cells) + cols - 1) // cols)
sheet = Image.new('RGB', (cols * NPX, rows * NPX), (30, 30, 30))
for k, c in enumerate(cells):
    sheet.paste(c, ((k % cols) * NPX, (k // cols) * NPX))
out = ROOT + '/tools/review/tour/qa_%s%s.jpg' % (os.environ.get('QA_TAG', ''), re.sub(r'[^a-z0-9]+', '_', key.lower()).strip('_'))
sheet.save(out, quality=85)
print(out)
