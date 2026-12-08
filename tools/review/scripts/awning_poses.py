"""Street View poses that look at street facades carrying awnings (facade sheet `awn`), for SV-vs-game reviews.
usage (from tools/review, PYTHONPATH=../pylibs): python3 scripts/awning_poses.py [n=12] [out=tour/awn_poses.json]
Scores each SV pose (tour/poses.json) by the awning facades in a ±32° cone 8–40 m ahead (more = better, flags:
stripes / edge bands / drop / windows count extra so every kind shows up) and keeps the best, ≥ 60 m apart."""
import sys, os, json, math
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'mapbuild'))
import pack

ROOT = os.path.join(os.path.dirname(__file__), '..', '..', '..')
n_out = int(sys.argv[1]) if len(sys.argv) > 1 else 12
out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'tools/review/tour/awn_poses.json')
_pk = pack.load(os.path.join(ROOT, 'assets/map/buildings.bin.gz')); A, meta = _pk['arrays'], _pk['meta']
pf = A['pf'].reshape(-1, 10); fdi = A['fdi']; fd = A['fd'].reshape(-1, 20, 4)
pm = A['pm'].reshape(-1, meta['pmStride'])
rec = fd[fdi]
has = rec[:, 6, 3] > 0
flags = rec[:, 19, 3].astype(int)
place = (flags >> 2) & 3
ok = has & (place != 3) & (pm[:, 0] >= 2)
idx = np.nonzero(ok)[0]
px, pz = pf[idx, 0], pf[idx, 1]
w = 1.0 + 0.6 * ((flags[idx] & 3) > 0) + 0.8 * ((flags[idx] & 16) > 0) + 0.8 * (place[idx] >= 1)
print('pieces with awnings', len(idx), 'of', len(pf))
poses = json.load(open(os.path.join(ROOT, 'tools/review/tour/poses.json')))
cand = []
for p in poses:
    dx, dz = px - p['x'], pz - p['z']
    d = np.hypot(dx, dz)
    brg = np.degrees(np.arctan2(dx, -dz)) % 360
    da = np.abs((brg - p['h'] + 180) % 360 - 180)
    m = (d > 8) & (d < 40) & (da < 32)
    if m.any():
        cand.append((float(w[m].sum()), p, int(m.sum())))
cand.sort(key=lambda c: -c[0])
pick = []
for s, p, k in cand:
    if all(math.hypot(p['x'] - q['x'], p['z'] - q['z']) > 60 for q in pick):
        pick.append(p); print('%-45s score %.1f pieces %d' % (p['id'], s, k))
    if len(pick) >= n_out:
        break
json.dump([{'id': p['id'], 'x': p['x'], 'z': p['z'], 'h': p['h'], 't': 90 + p.get('pitch', 0), 'fov': p.get('fov', 80)} for p in pick],
          open(out, 'w'), indent=0)
print('wrote', out)
