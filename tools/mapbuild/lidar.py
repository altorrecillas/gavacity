"""ICGC LiDAR AMB 2022 (25 cm, read at 50 cm) surface and terrain models, CC BY 4.0.

Grids: raw/lidar/dsm050.npy, dtm050.npy (+ .geo with 'E0 N0 res' of the top-left corner), EPSG:25831.
World frame: x = E - ORIGIN_E, z = ORIGIN_N - N (rows grow southward like z).
"""
import os
import numpy as np
from scipy import ndimage
from shapely import contains_xy
import geo


class Lidar:
    def __init__(self, raw):
        d = os.path.join(raw, 'lidar')
        self.dsm = np.load(os.path.join(d, 'dsm050.npy'), mmap_mode='r')
        self.dtm = np.load(os.path.join(d, 'dtm050.npy'), mmap_mode='r')
        E0, N0, res = map(float, open(os.path.join(d, 'dsm050.npy.geo')).read().split())
        self.res = res
        self.X0 = E0 - geo.ORIGIN_E          # world x of the left edge
        self.Z0 = geo.ORIGIN_N - N0          # world z of the top edge
        self.H, self.W = self.dsm.shape
        assert self.dtm.shape == self.dsm.shape

    def ij(self, x, z):
        return ((np.asarray(z) - self.Z0) / self.res).astype(int), ((np.asarray(x) - self.X0) / self.res).astype(int)

    def window(self, x0, z0, x1, z1, pad=0):
        """(ndsm, dsm, i0, j0) for the pixel window covering the world box."""
        j0 = max(0, int((z0 - self.Z0) / self.res) - pad); j1 = min(self.H, int((z1 - self.Z0) / self.res) + 1 + pad)
        i0 = max(0, int((x0 - self.X0) / self.res) - pad); i1 = min(self.W, int((x1 - self.X0) / self.res) + 1 + pad)
        if j1 <= j0 or i1 <= i0:
            return None
        dsm = np.asarray(self.dsm[j0:j1, i0:i1], np.float32)
        dtm = np.asarray(self.dtm[j0:j1, i0:i1], np.float32)
        nd = dsm - dtm
        return nd, dsm, j0, i0

    def covers(self, x, z):
        j, i = self.ij(x, z)
        return (j >= 0) & (j < self.H) & (i >= 0) & (i < self.W)

    def terrain(self, x, z):
        """Bilinear LiDAR DTM height (NaN outside)."""
        fj = (np.asarray(z, np.float64) - self.Z0) / self.res - 0.5
        fi = (np.asarray(x, np.float64) - self.X0) / self.res - 0.5
        ok = (fj >= 0) & (fj < self.H - 1) & (fi >= 0) & (fi < self.W - 1)
        out = np.full(fj.shape, np.nan, np.float32)
        if ok.any():
            j = fj[ok].astype(int); i = fi[ok].astype(int); tj = fj[ok] - j; ti = fi[ok] - i
            a = self.dtm[j, i]; b = self.dtm[j, i + 1]; c = self.dtm[j + 1, i]; d = self.dtm[j + 1, i + 1]
            out[ok] = (a * (1 - ti) + b * ti) * (1 - tj) + (c * (1 - ti) + d * ti) * tj
        return out


