"""Road markings the orthophoto could not show, added to the measured ones (omarks.bin.gz).

The game paints only the markings measured on the 2020 10 cm orthophoto (marks.py) wherever that photo exists; the
rule-based lines are then off. Two kinds of paint are mostly invisible from above and get filled in here:
  * parking-lane lines (marks.bin.gz 'parking' / 'edge' lines, from the rows of parked cars the LiDAR saw and the
    AMB planted medians): parked cars and their shadows hide them on the photo. Only the stretches with no measured
    stroke alongside (within 0.7 m, parallel) are added, so nothing is doubled.
  * yellow kerb lines (no parking / no stopping): on the kerb itself, 10-15 cm wide, under the cars' shadows; from
    OpenStreetMap parking tags (parking:condition / parking:*:restriction no_stopping / no_parking, parking:lane
    no_*, and parking:*=no where the carriageway is wide enough to park, ODbL), drawn along the real kerb (walk out
    of the asphalt from the street axis), broken at side streets, crossings and where a yellow line was measured.
Writes omarks.bin.gz = the detection (kept as omarks.det.bin.gz) + these strokes (colour code: white 0.25, yellow
1.3: colour + half the freshness)."""
import os, math, shutil, collections
import numpy as np
from scipy.spatial import cKDTree
from shapely.geometry import Point
from shapely.prepared import prep

SIDES = ('left', 'right')
NO = ('no_stopping', 'no_parking', 'no_standing', 'fire_lane')


def _no_parking(t, side):
    """'strict' (signed restriction), 'no' (no parking lane), or None for one side of a way."""
    for s in (side, 'both'):
        for k in (f'parking:condition:{s}', f'parking:{s}:restriction', f'parking:lane:{s}'):
            if t.get(k) in NO:
                return 'strict'
        if t.get(f'parking:lane:{s}') == 'no' or t.get(f'parking:{s}') == 'no':
            return 'no'
    if t.get('parking:lane') in ('no_parking', 'no_stopping'):
        return 'strict'
    return None


def _samples(S, step=0.5):
    """Points and unit directions every `step` m along strokes (x0, z0, x1, z1, w, c)."""
    P, D, Y = [], [], []
    for x0, z0, x1, z1, w, c in S:
        L = math.hypot(x1 - x0, z1 - z0)
        if L < 0.05:
            continue
        n = max(1, int(L / step))
        u = ((x1 - x0) / L, (z1 - z0) / L)
        for k in range(n + 1):
            P.append((x0 + (x1 - x0) * k / n, z0 + (z1 - z0) * k / n)); D.append(u); Y.append(c >= 1.0)
    return np.array(P).reshape(-1, 2), np.array(D).reshape(-1, 2), np.array(Y, bool)


