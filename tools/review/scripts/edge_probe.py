"""Street-edge flags of the building pieces around a point (buildings pack), for facade detection debugging.
usage (from tools/review, PYTHONPATH=../pylibs): python3 scripts/edge_probe.py x z [radius=25]
Prints each piece (ref-free: index, floors, height) with its exterior ring edges: length, outward bearing, flag
(1 street facade, 2 party wall, 0 other)."""
import sys, os, math
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'mapbuild'))
import pack
ROOT = os.path.join(os.path.dirname(__file__), '..', '..', '..')
x0, z0 = float(sys.argv[1]), float(sys.argv[2]); R = float(sys.argv[3]) if len(sys.argv) > 3 else 25.0
pk = pack.load(os.path.join(ROOT, 'assets/map/buildings.bin.gz')); A, meta = pk['arrays'], pk['meta']
pf = A['pf'].reshape(-1, 10); pi = A['pi'].reshape(-1, 4); rings = A['rings'].reshape(-1, 3)
verts = A['verts'].reshape(-1, 2); ef = A['edgeFlags']; pm = A['pm'].reshape(-1, meta['pmStride'])
def ring(i):
    r0 = pi[i, 0]; vs, cnt, sc = rings[r0]
    q = verts[vs:vs + cnt].astype(np.float64) / (100.0 if sc == 0 else 10.0)
    return q + pf[i, :2], vs, cnt
for i in range(len(pf)):
    co, vs, cnt = ring(i)
    if np.hypot(co[:, 0] - x0, co[:, 1] - z0).min() > R:
        continue
    nxt = np.roll(co, -1, 0); dv = nxt - co; ln = np.hypot(dv[:, 0], dv[:, 1])
    area = 0.5 * np.sum(co[:, 0] * nxt[:, 1] - nxt[:, 0] * co[:, 1])
    print(f'piece {i} floors {pm[i,0]} h {pf[i,9]:.1f} verts {cnt} area {area:.0f}')
    for k in range(cnt):
        nx, nz = dv[k, 1], -dv[k, 0]
        if area < 0: nx, nz = -nx, -nz
        brg = math.degrees(math.atan2(nx, -nz)) % 360
        print(f'   e{k:02d} ({co[k,0]:8.2f},{co[k,1]:8.2f}) len {ln[k]:5.2f} out {brg:5.0f}  flag {ef[vs + k]}')
