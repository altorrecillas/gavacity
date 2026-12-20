"""Map QA: the islands of the carriageway (holes of the asphalt polygon) and what backs each one.
  surveyed   mostly inside a planted median of the AMB map (ct1m_medians)
  curb       outline along the AMB curb lines (refuge islands, roundabout centres)
  lidar      a LiDAR low-vegetation blob with neither: veg = share of its area within 1.5 m of a surveyed garden line
Writes the lidar ones to a JSON for compara.py.   PYTHONPATH=tools/pylibs python3 tools/review/suelo/islas.py <geo.pkl> [salida.json]
"""
import os, sys, pickle, json
import numpy as np
import shapely
from shapely.ops import unary_union
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '../../mapbuild'))
import ct1m as ct1m_mod

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '../../..'))
G = pickle.load(open(sys.argv[1], 'rb'))
CT = pickle.load(open(os.path.join(ROOT, 'cache/raw/_cache/ct1m_119.pkl'), 'rb'))
curbs = np.array(ct1m_mod.lines2d(CT, ('COM_17', 'COM_03')), dtype=object)
ctree = shapely.STRtree(curbs)
veg = np.array(ct1m_mod.lines2d(CT, ('VEG_06', 'VEG_07')), dtype=object)
vtree = shapely.STRtree(veg)
meds = np.array([m[0] for m in G['medians']], dtype=object)
mtree = shapely.STRtree(meds)
axes = np.array([r[0] for r in G['roads'] if 1 <= r[1] <= 7 and not (r[3] & 38)], dtype=object)
atree = shapely.STRtree(axes)
holes = [shapely.Polygon(h) for p in getattr(G['asphalt'], 'geoms', [G['asphalt']]) for h in p.interiors]
out, n = [], {'surveyed': 0, 'curb': 0, 'lidar': 0, 'big': 0}
for H in holes:
    A = H.area
    if A > 400:
        n['big'] += 1
        continue
    mi = mtree.query(H.buffer(0.3))
    if len(mi) and H.intersection(unary_union(list(meds[mi])).buffer(0.3)).area >= 0.5 * A:
        n['surveyed'] += 1
        continue
    ci = ctree.query(H.buffer(0.5))
    if len(ci):
        cu = unary_union(list(curbs[ci])).buffer(0.35)
        if H.exterior.intersection(cu).length >= 0.6 * H.exterior.length:
            n['curb'] += 1
            continue
    vi = vtree.query(H.buffer(1.5))
    vf = H.intersection(unary_union(list(veg[vi])).buffer(1.5)).area / A if len(vi) else 0.0
    ai = atree.query(H.buffer(8))
    ad = min((H.distance(a) for a in axes[ai]), default=99.0)
    c = H.representative_point()
    n['lidar'] += 1
    out.append({'a': round(A, 1), 'veg': round(vf, 2), 'eje': round(ad, 1), 'x': round(c.x, 1), 'z': round(c.y, 1)})
print('islas', len(holes), n)
a = np.array([o['a'] for o in out]); v = np.array([o['veg'] for o in out]); e = np.array([o['eje'] for o in out])
for lo, hi in ((0, 4), (4, 14), (14, 40), (40, 400)):
    s = (a >= lo) & (a < hi)
    print(f'  lidar {lo}-{hi} m2: {s.sum()} · con jardín medido (veg>=0.4): {(s & (v >= 0.4)).sum()} · sin él: {(s & (v < 0.4)).sum()} · sin él y a menos de 1 m de un eje: {(s & (v < 0.4) & (e < 1)).sum()}')
if len(sys.argv) > 2:
    json.dump(out, open(sys.argv[2], 'w'))
