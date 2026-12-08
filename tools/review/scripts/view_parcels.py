"""Parcels whose buildings are visible from a tour pose (cone ±42°, < R m), nearest first, with their Catastro
facade photos on a contact sheet.  view_parcels.py <pose id> [R=70] -> tour/parcels/<id>.jpg + .json"""
import sys, os, json, math, pickle
sys.path.insert(0, 'pylibs')
import numpy as np
from PIL import Image, ImageDraw, ImageFile
ImageFile.LOAD_TRUNCATED_IMAGES = True
CACHE = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/'
FACH = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/'
_B = None
def buildings():
    global _B
    if _B is None:
        recs = pickle.load(open(CACHE + 'buildings_recs.pkl', 'rb')); lid = pickle.load(open(CACHE + 'buildings_lidar.pkl', 'rb'))
        _B = [(r[0], l[0], l[1]) for r, l in zip(recs, lid)]
    return _B
def parcels_in_view(x, z, h, R=70, half=42):
    out = {}
    hr = math.radians(h); fx, fz = math.sin(hr), -math.cos(hr)
    for poly, bid, floors in buildings():
        c = poly.centroid
        if abs(c.x - x) > R + 60 or abs(c.y - z) > R + 60: continue
        pts = np.array(poly.exterior.coords)
        dx, dz = pts[:, 0] - x, pts[:, 1] - z
        d = np.hypot(dx, dz)
        ang = np.degrees(np.arccos(np.clip((dx * fx + dz * fz) / np.maximum(d, 1e-6), -1, 1)))
        ok = (d < R) & (ang < half)
        if not ok.any(): continue
        ref = str(bid)[:14]
        dm = float(d[ok].min())
        side = float(np.sign((dx[ok] * -fz + dz[ok] * fx).mean()))     # >0 right of the view
        if ref not in out or dm < out[ref]['d']:
            out[ref] = {'ref': ref, 'd': round(dm, 1), 'side': 'R' if side > 0 else 'L', 'floors': int(floors)}
    return sorted(out.values(), key=lambda r: r['d'])
if __name__ == '__main__':
    pid = sys.argv[1]; R = float(sys.argv[2]) if len(sys.argv) > 2 else 70
    P = {p['id']: p for p in json.load(open('tour/game_poses.json'))}
    p = P[pid]
    L = parcels_in_view(p['x'], p['z'], p['h'], R)
    os.makedirs('tour/parcels', exist_ok=True)
    json.dump(L, open(f'tour/parcels/{pid}.json', 'w'))
    L = [r for r in L if os.path.exists(FACH + r['ref'] + '.jpg')][:16]
    cols = 4; tw, th = 420, 315
    W = Image.new('RGB', (cols * tw, ((len(L) + cols - 1) // cols) * th), 'white'); dr = ImageDraw.Draw(W)
    for k, r in enumerate(L):
        im = Image.open(FACH + r['ref'] + '.jpg').convert('RGB'); im.thumbnail((tw, th))
        W.paste(im, ((k % cols) * tw, (k // cols) * th))
        dr.rectangle([(k % cols) * tw, (k // cols) * th, (k % cols) * tw + 230, (k // cols) * th + 16], fill=(0, 0, 0))
        dr.text(((k % cols) * tw + 3, (k // cols) * th + 3), f"{r['ref']} {r['side']} {r['d']}m {r['floors']}pl", fill=(255, 255, 0))
    W.save(f'tour/parcels/{pid}.jpg', quality=85)
    for r in L: print(r)
