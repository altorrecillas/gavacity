import os, sys, json
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
import numpy as np, tifffile
from PIL import Image, ImageDraw
from pyproj import Transformer
import catastro
S = os.environ['SCR']
tr = Transformer.from_crs(4326, 25831, always_xy=True)
# extents in UTM
E0, N0 = tr.transform(1.910, 41.260); E1, N1 = tr.transform(2.052, 41.328)
res = 4.0
W = int((E1 - E0) / res); H = int((N1 - N0) / res)
print('size', W, H, 'm', E1-E0, N1-N0)
dem = tifffile.imread(S + '/dem/gava_dem.tif').astype(np.float32)
# sample DEM for each pixel
xs = E0 + (np.arange(W) + .5) * res; ys = N1 - (np.arange(H) + .5) * res
XX, YY = np.meshgrid(xs, ys)
inv = Transformer.from_crs(25831, 4326, always_xy=True)
lon, lat = inv.transform(XX, YY)
ci = np.clip(((lon - 1.91) / 4.505076142131989e-05).astype(int), 0, dem.shape[1]-1)
ri = np.clip(((41.328 - lat) / 4.506295559974279e-05).astype(int), 0, dem.shape[0]-1)
z = dem[ri, ci]
gy, gx = np.gradient(z, res)
shade = np.clip(0.6 + (-gx * 0.6 + gy * 0.6) * 0.35, 0, 1)
img = np.zeros((H, W, 3), np.float32)
base = np.where(z[..., None] <= 0.5, np.array([60, 110, 160]), np.array([200, 205, 180]) * 0 + np.stack([180 + z*0.0, 190 - z*0.05, 160 - z*0.1], -1))
img = base * shade[..., None]
im = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))
d = ImageDraw.Draw(im)
def P(e, n): return ((e - E0) / res, (N1 - n) / res)
# OSM roads
osm = json.load(open(S + '/osm/gava_full.json'))
nodes = {e['id']: (e['lon'], e['lat']) for e in osm['elements'] if e['type'] == 'node'}
col = {'motorway': (230, 120, 60), 'trunk': (230, 150, 70), 'primary': (240, 200, 90), 'secondary': (250, 230, 120), 'tertiary': (255, 255, 255), 'residential': (240, 240, 240), 'unclassified': (240,240,240), 'living_street': (240,240,240), 'pedestrian': (220,220,230), 'service': (230,230,230)}
for e in osm['elements']:
    if e['type'] != 'way': continue
    t = e.get('tags', {})
    hw = t.get('highway')
    pts = [nodes[n] for n in e['nodes'] if n in nodes]
    if len(pts) < 2: continue
    if not (1.90 < pts[0][0] < 2.06 and 41.25 < pts[0][1] < 41.34): continue
    if hw in col:
        pp = [P(*tr.transform(lo, la)) for lo, la in pts]
        d.line(pp, fill=col[hw], width=3 if hw in ('motorway','trunk','primary') else 2)
    elif t.get('railway') == 'rail':
        pp = [P(*tr.transform(lo, la)) for lo, la in pts]
        d.line(pp, fill=(90, 60, 90), width=2)
# buildings
for m in ('gava/A.ES.SDGC.BU.08088', 'm08055/A.ES.SDGC.BU.08055', 'm08302/A.ES.SDGC.BU.08302'):
    for p in catastro.parse_parts(S + '/catastro/' + m + '.buildingpart.gml'):
        if p['floors'] <= 0: continue
        f = p['floors']
        c = (int(255 - min(f, 12) * 12), int(120 - min(f, 12) * 6), int(80))
        for ext, holes in p['polys']:
            d.polygon([P(*q) for q in ext], fill=c)
# boundary
b = json.load(open(S + '/osm/boundary.json'))
for e in b['elements']:
    for m in e.get('members', []):
        if m['type'] == 'way' and 'geometry' in m:
            pp = [P(*tr.transform(g['lon'], g['lat'])) for g in m['geometry']]
            d.line(pp, fill=(255, 0, 255), width=3)
# 1km grid
for k in range(0, int(E1 - E0), 1000):
    d.line([((k) / res, 0), ((k) / res, H)], fill=(0, 0, 0), width=1)
for k in range(0, int(N1 - N0), 1000):
    d.line([(0, H - k / res), (W, H - k / res)], fill=(0, 0, 0), width=1)
im.save(S + '/preview_full.png')
im.resize((W // 2, H // 2)).save(S + '/preview_half.png')
print('E0 N0', E0, N0)
