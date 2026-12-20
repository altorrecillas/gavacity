"""Road grading: the terrain grid under every carriageway follows the road, not the survey noise.

A road is smooth along its axis and level across it. The terrain grid is neither: outside the LiDAR the MDT is stored
in whole metres (a mountain road climbs in 1 m stairs: cars took off on Carretera de Begues), and inside it each 4 m
node is the mean of whatever lies around it (a street next to a bank or a wall gets bumps the street does not have).

grade() takes the road axes, reads the height along each one (the 0.5 m LiDAR where there is one, the grid
elsewhere), fits the smooth profile a road has (a smoothing spline over the whole network, so that streets agree at
their junctions) and writes it into the grid nodes under the carriageway, with the cross slope the street really
has where it was measured and level elsewhere, blending into the terrain at the sides (a cut on the uphill side and
a fill on the downhill one, as roads are built).
"""
import math
import numpy as np
from scipy import sparse
from scipy.sparse.linalg import spsolve
import vectors as V
import osm as osmmod

GRADED = {1, 2, 3, 4, 5, 6, 7, 8, 9, 11}     # carriageways, living and pedestrian streets, tracks (not paths or steps)
DS = 2.0               # spacing of the profile samples, m
# with LiDAR under the axis (fine) the profile is the measured one, smoothed below 16 m; elsewhere it comes from the
# grid and is smoothed below 60 m. A sample further than TOL from the smooth profile is pulled back to TOL from it.
LAMBDA = {True: 16.0, False: 60.0}
TOL = {True: 0.35, False: 1.0}
# A measured sample more than PIT away from the long profile of the road (the one smoothed below 60 m) is not road:
# the stream the street crosses on a culvert (the survey is bare earth: it shows the channel, 2 to 4 m deep and 10 m
# wide), or the deck of the bridge that passes over. It is left out, with PIT_PAD metres of road on each side, and the
# profile spans it.
PIT = 1.0
PIT_PAD = 4.0
# across: level to INNER beyond the carriageway edge and at least FULL from the axis, then back to the terrain over
# BLEND. FULL is what keeps the axis clean on a 4 m grid: a node 3.5 m from it still weighs 15 % at some point of the
# axis (a lane at the foot of a motorway embankment kept 25 cm bumps), one at 4.5 m no more than 4 %.
# Off the LiDAR the bank is 20 m wide, five cells: nobody measured its shape there, and a bank narrower than the grid
# (6 m was tried) leaves the cells along a road cut into a hillside twisted, one lit and the next in shade: a
# chequered band beside every mountain road, seen from afar (cells twisted more than 1 m off the LiDAR: 1533 before
# grading, 4844 with 6 m, 1197 with 14 m, 1062 with 20 m).
INNER = {True: 1.0, False: 2.0}
BLEND = {True: 3.0, False: 20.0}
FULL = 4.5
# beside a surveyed road the survey rules where it clearly says something else: a node in the blend whose LiDAR
# height is more than OTHER[1] from the road is another level (the channel under a bridge, the terrace below a
# street) and stays; closer than OTHER[0] it blends as the rest. (Not nearer: the nodes up to INNER are the corners of
# the cells under the carriageway, and left as surveyed they are the bumps this is here to remove: tried, 222 -> 275)
OTHER = (0.5, 1.5)
TILT_AT = 0.8          # the cross slope is measured between the points at this fraction of the half width
TILT_MAX = 0.07        # more than 7 % across is not a carriageway: a kerb or a bank under one of the two points
# Under a bridge the same holds at any distance, upwards: no road raises the ground the deck spans (a street along
# each bank of a stream filled the 10 m channel between them from both sides, and the bridge lost its deck)
DECK_SIDE = 2.5        # m of deck beyond half the road width (SIDE in src/world/bridges.js)


KEY = lambda x, z: (round(x * 10), round(z * 10))
GUARD = 12.0           # m left as surveyed at the end of a road that goes on as a bridge or into a tunnel


