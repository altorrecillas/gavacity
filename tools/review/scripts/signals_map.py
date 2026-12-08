"""Top-down check of traffic lights and signs (props pack) over the 10 cm orthophoto.

usage (from tools/review): PYTHONPATH=../pylibs:../mapbuild python3 scripts/signals_map.py x z [radius=40] [out.png] [marks]
  marks: also draw the road markings the game paints from the ortho (omarks.bin.gz: strokes and polygons, outlined
  in pink / orange for yellow paint) and the rule-based ones (marks.bin.gz lines, light green)
Draws: painted crossings (vectors pack, cyan boxes), OSM signal / crossing / sign nodes (small rings: red signal,
orange crossing=traffic_signals, magenta give_way / stop / traffic_sign), placed props: tl_veh red, tl_arm dark red
(arm drawn), tl_ped green, tl_box grey, sign blue, sign_wall purple; each with a tick showing where its head /
face points, and the face name for signs."""
import sys, os, math, pickle
sys.path.insert(0, '../mapbuild')
import numpy as np
from PIL import Image, ImageDraw
import pack, marks

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
RAW = os.path.join(ROOT, 'cache', 'raw')
x0, z0 = float(sys.argv[1]), float(sys.argv[2])
R = float(sys.argv[3]) if len(sys.argv) > 3 else 40.0
out = sys.argv[4] if len(sys.argv) > 4 else '/tmp/signals_map.png'
S = 10.0     # px per metre (ortho native)
W = int(2 * R * S)
img = Image.new('RGB', (W, W), (40, 40, 40))
T = marks.Tiles(RAW)
for i in range(int(math.floor((x0 - R) / 100)), int(math.floor((x0 + R) / 100)) + 1):
    for j in range(int(math.floor((z0 - R) / 100)), int(math.floor((z0 + R) / 100)) + 1):
        t = T.get(i, j)
        if t is None:
            continue
        img.paste(Image.fromarray(t), (int((i * 100 - (x0 - R)) * S), int((j * 100 - (z0 - R)) * S)))
d = ImageDraw.Draw(img)
px = lambda x, z: ((x - (x0 - R)) * S, (z - (z0 - R)) * S)
VP = pack.load(os.path.join(ROOT, 'assets/map/vectors.bin.gz'))
C = VP['arrays']['crossings'].reshape(-1, 6)
for cx, cz, ang, across, kind, depth in C:
    if abs(cx - x0) > R + 10 or abs(cz - z0) > R + 10:
        continue
    u = (math.cos(ang), math.sin(ang)); v = (-u[1], u[0])
    pts = [(cx + u[0] * a * depth / 2 + v[0] * b * across / 2, cz + u[1] * a * depth / 2 + v[1] * b * across / 2) for a, b in ((1, 1), (1, -1), (-1, -1), (-1, 1))]
    d.polygon([px(*p) for p in pts], outline=(0, 230, 255))
O = pickle.load(open(os.path.join(RAW, '_cache', 'osm.pkl'), 'rb'))
for nid, (x, z, t) in O.nodes.items():
    if abs(x - x0) > R or abs(z - z0) > R:
        continue
    col = None
    if t.get('highway') == 'traffic_signals':
        col = (255, 40, 40)
    elif t.get('crossing') == 'traffic_signals':
        col = (255, 160, 0)
    elif t.get('highway') in ('give_way', 'stop') or t.get('traffic_sign'):
        col = (255, 0, 255)
    if col:
        a, b = px(x, z); d.ellipse((a - 6, b - 6, a + 6, b + 6), outline=col, width=2)
P = pack.load(os.path.join(ROOT, 'assets/map/props.bin.gz'))
types = P['meta']['types']; faces = P['meta'].get('signFaces', [])
A = P['arrays']['props'].reshape(-1, 6)
COL = {'tl_veh': (230, 30, 30), 'tl_arm': (140, 0, 0), 'tl_ped': (40, 220, 60), 'tl_box': (170, 170, 170), 'sign': (40, 90, 255), 'sign_wall': (170, 60, 220)}
for x, z, hd, ty, prm, dy in A:
    tn = types[int(ty)]
    if tn not in COL or abs(x - x0) > R or abs(z - z0) > R:
        continue
    a, b = px(x, z); c = COL[tn]
    d.ellipse((a - 4, b - 4, a + 4, b + 4), fill=c, outline=(255, 255, 255))
    f = (math.cos(hd), math.sin(hd))
    d.line((a, b, a + f[0] * 14, b + f[1] * 14), fill=c, width=3)
    if tn == 'tl_arm':    # arm along local +z = (-sin hd, cos hd)
        g = (-math.sin(hd), math.cos(hd))
        d.line((a, b, a + g[0] * 4.7 * S, b + g[1] * 4.7 * S), fill=c, width=2)
    if tn.startswith('sign') and faces:
        d.text((a + 6, b - 12 + 8 * (dy > 0.5)), faces[int(prm)], fill=(255, 255, 0))
if len(sys.argv) > 5 and sys.argv[5] == 'marks':
    OM = pack.load(os.path.join(ROOT, 'assets/map/omarks.bin.gz'))
    st = OM['arrays']['strokes'].reshape(-1, 6)
    for x_0, z_0, x_1, z_1, w, c in st:
        if min(abs(x_0 - x0), abs(x_1 - x0)) > R + 5 or min(abs(z_0 - z0), abs(z_1 - z0)) > R + 5:
            continue
        d.line((*px(x_0, z_0), *px(x_1, z_1)), fill=(255, 150, 0) if int(c) == 1 else (255, 60, 200), width=max(1, int(w * S * 0.5)))
    tr = OM['arrays']['tris'].reshape(-1, 6); tc = OM['arrays']['tcol']
    sel = (np.abs(tr[:, 0] - x0) < R) & (np.abs(tr[:, 1] - z0) < R)
    for t, c in zip(tr[sel], tc[sel]):
        d.polygon([px(t[0], t[1]), px(t[2], t[3]), px(t[4], t[5])], outline=(255, 150, 0) if int(c) >= 16 else (255, 60, 200))
    MK = pack.load(os.path.join(ROOT, 'assets/map/marks.bin.gz'))
    pts = MK['arrays']['pts'].reshape(-1, 2); ln = MK['arrays']['lines'].reshape(-1, 3)
    for a0, n_, ty in ln:
        q = pts[int(a0):int(a0) + int(n_)]
        if len(q) and (np.abs(q[:, 0] - x0) < R).any() and (np.abs(q[:, 1] - z0) < R).any():
            d.line([px(*p) for p in q], fill=(120, 255, 120), width=2)
img.save(out)
print(out, img.size)