def measure_building(L, poly):
    """Height statistics of a footprint from the normalized DSM.

    Returns None when LiDAR does not cover it, else dict with
    h50 (roof slab / median), h08 (eave-ish), h97 (ridge / top), valid (fraction of samples > 1.5 m),
    slope (fraction of interior samples steeper than 14°), n (samples).
    """
    minx, minz, maxx, maxz = poly.bounds
    w = L.window(minx, minz, maxx, maxz, pad=1)
    if w is None:
        return None
    nd, dsm, j0, i0 = w
    jj, ii = np.mgrid[0:nd.shape[0], 0:nd.shape[1]]
    xs = L.X0 + (i0 + ii + 0.5) * L.res
    zs = L.Z0 + (j0 + jj + 0.5) * L.res
    er = 0.6 if poly.area > 40 else 0.3
    inner = poly.buffer(-er)
    if inner.is_empty or inner.area < 1.0:
        inner = poly
    m = contains_xy(inner, xs, zs)
    v = nd[m]
    v = v[np.isfinite(v)]
    if len(v) < 4:
        return None
    gy, gx = np.gradient(np.nan_to_num(dsm, nan=0.0), L.res)
    slope = np.hypot(gx, gy)[m]
    hv = v[v > 1.5]
    valid = len(hv) / len(v)
    if len(hv) < 3:
        return {'valid': valid, 'n': len(v)}
    # slope fraction only over roof samples (ignore edges into the street)
    steep = float(((slope > 0.25) & (slope < 2.5)).mean())
    out = {'h50': float(np.percentile(hv, 50)), 'h08': float(np.percentile(hv, 8)), 'h97': float(np.percentile(hv, 97)),
           'h25': float(np.percentile(hv, 25)), 'valid': valid, 'slope': steep, 'n': len(v), 'boxes': []}
    # rooftop structures on flat roofs: stair/lift housings, water tanks, machine rooms
    if steep < 0.45 and poly.area > 60:
        from shapely.geometry import MultiPoint
        h50 = out['h50']
        above = m & np.isfinite(nd) & (nd > h50 + 1.8) & (nd < h50 + 8.0)
        lab, n = ndimage.label(above)
        if n:
            for k, sl in enumerate(ndimage.find_objects(lab), 1):
                comp = lab[sl] == k
                cnt = int(comp.sum())
                area = cnt * L.res * L.res
                if area < 3.0 or area > 0.35 * poly.area:
                    continue
                vals = nd[sl][comp] - h50
                if float(np.std(vals)) > 0.7:
                    continue          # rough → tree crown over the roof, not a structure
                pj, pi_ = np.nonzero(comp)
                px = L.X0 + (i0 + sl[1].start + pi_ + 0.5) * L.res
                pz = L.Z0 + (j0 + sl[0].start + pj + 0.5) * L.res
                rect = MultiPoint(np.stack([px, pz], 1)).buffer(L.res * 0.5, cap_style=3).minimum_rotated_rectangle
                rect = rect.intersection(inner)
                if rect.is_empty or rect.geom_type != 'Polygon' or rect.area < 2.5 or area / rect.area < 0.55:
                    continue
                out['boxes'].append((rect, float(np.clip(np.percentile(vals, 80), 1.9, 5.5))))
    return out


