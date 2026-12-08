"""Retaining-wall terrain QA (build_map.retaining_feet): after a terrain build, counts the grid cells next to a
wall cell that still stand as steep ramps (possible fins), and lists the worst ones with their world position so they
can be rendered (tools/review/shot/dbgview.mjs).

usage: PYTHONPATH=tools/pylibs python3 tools/review/scripts/feet_qa.py [top_n]
"""
import sys, pickle, numpy as np

CACHE = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/terrain_arrays.pkl'
T = pickle.load(open(CACHE, 'rb'))
h, feet, xs, zs = T['h'], T.get('feet'), T['xs'], T['zs']
if feet is None or not len(feet):
    sys.exit('no feet records in terrain_arrays.pkl (terrain step not rebuilt?)')
NZ, NX = h.shape
st = float(xs[1] - xs[0])
rec = np.zeros((NZ - 1, NX - 1), bool)
rec[feet[:, 1].astype(int), feet[:, 0].astype(int)] = True
q = np.stack([h[:-1, :-1], h[:-1, 1:], h[1:, :-1], h[1:, 1:]])
rng = q.max(0) - q.min(0)
nb = np.zeros_like(rec)
nb[1:, :] |= rec[:-1, :]; nb[:-1, :] |= rec[1:, :]; nb[:, 1:] |= rec[:, :-1]; nb[:, :-1] |= rec[:, 1:]
steep = ~rec & nb & (rng > 2.5)
print('wall cells', int(rec.sum()), '| neighbours', int((nb & ~rec).sum()), '| steep neighbours (> 2.5 m over a 4 m cell)', int(steep.sum()))
print('steep neighbour range histogram (m):', np.histogram(rng[steep], bins=[2.5, 3, 4, 5, 7, 10, 100])[0].tolist())
top = int(sys.argv[1]) if len(sys.argv) > 1 else 15
jj, ii = np.nonzero(steep)
order = np.argsort(-rng[jj, ii])[:top]
for k in order:
    j, i = jj[k], ii[k]
    print('  cell (%d, %d)  x %.1f z %.1f  range %.1f m' % (i, j, xs[0] + (i + 0.5) * st, zs[0] + (j + 0.5) * st, rng[j, i]))