def axes(o):
    """([(coords, half width m)] of the roads to grade, {keys of the points of bridges and tunnels}, [the bridges]).
    A bridge is what src/world/bridges.js takes for one: flagged, or drawn on an upper layer. Its deck spans the
    terrain, which must keep the gap under it: the bridge is not graded, a road that ends where the bridge starts
    keeps its last GUARD metres as surveyed (the abutment), and no road is rounded off past a bridge point."""
    out = []; guard = set(); bridges = []
    for wid, t, ls in o.lines(lambda t: 'highway' in t and t['highway'] in V.RC and t.get('area') != 'yes'):
        cls = V.RC[t['highway']]
        layer = V._f(t.get('layer'), 0) or 0
        if t.get('bridge') not in (None, 'no') or t.get('tunnel') not in (None, 'no') or layer != 0:
            for ln in osmmod.lines_of(ls):
                guard.update(KEY(x, z) for x, z in np.asarray(ln.coords)[:, :2])
                if t.get('tunnel') in (None, 'no') and layer >= 0:
                    bridges.append((np.asarray(ln.coords, np.float64)[:, :2], V.road_width(cls, t, False)[0] / 2))
            continue
        if cls not in GRADED:
            continue
        w = V.road_width(cls, t, False)[0]
        for ln in osmmod.lines_of(ls):
            if ln.length >= 1.0:
                out.append((np.asarray(ln.coords, np.float64)[:, :2], w / 2))
    return out, guard, bridges


def _network(roads, guard):
    """Profile samples every DS along the axes; the OSM vertices are shared, so streets meet at their junctions.
    Returns the samples, the edges and which samples are points of a bridge or a tunnel."""
    ids = {}; X = []; Z = []; HW = []; E = []
    def node(x, z, hw, key=None):
        if key is not None and key in ids:
            i = ids[key]; HW[i] = max(HW[i], hw); return i
        i = len(X); X.append(x); Z.append(z); HW.append(hw)
        if key is not None:
            ids[key] = i
        return i
    for C, hw in roads:
        prev = node(C[0, 0], C[0, 1], hw, KEY(C[0, 0], C[0, 1]))
        for a, b in zip(C[:-1], C[1:]):
            L = math.hypot(b[0] - a[0], b[1] - a[1])
            if L < 0.05:
                continue
            n = max(1, int(math.ceil(L / DS)))
            for k in range(1, n + 1):
                p = a + (b - a) * (k / n)
                i = node(p[0], p[1], hw, KEY(b[0], b[1]) if k == n else None)
                if i != prev:
                    E.append((prev, i, hw))
                prev = i
    gnode = np.zeros(len(X), bool)
    for k, i in ids.items():
        if k in guard:
            gnode[i] = True
    return np.array(X), np.array(Z), np.array(HW), E, gnode


def _along(seed, E, X, Z, reach):
    """Distance along the roads from the seed samples, as far as `reach` (1e9 beyond)."""
    dist = np.where(seed, 0.0, 1e9)
    if E and seed.any():
        a = np.array([e[0] for e in E]); b = np.array([e[1] for e in E]); d = np.hypot(X[b] - X[a], Z[b] - Z[a])
        for _ in range(int(reach / 0.5) + 2):
            np.minimum.at(dist, b, dist[a] + d); np.minimum.at(dist, a, dist[b] + d)
    return dist


