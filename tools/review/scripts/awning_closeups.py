"""Close-up game poses of street facades with awnings, one per awning kind (stripes, edge bands, solid, lowered /
vertical, windows, scalloped): camera on the street 7 m in front of the facade's longest street edge, looking up.
usage (from tools/review, PYTHONPATH=../pylibs): python3 scripts/awning_closeups.py [out=tour/awn_close_poses.json]"""
import sys, os, json, math
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'mapbuild'))
import pack

ROOT = os.path.join(os.path.dirname(__file__), '..', '..', '..')
out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'tools/review/tour/awn_close_poses.json')
_pk = pack.load(os.path.join(ROOT, 'assets/map/buildings.bin.gz')); A, meta = _pk['arrays'], _pk['meta']
pf = A['pf'].reshape(-1, 10); pi = A['pi'].reshape(-1, 4); rings = A['rings'].reshape(-1, 3); verts = A['verts'].reshape(-1, 2)
ef = A['edgeFlags']; fdi = A['fdi']; fd = A['fd'].reshape(-1, 20, 4); pm = A['pm'].reshape(-1, meta['pmStride'])
rec = fd[fdi]
fl = rec[:, 19, 3].astype(int)
ok = (rec[:, 6, 3] > 0) & ((fl & 128) > 0) & (((fl >> 2) & 3) != 3) & (pm[:, 0] >= 3) & (pm[:, 0] <= 7)
kinds = {
    'stripes': lambda f: (f & 3) == 1 and ((f >> 2) & 3) == 0,
    'bands': lambda f: (f & 3) == 2,
    'solid': lambda f: (f & 3) == 0 and ((f >> 2) & 3) == 0 and not f & 16,
    'drop': lambda f: (f & 16) > 0 and ((f >> 2) & 3) == 0,
    'windows': lambda f: ((f >> 2) & 3) in (1, 2),
    'scallop': lambda f: (f & 32) > 0,
}
rng = np.random.default_rng(5)
poses = []
for name, test in kinds.items():
    cands = [i for i in np.nonzero(ok)[0] if test(fl[i])]
    rng.shuffle(cands)
    got = 0
    for i in cands:
        r0 = pi[i, 0]
        vs, cnt, scf = rings[r0]
        sc = 0.1 if scf else 0.01
        pts = pf[i, :2] + verts[vs:vs + cnt] * sc
        a = 0.5 * np.sum(pts[:, 0] * np.roll(pts[:, 1], -1) - np.roll(pts[:, 0], -1) * pts[:, 1])
        sgn = 1 if a > 0 else -1
        best = None
        for k in range(cnt):
            if ef[vs + k] != 1:
                continue
            p, q = pts[k], pts[(k + 1) % cnt]
            L = float(np.hypot(*(q - p)))
            if L > 8 and (best is None or L > best[0]):
                best = (L, p, q)
        if best is None:
            continue
        L, p, q = best
        dx, dz = q - p
        n = np.array([sgn * dz / L, -sgn * dx / L])
        m = (p + q) / 2
        c = m + n * 7.0
        h = math.degrees(math.atan2(m[0] - c[0], -(m[1] - c[1]))) % 360
        poses.append({'id': 'awc_%s_%d' % (name, got), 'x': round(float(c[0]), 2), 'z': round(float(c[1]), 2), 'h': round(h, 1),
                      't': 112, 'fov': 78, 'camh': 1.7})
        print(poses[-1]['id'], 'piece', i, 'floors', int(pm[i, 0]), 'edge %.1f m' % L, 'flags', fl[i])
        got += 1
        if got >= 2:
            break
json.dump(poses, open(out, 'w'), indent=0)
print('wrote', out, len(poses))