def detect_trees(L, bmask_fn, ortho, log=print, tile=1000, overlap=40):
    """Tree tops from the canopy height model.

    bmask_fn(j0, i0, h, w) → bool mask of building footprints (buffered) for that pixel window.
    Returns float32 [n, 5]: x, z, crown radius, height, greenness (ExG of the ortho at the crown).
    """
    out = []
    H, W = L.H, L.W
    res = L.res
    for tj in range(0, H, tile):
        for ti in range(0, W, tile):
            j0, i0 = max(0, tj - overlap), max(0, ti - overlap)
            j1, i1 = min(H, tj + tile + overlap), min(W, ti + tile + overlap)
            dsm = np.asarray(L.dsm[j0:j1, i0:i1], np.float32)
            dtm = np.asarray(L.dtm[j0:j1, i0:i1], np.float32)
            chm = np.nan_to_num(dsm - dtm, nan=0.0)
            if (chm > 2.0).sum() < 20:
                continue
            bm = bmask_fn(j0, i0, j1 - j0, i1 - i0)
            chm[bm] = 0
            # pit-free CHM: pulses through gaps in the canopy leave holes at 0.5 m → grey closing (2.5 m)
            chm_raw = chm
            chm = ndimage.grey_closing(chm, size=(5, 5))
            chm[bm] = 0
            # roughness: canopies are rough, vehicles / shelters / walls are smooth
            m1 = ndimage.uniform_filter(chm_raw, 3); m2 = ndimage.uniform_filter(chm_raw * chm_raw, 3)
            rough = np.sqrt(np.maximum(m2 - m1 * m1, 0))
            # ortho greenness at 1 m, mapped to this window
            zz = L.Z0 + (np.arange(j0, j1) + 0.5) * res
            xx = L.X0 + (np.arange(i0, i1) + 0.5) * res
            oj = np.clip((zz - ortho.fz0).astype(int), 0, ortho.fine.shape[0] - 1)
            oi = np.clip((xx - ortho.fx0).astype(int), 0, ortho.fine.shape[1] - 1)
            rgb = ortho.fine[oj[:, None], oi[None, :]].astype(np.float32)
            exg = 2 * rgb[..., 1] - rgb[..., 0] - rgb[..., 2]
            exg_s = ndimage.uniform_filter(exg, 5)
            veg = (chm > 2.2) & ((rough > 0.35) | (exg_s > 6))
            veg = ndimage.binary_opening(veg, iterations=1)
            veg = ndimage.binary_closing(veg, iterations=1) & (chm > 1.5)
            if veg.sum() < 12:
                continue
            sm = ndimage.gaussian_filter(np.where(veg, chm, 0), 1.5)
            mx = (sm == ndimage.maximum_filter(sm, size=7)) & veg & (sm > 2.5)
            cj, ci = np.nonzero(mx)
            if len(cj) == 0:
                continue
            hts = sm[cj, ci]
            order = np.argsort(-hts)
            cj, ci, hts = cj[order], ci[order], hts[order]
            # non-maximum suppression with a crown-size dependent radius
            from scipy.spatial import cKDTree
            kd = cKDTree(np.stack([cj, ci], 1))
            keep = np.ones(len(cj), bool)
            for k in range(len(cj)):
                if not keep[k]:
                    continue
                rpx = np.clip(0.28 * hts[k] + 0.5, 1.5, 5.5) / res
                for q in kd.query_ball_point((cj[k], ci[k]), rpx):
                    if q > k:
                        keep[q] = False
            cj, ci, hts = cj[keep], ci[keep], hts[keep]
            # crowns: each vegetation pixel goes to its nearest tree top (Voronoi within the canopy mask),
            # limited to a reach that grows with tree height. (watershed_ift starves markers on CHM plateaus.)
            vj, vi = np.nonzero(veg)
            kd2 = cKDTree(np.stack([cj, ci], 1))
            reach = (0.45 * hts + 1.0) / res
            dist, near = kd2.query(np.stack([vj, vi], 1), distance_upper_bound=float(reach.max()) + 1)
            ok = np.isfinite(dist)
            near_ok = near[ok]
            ok_idx = np.nonzero(ok)[0][dist[ok] <= reach[near_ok]]
            owner = near[ok_idx]
            area = np.bincount(owner, minlength=len(cj)).astype(np.float32) * res * res
            gsum = np.bincount(owner, weights=exg_s[vj[ok_idx], vi[ok_idx]], minlength=len(cj))
            greens = gsum / np.maximum(area / (res * res), 1)
            for k in range(len(cj)):
                gj, gi = j0 + cj[k], i0 + ci[k]
                if not (tj <= gj < tj + tile and ti <= gi < ti + tile):
                    continue    # belongs to a neighbour tile's core
                r = float(np.sqrt(max(area[k], 1.0) / np.pi))
                out.append((L.X0 + (gi + 0.5) * res, L.Z0 + (gj + 0.5) * res, min(r, 9.0), float(hts[k]), float(greens[k])))
        log(f'  trees rows {tj}/{H}: {len(out)}')
    return np.array(out, np.float32).reshape(-1, 5)