def _raw_profile(X, Z, HW, E, h, x0, z0, step, lid):
    """Height of each sample: the median of the LiDAR over five points across the carriageway, else the grid.
    Also whether it was measured (fine) and the measured cross slope as a gradient (gx, gz)."""
    from scipy import ndimage
    z = ndimage.map_coordinates(h, [(Z - z0) / step, (X - x0) / step], order=1, mode='nearest').astype(np.float64)
    fine = np.zeros(len(X), bool); gx = np.zeros(len(X)); gz = np.zeros(len(X))
    if lid is not None:
        # the road direction at each sample, from its edges
        tx = np.zeros(len(X)); tz = np.zeros(len(X))
        for a, b, hw in E:
            dx, dz = X[b] - X[a], Z[b] - Z[a]; l = math.hypot(dx, dz) or 1.0
            if tx[a] * dx + tz[a] * dz < 0: dx, dz = -dx, -dz
            tx[a] += dx / l; tz[a] += dz / l
            if tx[b] * dx + tz[b] * dz < 0: dx, dz = -dx, -dz
            tx[b] += dx / l; tz[b] += dz / l
        tl = np.hypot(tx, tz); tl[tl == 0] = 1.0; tx /= tl; tz /= tl
        S = []
        for along, across in ((0, 0), (0, 0.5), (0, -0.5), (1.0, 0), (-1.0, 0)):
            S.append(lid.terrain(X + tx * along + tz * across, Z + tz * along - tx * across))
        S = np.array(S)
        fine = np.isfinite(S).all(0)
        z[fine] = np.median(S[:, fine], 0)
        # the cross slope the street really has (TILT_AT of the half width to each side of the axis), as a gradient
        # in the plane: on the 50 000 points measured half the carriageways tilt 1.3 % or more and one in ten 3.7 %
        # (21 cm from kerb to kerb); none has a crown worth the name. Not at the junctions, where there is no "across"
        o = HW * TILT_AT
        zl = lid.terrain(X + tz * o, Z - tx * o); zr = lid.terrain(X - tz * o, Z + tx * o)
        c = np.where(fine & np.isfinite(zl) & np.isfinite(zr), (zl - zr) / np.maximum(2 * o, 0.5), 0.0)
        c = np.clip(c, -TILT_MAX, TILT_MAX)
        gx, gz = c * tz, -c * tx
    return z, fine, gx, gz


def _tilt(gx, gz, E, n, fine):
    """The cross slope smoothed along the roads (some 10 m); none at the junctions nor off the LiDAR."""
    a = np.array([e[0] for e in E]); b = np.array([e[1] for e in E])
    deg = np.bincount(a, minlength=n) + np.bincount(b, minlength=n)
    keep = fine & (deg == 2)
    gx = np.where(keep, gx, 0.0); gz = np.where(keep, gz, 0.0)
    for _ in range(12):
        for g in (gx, gz):
            g[:] = (g + (np.bincount(a, g[b], n) + np.bincount(b, g[a], n)) / np.maximum(deg, 1)) / 2
        gx[~keep] = 0.0; gz[~keep] = 0.0
    return gx, gz


def _smooth(z0, E, X, Z, fine, log=print):
    """Smoothing spline over the network: the least curved heights that stay close to the samples."""
    n = len(z0)
    a = np.array([e[0] for e in E]); b = np.array([e[1] for e in E])
    d = np.maximum(np.hypot(X[b] - X[a], Z[b] - Z[a]), 0.25)
    deg = np.bincount(a, minlength=n) + np.bincount(b, minlength=n)
    sd = np.bincount(a, d, n) + np.bincount(b, d, n)             # sum of the edge lengths at each sample
    # second derivative at sample i: (2 / sum d_ij) * sum_j (z_j - z_i) / d_ij; none at the dead ends
    k = np.where(deg >= 2, 2.0 / np.maximum(sd, 1e-6), 0.0)
    rows = np.concatenate([a, b, a, b]); cols = np.concatenate([b, a, a, b])
    vals = np.concatenate([k[a] / d, k[b] / d, -k[a] / d, -k[b] / d])
    Lm = sparse.csr_matrix((vals, (rows, cols)), shape=(n, n))
    LL = Lm.T @ Lm

    def fit(mu, tol, its):
        A = (sparse.diags(mu) + LL).tocsc()
        t = z0.copy(); z = z0
        for it in range(its):
            z = spsolve(A, mu * t)
            t = np.clip(z0, z - tol, z + tol)
        return z
    # the long profile of every road, and what is not road in the measured samples
    ref = fit(np.full(n, (2 * math.pi / LAMBDA[False]) ** 4), np.full(n, TOL[False]), 6)
    out = fine & (np.abs(z0 - ref) > PIT)
    pits = int(out.sum())
    out = _along(out, E, X, Z, PIT_PAD) <= PIT_PAD
    lam = np.where(fine, LAMBDA[True], LAMBDA[False]); mu = (2 * math.pi / lam) ** 4
    mu[out] *= 1e-6
    log('road grading: %d measured samples are not road (streams under the street, decks over it): %.0f m of profile spanned' % (pits, out.sum() * DS))
    return fit(mu, np.where(fine, TOL[True], TOL[False]), 4)


