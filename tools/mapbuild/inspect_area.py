"""Street-by-street inspection sheet: orthophoto crop with all map layers overlaid.

  inspect_area.py <raw> <x> <z> <radius> <out.jpg> [cam_heading_deg]

Overlays: Catastro building parts (outline, floors label), asphalt (yellow), sidewalks (cyan),
road centrelines + names (white), detected trees (circles coloured by species), OSM points (magenta),
optional camera marker at the centre with a 90° view cone (heading: 0 = north, 90 = east, like Street View).
"""
import os, sys, pickle, math
_libs = os.environ.get('GAVA_PYLIBS')
if _libs:
    sys.path.insert(0, _libs)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from shapely.geometry import box
import geo, ortho as orthomod, pack as gpack_py

RAW = sys.argv[1]
cx, cz, rad = float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4])
OUT = sys.argv[5]
heading = float(sys.argv[6]) if len(sys.argv) > 6 else None
SC = max(2, int(round(800 / (2 * rad))))  # px per metre in the sheet
CACHE = os.path.join(RAW, '_cache')

ort = orthomod.Ortho(RAW)
x0, z0 = cx - rad, cz - rad
i0, j0 = int(x0 - ort.fx0), int(z0 - ort.fz0)
n = int(2 * rad)
crop = ort.fine[j0:j0 + n, i0:i0 + n]
img = Image.fromarray(crop).resize((n * SC, n * SC), Image.BICUBIC).convert('RGBA')
ov = Image.new('RGBA', img.size, (0, 0, 0, 0))
d = ImageDraw.Draw(ov)
try:
    font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 13)
    small = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 11)
except Exception:
    font = small = ImageFont.load_default()


def P(x, z):
    return ((x - x0) * SC, (z - z0) * SC)


def ring(coords):
    return [P(x, z) for x, z in coords]


area = box(x0, z0, x0 + n, z0 + n)
G = pickle.load(open(os.path.join(CACHE, 'vectors_geo.pkl'), 'rb'))
for name, geom, col in (('asphalt', G['asphalt'], (255, 220, 0, 200)), ('sidewalk', G['sidewalk'], (0, 230, 255, 200))):
    g = geom.intersection(area)
    for poly in getattr(g, 'geoms', [g]):
        if poly.is_empty or poly.geom_type != 'Polygon':
            continue
        d.line(ring(poly.exterior.coords), fill=col, width=2)
        for h in poly.interiors:
            d.line(ring(h.coords), fill=col, width=2)
for line, cls, w, ni in G['roads']:
    if not line.intersects(area):
        continue
    d.line(ring(line.coords), fill=(255, 255, 255, 150), width=1)

pieces, binfo = pickle.load(open(os.path.join(CACHE, 'catastro.pkl'), 'rb'))
for pc in pieces:
    poly = pc['poly']
    if not poly.intersects(area):
        continue
    d.line(ring(poly.exterior.coords), fill=(255, 60, 60, 230), width=2)
    c = poly.representative_point()
    if poly.area > 12:
        lbl = f"{pc['floors']}"
        tx, ty = P(c.x, c.y)
        d.text((tx - 4, ty - 7), lbl, fill=(255, 255, 255, 255), font=font, stroke_width=2, stroke_fill=(0, 0, 0, 255))

# trees
tp = os.environ.get('GAVA_MAP', '')
if tp and not os.environ.get('GAVA_NOTREES'):
    T = gpack_py.load(os.path.join(tp, 'trees.bin.gz'))
    tr = T['arrays']['trees'].reshape(-1, 6)
    cols = [(255, 0, 0), (255, 128, 0), (0, 255, 255), (255, 0, 255), (255, 255, 0), (0, 0, 255), (0, 255, 0), (128, 128, 128), (255, 255, 255)]
    sel = (np.abs(tr[:, 0] - cx) < rad) & (np.abs(tr[:, 1] - cz) < rad)
    for x, z, r, h, s, sd in tr[sel]:
        px, pz = P(x, z)
        d.ellipse((px - r * SC, pz - r * SC, px + r * SC, pz + r * SC), outline=cols[int(s)] + (255,), width=2)
        d.ellipse((px - 2, pz - 2, px + 2, pz + 2), fill=cols[int(s)] + (255,))

# parked cars (oriented boxes; white tick marks the front)
if tp and os.path.exists(os.path.join(tp, 'cars.bin.gz')):
    C = gpack_py.load(os.path.join(tp, 'cars.bin.gz'))
    ca = C['arrays']['cars'].reshape(-1, 7)
    ccol = [(255, 60, 60), (255, 160, 0), (60, 255, 60), (60, 160, 255), (255, 255, 255)]
    sel = (np.abs(ca[:, 0] - cx) < rad) & (np.abs(ca[:, 1] - cz) < rad)
    for x, z, hd, ty, rnd, ln, hg in ca[sel]:
        u = np.array([math.cos(hd), math.sin(hd)]); v = np.array([-u[1], u[0]])
        hl, hw = ln / 2, 0.9
        cs = [np.array([x, z]) + u * a + v * b for a, b in ((hl, hw), (hl, -hw), (-hl, -hw), (-hl, hw))]
        d.polygon([P(*c) for c in cs], outline=ccol[int(ty)] + (255,), width=2)
        f = np.array([x, z]) + u * hl
        d.line((P(x, z), P(*f)), fill=(255, 255, 255, 255), width=1)

if heading is not None:
    px, pz = P(cx, cz)
    for da in (-45, 45):
        a = math.radians(heading + da)
        d.line((px, pz, px + math.sin(a) * 60 * SC, pz - math.cos(a) * 60 * SC), fill=(255, 0, 255, 255), width=3)
    d.ellipse((px - 6, pz - 6, px + 6, pz + 6), fill=(255, 0, 255, 255))
# scale bar 10 m + north arrow
d.rectangle((10, n * SC - 20, 10 + 10 * SC, n * SC - 14), fill=(255, 255, 255, 255))
d.text((14 + 10 * SC, n * SC - 26), '10 m', fill=(255, 255, 255, 255), font=small, stroke_width=2, stroke_fill=(0, 0, 0, 255))
d.text((n * SC - 24, 8), 'N', fill=(255, 255, 255, 255), font=font, stroke_width=2, stroke_fill=(0, 0, 0, 255))
lon, lat = geo.world_to_ll(cx, cz)
d.text((10, 8), f'x {cx:.0f} z {cz:.0f}   {float(lat):.6f}, {float(lon):.6f}', fill=(255, 255, 255, 255), font=font, stroke_width=2, stroke_fill=(0, 0, 0, 255))
Image.alpha_composite(img, ov).convert('RGB').save(OUT, quality=88)
print('ok', OUT)