def detect_low_veg(L, block_fn, ortho, hint_fn=None, log=print, tile=1000, overlap=16):
    """Hedges and bushes: 0.4-2.6 m tall, rough or green objects in the LiDAR surface.

    block_fn(j0, i0, h, w) → bool mask of pixels that are not vegetation (buildings, surveyed walls / fences).
    hint_fn(j0, i0, h, w) → bool mask near surveyed planters / gardens: there a compact smooth blob is still a bush.
    Cars (smooth, compact rectangles), shelters, kiosks and bins (smooth) are rejected per connected component;
    the fringe of tree crowns and building edges (next to anything taller) is dropped.
    Returns a bool array the size of the LiDAR grid.
    """
    from shapely.geometry import MultiPoint
    out = np.zeros((L.H, L.W), bool)
    res = L.res
    stat = {'hedge': 0, 'car-like': 0, 'smooth': 0, 'tiny': 0}
    for tj in range(0, L.H, tile):
        for ti in range(0, L.W, tile):
            j0, i0 = max(0, tj - overlap), max(0, ti - overlap)
            j1, i1 = min(L.H, tj + tile + overlap), min(L.W, ti + tile + overlap)
            nd = np.nan_to_num(np.asarray(L.dsm[j0:j1, i0:i1], np.float32) - np.asarray(L.dtm[j0:j1, i0:i1], np.float32))
            band = (nd > 0.4) & (nd < 2.6)
            if band.sum() < 8:
                continue
            band &= ~block_fn(j0, i0, j1 - j0, i1 - i0)
            band &= ~ndimage.binary_dilation(nd >= 2.6, iterations=1)
            band = ndimage.binary_opening(band, iterations=1)
            lab, n = ndimage.label(band)
            if not n:
                continue
            zz = L.Z0 + (np.arange(j0, j1) + 0.5) * res
            xx = L.X0 + (np.arange(i0, i1) + 0.5) * res
            oj = np.clip(((zz - ortho.fz0) / ortho.fres).astype(int), 0, ortho.fine.shape[0] - 1)
            oi = np.clip(((xx - ortho.fx0) / ortho.fres).astype(int), 0, ortho.fine.shape[1] - 1)
            rgb = ortho.fine[oj[:, None], oi[None, :]].astype(np.float32)
            exg = 2 * rgb[..., 1] - rgb[..., 0] - rgb[..., 2]
            m1 = ndimage.uniform_filter(nd, 3); m2 = ndimage.uniform_filter(nd * nd, 3)
            rough = np.sqrt(np.maximum(m2 - m1 * m1, 0))
            hint = hint_fn(j0, i0, j1 - j0, i1 - i0) if hint_fn is not None else np.zeros_like(band)
            keep = np.zeros(n + 1, bool)
            for k, sl in enumerate(ndimage.find_objects(lab), 1):
                comp = lab[sl] == k
                cnt = int(comp.sum())
                area = cnt * res * res
                if area < 1.0:
                    stat['tiny'] += 1; continue
                vals = nd[sl][comp]
                sd = float(np.std(vals)); rg = float(np.median(rough[sl][comp])); g = float(np.mean(exg[sl][comp]))
                hinted = float(hint[sl][comp].mean()) > 0.3
                if g > 12:
                    keep[k] = True; stat['hedge'] += 1; continue
                # vehicles (single or parked bumper to bumper), shelters, kiosks, bins
                pj, pi_ = np.nonzero(comp)
                Lc = Wc = 0.0
                if cnt >= 3:
                    rect = MultiPoint(np.stack([pi_, pj], 1) * res).minimum_rotated_rectangle
                    if rect.geom_type == 'Polygon':
                        co = np.array(rect.exterior.coords)[:4]
                        l1, l2 = np.hypot(*(co[1] - co[0])) + res, np.hypot(*(co[2] - co[1])) + res
                        Lc, Wc = max(l1, l2), min(l1, l2)
                med = float(np.median(vals))
                fill = area / max(Lc * Wc, 1e-3)
                single_car = 1.6 <= Wc <= 2.6 and 3.3 <= Lc <= 5.8 and fill > 0.5 and 1.2 <= med <= 1.9
                if hinted and not single_car:
                    keep[k] = True; stat['hedge'] += 1; continue
                if single_car or (1.3 <= Wc <= 2.8 and Lc >= 2.6 and fill > 0.45 and med > 1.0):
                    stat['car-like'] += 1; continue
                if rg < 0.07 and g < 6:
                    stat['smooth'] += 1; continue
                keep[k] = True; stat['hedge'] += 1
            m = keep[lab]
            cj0, ci0 = tj - j0, ti - i0
            out[tj:min(L.H, tj + tile), ti:min(L.W, ti + tile)] = m[cj0:cj0 + min(tile, L.H - tj), ci0:ci0 + min(tile, L.W - ti)]
        log(f'  low vegetation rows {tj}/{L.H}: {stat}')
    return out