def grade(xs, zs, h, roads, guard=(), bridges=(), lid=None, log=print):
    """Returns the graded copy of the grid h[z, x] (float32)."""
    step = float(xs[1] - xs[0]); x0, z0 = float(xs[0]), float(zs[0]); NZ, NX = h.shape
    X, Z, HW, E, gnode = _network(roads, guard)
    zr, fine, gx, gz = _raw_profile(X, Z, HW, E, h, x0, z0, step, lid)
    gx, gz = _tilt(gx, gz, E, len(X), fine)
    zp = _smooth(zr, E, X, Z, fine, log)
    dev = np.abs(zp - zr)
    log('road grading: axes %d, %.1f km, samples %d (%.0f %% on lidar) · profile moved: median %.2f m, p95 %.2f, p99 %.2f, max %.2f'
        % (len(roads), len(E) * DS / 1000, len(X), 100 * fine.mean(), np.median(dev), np.percentile(dev, 95), np.percentile(dev, 99), dev.max()))
    deg = np.bincount([e[0] for e in E], minlength=len(X)) + np.bincount([e[1] for e in E], minlength=len(X))
    take = np.clip(_along(gnode & (deg == 1), E, X, Z, GUARD) / GUARD, 0, 1)     # the abutment: as surveyed
    cap = (deg >= 2) & ~gnode                                   # rounded off past its end: not at a dead end or a bridge
    hflat = h.astype(np.float64).ravel()
    under = np.zeros(NZ * NX, bool)                             # grid nodes under a bridge deck
    for C, hw in bridges:
        r = hw + DECK_SIDE
        for p, q in zip(C[:-1], C[1:]):
            i0 = max(0, int((min(p[0], q[0]) - r - x0) / step)); i1 = min(NX - 1, int((max(p[0], q[0]) + r - x0) / step) + 1)
            j0 = max(0, int((min(p[1], q[1]) - r - z0) / step)); j1 = min(NZ - 1, int((max(p[1], q[1]) + r - z0) / step) + 1)
            if i1 < i0 or j1 < j0:
                continue
            mx, mz = np.meshgrid(x0 + np.arange(i0, i1 + 1) * step, z0 + np.arange(j0, j1 + 1) * step)
            ux, uz = q[0] - p[0], q[1] - p[1]; l2 = ux * ux + uz * uz or 1.0
            t = np.clip(((mx - p[0]) * ux + (mz - p[1]) * uz) / l2, 0, 1)
            jj, ii = np.nonzero(np.hypot(mx - (p[0] + t * ux), mz - (p[1] + t * uz)) <= r)
            under[(jj + j0) * NX + ii + i0] = True
    # every road adds to every node it reaches, carriageway or bank, and the node takes the weighted mean. Writing
    # the carriageways last, over the banks of the other roads, was tried and is worse: where two roads run close
    # at different heights the step between them falls on the carriageway edge (off the LiDAR, bumps 39 -> 50 and
    # 0.8 -> 2.0 km of carriageway tilted more than 8 %)
    acc_w = np.zeros(NZ * NX); acc_h = np.zeros(NZ * NX); wmax = np.zeros(NZ * NX)
    EA = np.array([e[0] for e in E]); EB = np.array([e[1] for e in E]); EH = np.array([e[2] for e in E])
    for half in sorted(set(np.round(EH * 2) / 2)):             # by carriageway width: one stencil size per batch
        sel = np.nonzero(np.round(EH * 2) / 2 == half)[0]
        m = int(math.ceil((max(half + INNER[False], FULL) + BLEND[False] + DS) / step))
        oj, oi = np.mgrid[-m:m + 1, -m:m + 1]; oj = oj.ravel(); oi = oi.ravel()
        for c0 in range(0, len(sel), 20000):
            e = sel[c0:c0 + 20000]; a = EA[e]; b = EB[e]
            ax, az, bx, bz = X[a], Z[a], X[b], Z[b]
            ci = np.round(((ax + bx) / 2 - x0) / step).astype(int); cj = np.round(((az + bz) / 2 - z0) / step).astype(int)
            I = ci[:, None] + oi[None, :]; J = cj[:, None] + oj[None, :]
            ok = (I >= 0) & (I < NX) & (J >= 0) & (J < NZ)
            px = x0 + I * step; pz = z0 + J * step
            ux = (bx - ax)[:, None]; uz = (bz - az)[:, None]; l2 = ux * ux + uz * uz
            t = ((px - ax[:, None]) * ux + (pz - az[:, None]) * uz) / l2
            # past a dead end (the abutment of a bridge, the edge of the map) the road does not go on: no cap there
            ok &= (t >= 0) | cap[a][:, None]
            ok &= (t <= 1) | cap[b][:, None]
            t = np.clip(t, 0, 1)
            dd = np.hypot(px - (ax[:, None] + t * ux), pz - (az[:, None] + t * uz))
            f = (fine[a] & fine[b])[:, None]
            inner = np.maximum(EH[e][:, None] + np.where(f, INNER[True], INNER[False]), FULL)
            blend = np.where(f, BLEND[True], BLEND[False])
            q = np.clip(1 - (dd - inner) / blend, 0, 1)
            W = np.where(dd <= inner, 1.0, q * q * (3 - 2 * q))
            W = W * (take[a][:, None] + t * (take[b] - take[a])[:, None])
            zt = zp[a][:, None] + t * (zp[b] - zp[a])[:, None]
            # with the cross slope the street has, as far as INNER (beyond, what it has there)
            qx = ax[:, None] + t * ux; qz = az[:, None] + t * uz; k = np.minimum(1.0, inner / np.maximum(dd, 1e-6))
            zt = zt + ((gx[a][:, None] + t * (gx[b] - gx[a])[:, None]) * (px - qx) + (gz[a][:, None] + t * (gz[b] - gz[a])[:, None]) * (pz - qz)) * k
            # beside a surveyed carriageway, a node the survey puts on another level stays
            hn = hflat[np.clip(J, 0, NZ - 1) * NX + np.clip(I, 0, NX - 1)]
            other = np.clip((OTHER[1] - np.abs(zt - hn)) / (OTHER[1] - OTHER[0]), 0, 1)
            W = np.where(f & (dd > inner), W * other, W)
            W = np.where(under[np.clip(J, 0, NZ - 1) * NX + np.clip(I, 0, NX - 1)], W * np.clip((OTHER[1] - (zt - hn)) / (OTHER[1] - OTHER[0]), 0, 1), W)
            ws = (np.where(dd <= inner, 1.0 + (inner - dd) / inner, 1.0) * W) ** 4
            ok &= W > 0
            idx = (J * NX + I)[ok]
            np.add.at(acc_w, idx, ws[ok]); np.add.at(acc_h, idx, ws[ok] * zt[ok]); np.maximum.at(wmax, idx, W[ok])
    hit = acc_w > 0
    out = hflat.copy()
    out[hit] += wmax[hit] * (acc_h[hit] / acc_w[hit] - out[hit])
    dh = np.abs(out - h.ravel())[hit]
    log('road grading: grid nodes %d (%.1f %% of the grid) · moved: median %.2f m, p95 %.2f, p99 %.2f, max %.2f'
        % (int(hit.sum()), 100 * hit.mean(), np.median(dh), np.percentile(dh, 95), np.percentile(dh, 99), dh.max()))
    return out.reshape(NZ, NX).astype(np.float32)