def fill(outdir, G, O, crossings, log=print):
    import pack
    det_p, out_p = os.path.join(outdir, 'omarks.det.bin.gz'), os.path.join(outdir, 'omarks.bin.gz')
    if not os.path.exists(det_p):
        shutil.copyfile(out_p, det_p)
    det = pack.load(det_p)
    S = det['arrays']['strokes'].reshape(-1, 6).astype(np.float64)
    P, D, Yl = _samples(S)
    kd = cKDTree(P)

    def covered(x, z, ux, uz, r=0.7, yellow=None):
        for i in kd.query_ball_point([x, z], r):
            if abs(D[i, 0] * ux + D[i, 1] * uz) > 0.85 and (yellow is None or Yl[i] == yellow):
                return True
        return False

    new = []
    stat = collections.Counter()

    def emit_runs(pts, keep, width, code, min_len, tag):
        """Strokes over the runs of kept consecutive points (each pair a stroke) at least min_len long."""
        run = []
        for p, k in zip(pts, keep):
            if k:
                run.append(p)
                continue
            flush(run, width, code, min_len, tag); run = []
        flush(run, width, code, min_len, tag)

    def flush(run, width, code, min_len, tag):
        if len(run) < 2:
            return
        L = sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(run, run[1:]))
        if L < min_len:
            return
        # straight pieces: start a new stroke when the direction turns by more than ~4 degrees
        a = run[0]; prev = None
        for i in range(1, len(run)):
            b = run[i]
            u = (b[0] - a[0], b[1] - a[1])
            if prev is not None:
                c = run[i - 1]
                v = (b[0] - c[0], b[1] - c[1])
                lu, lv = math.hypot(*u) or 1, math.hypot(*v) or 1
                if (u[0] * v[0] + u[1] * v[1]) / (lu * lv) < 0.9976 or lu > 12:
                    new.append((a[0], a[1], c[0], c[1], width, code)); a = c
            prev = b
        new.append((a[0], a[1], run[-1][0], run[-1][1], width, code))
        stat[tag + ' m'] += int(L)

    # ---- parking-lane / median edge lines (LiDAR, AMB) where the photo showed none ----
    MK = pack.load(os.path.join(outdir, 'marks.bin.gz'))
    mp = MK['arrays']['pts'].reshape(-1, 2).astype(np.float64)
    for s0, n, ty in MK['arrays']['lines'].reshape(-1, 3):
        q = mp[int(s0):int(s0) + int(n)]
        pts, keep = [], []
        for a, b in zip(q, q[1:]):
            L = math.hypot(*(b - a))
            if L < 0.01:
                continue
            u = (b - a) / L
            m = max(1, int(L / 0.5))
            for k in range(m):
                p = a + (b - a) * k / m
                pts.append((p[0], p[1])); keep.append(not covered(p[0], p[1], u[0], u[1]))
        if len(q):
            pts.append((q[-1][0], q[-1][1])); keep.append(keep[-1] if keep else False)
        emit_runs(pts, keep, 0.12, 0.25, 4.0, 'parking line')

    # ---- yellow kerb lines from OSM parking restrictions ----
    asph = prep(G['asphalt'])
    inside = lambda x, z: asph.contains(Point(x, z))
    C = np.asarray(crossings, np.float64).reshape(-1, 6)
    ckd = cKDTree(C[:, :2]) if len(C) else None
    motor = {'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'primary_link',
             'secondary_link', 'tertiary_link', 'trunk', 'trunk_link'}
    n2c = collections.Counter()
    for wid, w in O.ways.items():
        if w.get('tags', {}).get('highway') in motor:
            for nd in w['nodes']:
                n2c[nd] += 1
    for wid, w in O.ways.items():
        t = w.get('tags', {})
        if t.get('highway') not in motor:
            continue
        sides = [(s, _no_parking(t, s)) for s in SIDES]
        if not any(v for s, v in sides):
            continue
        ns = [nd for nd in w['nodes'] if nd in O.node_xy]
        xy = np.array([O.node_xy[nd] for nd in ns])
        if len(xy) < 2:
            continue
        junction = [n2c[nd] >= 2 for nd in ns]
        for side, kind in sides:
            if not kind:
                continue
            sgn = 1.0 if side == 'right' else -1.0
            pts, keep, last = [], [], None
            for k in range(len(xy) - 1):
                a, b = xy[k], xy[k + 1]
                L = math.hypot(*(b - a))
                if L < 0.5:
                    continue
                u = (b - a) / L
                nrm = np.array([-u[1], u[0]]) * sgn          # right of travel along the way's node order
                m = max(1, int(L / 1.0))
                for i in range(m):
                    s_ = L * i / m
                    p = a + u * s_
                    # leave the corners: 6 m from a node shared with another street
                    if (junction[k] and s_ < 6.0) or (junction[k + 1] and L - s_ < 6.0) or not inside(*p):
                        pts.append(None); keep.append(False); last = None
                        continue
                    kerb = None
                    for dd in np.arange(0.5, 12.0, 0.2):
                        if not inside(p[0] + nrm[0] * dd, p[1] + nrm[1] * dd):
                            kerb = dd
                            break
                    ok = kerb is not None and (last is None or abs(kerb - last) < 0.8)
                    if ok and kind == 'no':
                        # 'no parking lane' alone: paint only where a car could stand (carriageway >= 5.5 m)
                        other = None
                        for dd in np.arange(0.5, 12.0, 0.2):
                            if not inside(p[0] - nrm[0] * dd, p[1] - nrm[1] * dd):
                                other = dd
                                break
                        ok = other is not None and kerb + other >= 5.5
                    q = (p[0] + nrm[0] * (kerb - 0.1), p[1] + nrm[1] * (kerb - 0.1)) if kerb is not None else None
                    if ok and ckd is not None and ckd.query_ball_point(q, 3.5):
                        ok = False                                   # broken at zebra crossings
                    if ok and covered(q[0], q[1], u[0], u[1], 0.5, True):
                        ok = False                                   # a yellow line was measured there
                    pts.append(q); keep.append(ok); last = kerb if kerb is not None else None
            # runs of consecutive kept points (None breaks them)
            run_p, run_k = [], []
            for p, k_ in zip(pts, keep):
                run_p.append(p if p is not None else (0.0, 0.0)); run_k.append(k_ and p is not None)
            emit_runs(run_p, run_k, 0.13, 1.3, 5.0, 'yellow kerb ' + kind)
    out = np.concatenate([S, np.array(new, np.float64).reshape(-1, 6)]).astype(np.float32)
    meta = dict(det['meta'])
    meta['source'] = meta.get('source', '') + '; parking-lane lines (LiDAR AMB 2022, CC BY 4.0) and yellow kerb lines (OpenStreetMap parking tags, ODbL) where the photo shows none (tools/mapbuild/markfill.py)'
    pack.write(out_p, {'strokes': out.ravel(), 'tris': det['arrays']['tris'], 'tcol': det['arrays']['tcol'], 'skipx': det['arrays']['skipx']}, meta)
    log('markfill', dict(stat), 'strokes', len(S), '->', len(out))