def canopy_mask(L, x0, z0, nx, nz, step, thr=2.5):
    """Boolean (nz, nx) grid: cells covered by anything taller than thr (trees, also buildings) per the pit-free CHM."""
    out = np.zeros((nz, nx), bool)
    k = int(round(step / L.res))
    # LiDAR pixel window that maps to the requested grid
    for tj in range(0, L.H, 1000):
        j1 = min(L.H, tj + 1000)
        chm = np.nan_to_num(np.asarray(L.dsm[tj:j1], np.float32) - np.asarray(L.dtm[tj:j1], np.float32))
        chm = ndimage.grey_closing(chm, size=(5, 5))
        m = chm > thr
        hh = (m.shape[0] // k) * k; ww = (m.shape[1] // k) * k
        blk = m[:hh, :ww].reshape(hh // k, k, ww // k, k).any(axis=(1, 3))
        # place: block row r covers world z = L.Z0 + (tj + r*k) * res
        gz0 = L.Z0 + tj * L.res
        r0 = int(round((gz0 - z0) / step)); c0 = int(round((L.X0 - x0) / step))
        rs, cs = max(0, r0), max(0, c0)
        re, ce = min(nz, r0 + blk.shape[0]), min(nx, c0 + blk.shape[1])
        if rs < re and cs < ce:
            out[rs:re, cs:ce] |= blk[rs - r0:re - r0, cs - c0:ce - c0]
    return ndimage.binary_dilation(out, iterations=1)


def detect_vehicles(L, drive_mask_fn, log=print, tile=1000, overlap=24):
    """Parked vehicles in the 2022 LiDAR surface: smooth blobs 1.1–2.9 m tall on asphalt / parking.

    drive_mask_fn(j0, i0, h, w) → bool mask where vehicles may stand.
    Returns float32 [n, 5]: x, z, angle (rad, long axis, atan2(dz, dx)), length, height.
    """
    from shapely.geometry import MultiPoint
    out = []
    res = L.res
    for tj in range(0, L.H, tile):
        for ti in range(0, L.W, tile):
            j0, i0 = max(0, tj - overlap), max(0, ti - overlap)
            j1, i1 = min(L.H, tj + tile + overlap), min(L.W, ti + tile + overlap)
            dm = drive_mask_fn(j0, i0, j1 - j0, i1 - i0)
            if dm.sum() < 50:
                continue
            nd = np.nan_to_num(np.asarray(L.dsm[j0:j1, i0:i1], np.float32) - np.asarray(L.dtm[j0:j1, i0:i1], np.float32))
            dm = ndimage.binary_dilation(dm, iterations=3)          # parking lanes can lie outside the mapped carriageway
            m = (nd > 0.8) & (nd < 2.9) & dm
            # cut thin bridges between neighbouring cars / to walls
            m &= ndimage.binary_erosion(m, iterations=1) | ndimage.binary_dilation(ndimage.binary_erosion(m, iterations=1), iterations=1)
            lab, n = ndimage.label(m)
            if not n:
                continue
            for k, sl in enumerate(ndimage.find_objects(lab), 1):
                comp = lab[sl] == k
                cnt = int(comp.sum())
                area = cnt * res * res
                if area < 2.5 or area > 60:
                    continue
                vals = nd[sl][comp]
                if float(np.std(vals)) > 0.45:
                    continue                  # rough: hedge / tree / rubble
                pj, pi_ = np.nonzero(comp)
                gj = j0 + sl[0].start + pj; gi = i0 + sl[1].start + pi_
                cy, cx = gj.mean(), gi.mean()
                if not (tj <= cy < tj + tile and ti <= cx < ti + tile):
                    continue
                xs = L.X0 + (gi + 0.5) * res; zs = L.Z0 + (gj + 0.5) * res
                rect = MultiPoint(np.stack([xs, zs], 1)).minimum_rotated_rectangle
                co = np.array(rect.exterior.coords)[:4]
                e1, e2 = co[1] - co[0], co[2] - co[1]
                l1, l2 = np.hypot(*e1) + res * 1.6, np.hypot(*e2) + res * 1.6   # blob shrinks where the body curves down
                if l1 < l2:
                    e1, e2, l1, l2 = e2, e1, l2, l1
                Lc, Wc = l1, l2
                if not (1.1 <= Wc <= 2.7) or Lc < 2.6:
                    continue
                if area / (Lc * Wc) < 0.42:
                    continue
                ang = float(np.arctan2(e1[1], e1[0]))
                p10, p50, p85 = np.percentile(vals, [10, 50, 85])
                c = np.array(rect.centroid.coords[0])
                out.append((c[0], c[1], ang, Lc, Wc, p10, p50, p85, float(np.std(vals))))
        log(f'  vehicles rows {tj}/{L.H}: {len(out)}')
    return np.array(out, np.float32).reshape(-1, 9)


def split_blobs(blobs):
    """Blobs → (vehicles [n,5]: x, z, angle, length, height;  container rows [m,4]: x, z, angle, units).
    Side-loading bin rows have a flat top at ~1.6-1.9 m along their whole length; cars have low bonnets/boots."""
    veh, cont = [], []
    for x, z, ang, Lc, Wc, p10, p50, p85, sd in blobs:
        u = np.array([np.cos(ang), np.sin(ang)])
        if p10 > 1.25 and sd < 0.2 and 1.4 < p50 < 1.98 and Wc <= 2.7 and Lc < 14:
            cont.append((x, z, ang, max(1, int(round(Lc / 1.95)))))
            continue
        # a row of cars parked bumper to bumper merges into one blob: split it
        nveh = max(1, int(round(Lc / 4.6))) if Lc > 6.2 else 1
        seg = Lc / nveh
        for q in range(nveh):
            off = (q + 0.5) * seg - Lc / 2
            veh.append((x + u[0] * off, z + u[1] * off, ang, min(seg - 0.5, 5.4) if nveh > 1 else min(Lc, 6.0), p85))
    return np.array(veh, np.float32).reshape(-1, 5), np.array(cont, np.float32).reshape(-1, 4)


def measure_carriageway(L, line, maxhalf, step=4.0, blocked=None):
    """Curb positions across a street from the LiDAR DTM.

    Profiles every `step` m perpendicular to `line`; on each side the first rise of 7.5-28 cm over 0.75 m
    followed by flat ground is the curb. `blocked(x, z)` → bool array marks building blocks (profile stops there).
    Returns (s, a, b): stations along the line, left / right curb distances (NaN where not found).
    """
    n = max(2, int(line.length / step) + 1)
    s = np.linspace(min(1.5, line.length / 2), max(line.length - 1.5, line.length / 2), n)
    P = np.array([line.interpolate(v).coords[0] for v in s])
    A = np.array([line.interpolate(max(0.0, v - 1.0)).coords[0] for v in s])
    B = np.array([line.interpolate(min(line.length, v + 1.0)).coords[0] for v in s])
    t = B - A
    t /= np.maximum(np.hypot(t[:, 0], t[:, 1]), 1e-6)[:, None]
    nrm = np.stack([-t[:, 1], t[:, 0]], 1)               # left normal
    d = np.arange(1.5, maxhalf + 2.0, 0.25)
    res = []
    for sgn in (1.0, -1.0):
        X = P[:, 0:1] + sgn * nrm[:, 0:1] * d[None]
        Z = P[:, 1:2] + sgn * nrm[:, 1:2] * d[None]
        H = L.terrain(X, Z)
        stop = np.full(n, len(d), int)
        if blocked is not None:
            bm = blocked(X, Z)
            hit = bm.any(1)
            stop[hit] = bm[hit].argmax(1)
        out = np.full(n, np.nan, np.float32)
        # rise over 1 m: the 0.5 m DTM (and the ground interpolated under parked cars) smears a 12-15 cm curb
        rise = np.full(H.shape, np.nan, np.float32)
        rise[:, :-4] = H[:, 4:] - H[:, :-4]
        for k in range(n):
            stopk = min(int(stop[k]), len(d) - 1)
            found = False
            for q in range(4, max(4, stopk - 3)):
                r = rise[k, q]
                if abs(r) > 0.45:
                    # retaining wall / embankment edge: the carriageway ends here, without a sidewalk
                    out[k] = d[q] + 0.2; found = True
                    break
                if not (0.055 <= r <= 0.32):
                    continue
                if r < rise[k, q - 1] or r < rise[k, q + 1] or r < rise[k, q + 2] - 0.005:
                    continue                                  # take the steepest part of the step
                if H[k, q] - H[k, q - 4] > 0.05:              # the metre before is not already climbing
                    continue
                qa = min(q + 10, stopk - 1); qb = min(q + 5, qa)
                if qa - qb >= 2 and abs(H[k, qa] - H[k, qb]) > 0.12:
                    continue                                  # sidewalk beyond is flat-ish (up to the facade)
                out[k] = d[q] + 0.5; found = True
                break
            if not found and stop[k] < len(d):
                out[k] = max(d[stop[k]] - 1.1, 1.6)          # no curb seen before the facade: narrow sidewalk
        res.append(out)
    return s, res[0], res[1]


def clean_profile(v, win=5, tol=1.0, min_valid=0.25):
    """Rolling-median outlier removal + gap interpolation; None when too few measurements."""
    ok = ~np.isnan(v)
    if ok.mean() < min_valid or ok.sum() < 3:
        return None
    n = len(v)
    med = np.array([np.nanmedian(v[max(0, i - win // 2):i + win // 2 + 1]) if np.isfinite(v[max(0, i - win // 2):i + win // 2 + 1]).any() else np.nan
                    for i in range(n)])
    bad = ok & (np.abs(v - med) > tol)
    w = v.copy(); w[bad] = np.nan
    ok = ~np.isnan(w)
    if ok.sum() < 2:
        return None
    idx = np.arange(n)
    w = np.interp(idx, idx[ok], w[ok])
    # light smoothing along the street
    k = np.array([1, 2, 3, 2, 1], np.float32); k /= k.sum()
    pad = np.pad(w, 2, mode='edge')
    return np.convolve(pad, k, mode='valid')
