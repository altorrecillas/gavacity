"""Map QA: the real street (ICGC 10 cm orthophoto) next to what the map says it is, for a list of points.

Left: the orthophoto. Right: the same with the map's carriageway (yellow outline), sidewalk (cyan wash), motor road
axes (red, class in the label), planted medians (green) and the 16 m grid of snap_asphalt_to_curbs (white).
    PYTHONPATH=tools/pylibs python3 tools/review/suelo/compara.py <salida.jpg> "x,z[,radio]" ["x,z"...]
    GEO=<pickle>  another vectors_geo.pkl (default: the build cache)   PXM=8 pixels per metre
    ANTES=<pickle>  the left half shows that older geometry over the photo instead of the bare photo (before | after)
"""
import os, sys, pickle
import numpy as np
from PIL import Image, ImageDraw
from shapely.geometry import box
import shapely

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '../../..'))
RAW = os.path.join(ROOT, 'cache/raw')
PXM = float(os.environ.get('PXM', 8))


class Geo:
    def __init__(self, path):
        G = pickle.load(open(path, 'rb'))
        self.asphalt, self.sidewalk = G['asphalt'], G['sidewalk']
        self.roads = [(r[0], r[1]) for r in G['roads'] if 1 <= r[1] <= 8]
        self.rtree = shapely.STRtree([r[0] for r in self.roads])
        self.meds = [m[0] for m in G['medians']]
        self.mtree = shapely.STRtree(self.meds) if self.meds else None


AHORA = Geo(os.environ.get('GEO', os.path.join(RAW, '_cache/vectors_geo.pkl')))
ANTES = Geo(os.environ['ANTES']) if os.environ.get('ANTES') else None


def ortho(x0, z0, x1, z1):
    W, H = int(round((x1 - x0) * 10)), int(round((z1 - z0) * 10))
    out = Image.new('RGB', (W, H), (40, 40, 40))
    for i in range(int(np.floor(x0 / 100)), int(np.floor((x1 - 1e-6) / 100)) + 1):
        for j in range(int(np.floor(z0 / 100)), int(np.floor((z1 - 1e-6) / 100)) + 1):
            f = os.path.join(RAW, 'orto10', f'{i}_{j}.jpg')
            if os.path.exists(f):
                t = Image.open(f).convert('RGB')
                if t.size != (1000, 1000):
                    t = t.resize((1000, 1000), Image.BILINEAR)
                out.paste(t, (int(round((i * 100 - x0) * 10)), int(round((j * 100 - z0) * 10))))
    return out


def panel(x, z, R):
    x0, z0, x1, z1 = x - R, z - R, x + R, z + R
    S = int(round(2 * R * PXM))
    a = ortho(x0, z0, x1, z1).resize((S, S), Image.LANCZOS)
    b = capa(a, AHORA, x0, z0, x1, z1, S)
    if ANTES is not None:
        a = capa(a, ANTES, x0, z0, x1, z1, S)
    out = Image.new('RGB', (2 * S + 4, S), (255, 255, 255))
    out.paste(a, (0, 0)); out.paste(b, (S + 4, 0))
    ImageDraw.Draw(out).text((4, 2), f'{x:.0f}, {z:.0f}', fill=(255, 255, 0))
    return out


def capa(a, geo, x0, z0, x1, z1, S):
    asphalt, sidewalk, roads, rtree, meds, mtree = geo.asphalt, geo.sidewalk, geo.roads, geo.rtree, geo.meds, geo.mtree
    b = a.copy().convert('RGBA')
    ov = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    P = lambda c: [((px - x0) * PXM, (pz - z0) * PXM) for px, pz in c]
    bb = box(x0, z0, x1, z1)
    def polys(g):
        return [p for p in getattr(g, 'geoms', [g]) if p.geom_type == 'Polygon' and not p.is_empty]
    for p in polys(sidewalk.intersection(bb)):
        d.polygon(P(p.exterior.coords), fill=(0, 220, 255, 70))
        for h in p.interiors:
            d.polygon(P(h.coords), fill=(0, 0, 0, 0))
    for p in polys(asphalt.intersection(bb)):
        d.line(P(p.exterior.coords), fill=(255, 225, 0, 255), width=2)
        for h in p.interiors:
            d.line(P(h.coords), fill=(255, 225, 0, 255), width=2)
    if mtree is not None:
        for k in mtree.query(bb):
            for p in polys(meds[k].intersection(bb)):
                d.polygon(P(p.exterior.coords), fill=(40, 220, 60, 110))
    for g in np.arange(np.ceil(x0 / 16) * 16, x1, 16):
        d.line(P([(g, z0), (g, z1)]), fill=(255, 255, 255, 90), width=1)
    for g in np.arange(np.ceil(z0 / 16) * 16, z1, 16):
        d.line(P([(x0, g), (x1, g)]), fill=(255, 255, 255, 90), width=1)
    for k in rtree.query(bb):
        ln, cls = roads[k]
        c = ln.intersection(bb)
        for l in getattr(c, 'geoms', [c]):
            if l.geom_type == 'LineString' and len(l.coords) > 1:
                d.line(P(l.coords), fill=(255, 40, 40, 255), width=2)
                m = l.interpolate(0.5, normalized=True)
                d.text(((m.x - x0) * PXM + 3, (m.y - z0) * PXM + 3), str(cls), fill=(255, 255, 255, 255))
    return Image.alpha_composite(b, ov).convert('RGB')


if __name__ == '__main__':
    pts = []
    for a in sys.argv[2:]:
        v = [float(q) for q in a.split(',')]
        pts.append((v[0], v[1], v[2] if len(v) > 2 else 24.0))
    ps = [panel(*p) for p in pts]
    cols = int(os.environ.get('COLS', 2))
    w, h = max(p.width for p in ps), max(p.height for p in ps)
    rows = (len(ps) + cols - 1) // cols
    sheet = Image.new('RGB', (cols * (w + 6), rows * (h + 6)), (0, 0, 0))
    for i, p in enumerate(ps):
        sheet.paste(p, ((i % cols) * (w + 6), (i // cols) * (h + 6)))
    sheet.save(sys.argv[1], quality=88)
    print('escrito', sys.argv[1], sheet.size)
