# overlay filled asphalt (yellow) / sidewalk (cyan) / road centrelines (red, with width text) on an inspect_area image
import sys, pickle
sys.path.insert(0, sys.argv[1])
from PIL import Image, ImageDraw
from shapely.geometry import box
import osm as osmmod
img_path, cx, cz, half, out = sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5]), sys.argv[6]
G = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/vectors_geo.pkl', 'rb'))
im = Image.open(img_path).convert('RGBA'); N = im.size[0]; SC = N / (2 * half)
P = lambda x, z: ((x - cx + half) * SC, (z - cz + half) * SC)
win = box(cx - half, cz - half, cx + half, cz + half)
ov = Image.new('RGBA', im.size, (0, 0, 0, 0)); d = ImageDraw.Draw(ov)
for key, col in (('sidewalk', (0, 255, 255, 70)), ('asphalt', (255, 220, 0, 90))):
    for p in osmmod.polys_of(G[key].intersection(win)):
        d.polygon([P(*c) for c in p.exterior.coords], fill=col)
        for h in p.interiors: d.polygon([P(*c) for c in h.coords], fill=(0, 0, 0, 0))
for ln, cls, w, fl in G['roads']:
    if ln.intersects(win):
        d.line([P(*c) for c in ln.coords], fill=(255, 0, 0, 255), width=2)
        m = ln.intersection(win)
        if not m.is_empty:
            c = m.interpolate(0.5, normalized=True)
            d.text(P(c.x, c.y), f'{cls}/{w:.1f}/{fl}', fill=(255, 255, 255, 255), stroke_width=2, stroke_fill=(0, 0, 0, 255))
import ct1m
CT = pickle.load(open(sorted(__import__('glob').glob('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/ct1m_*.pkl'))[-1], 'rb'))
for l in ct1m.lines2d(CT, ('COM_17', 'COM_03')):
    if l.intersects(win): d.line([P(*c) for c in l.coords], fill=(255, 0, 255, 255), width=2)
Image.alpha_composite(im, ov).convert('RGB').save(out, quality=88)
