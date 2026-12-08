"""Which building / parcel a screen column of a tour pose looks at.
ray_parcel.py <pose id> <x pixel in the 800-wide frame> [more x ...] -> hit distance, point, parcel refs and facade sheet"""
import sys, os, json, math, pickle, glob
sys.path.insert(0, 'pylibs')
import numpy as np
from shapely.geometry import LineString, Point
P = {p['id']: p for p in json.load(open('tour/game_poses.json'))}
p = P[sys.argv[1]]
recs = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/buildings_recs.pkl', 'rb'))
near = [r for r in recs if abs(r[0].centroid.x - p['x']) < 120 and abs(r[0].centroid.y - p['z']) < 120]
parc = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/catastro_parcels.pkl', 'rb'))
parc_near = [(k, g) for k, g in parc if abs(g.centroid.x - p['x']) < 150 and abs(g.centroid.y - p['z']) < 150]
sheets = {}
for f in sorted(glob.glob('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/sheets/*.jsonl')):
    for l in open(f):
        try: e = json.loads(l)
        except Exception: continue
        if 'ref' in e: sheets.setdefault(e['ref'], {}).update(e) if e.get('patch') else sheets.__setitem__(e['ref'], e)
tanh = math.tan(math.radians(p['fov'] / 2))
for xs in sys.argv[2:]:
    a = math.degrees(math.atan((float(xs) - 400) / 400 * tanh)); h = math.radians(p['h'] + a)
    ray = LineString([(p['x'], p['z']), (p['x'] + math.sin(h) * 80, p['z'] - math.cos(h) * 80)])
    best = None
    for r in near:
        i = r[0].exterior.intersection(ray)
        if i.is_empty: continue
        pts = [i] if i.geom_type == 'Point' else list(getattr(i, 'geoms', []))
        for q in pts:
            d = math.hypot(q.x - p['x'], q.y - p['z'])
            if best is None or d < best[0]: best = (d, q, r)
    if not best: print(xs, 'no hit'); continue
    d, q, r = best
    inn = Point(q.x + math.sin(h) * 0.5, q.y - math.cos(h) * 0.5)
    refs = [k for k, g in parc_near if g.distance(inn) < 0.3][:3]
    print(f'x={xs} bearing {p["h"]+a:.0f} hit {d:.1f} m at ({q.x:.1f},{q.y:.1f}) floors {r[2]} h {r[3]:.1f}  parcels {refs}')
    for k in refs:
        e = sheets.get(k)
        if e: print('   ', k, {kk: e.get(kk) for kk in ('kind', 'floors', 'wall', 'mat', 'base', 'base_mat', 'base_h', 'ground', 'upper', 'notes')})
