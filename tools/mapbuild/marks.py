"""Road markings measured on the ICGC 10 cm orthophoto (tools/mapbuild/orto10.py), CC BY 4.0.

Per 100 m tile, on the carriageway only:
  * the asphalt background is the 60th percentile of the asphalt brightness in a 3.3 m window, so paint is what is
    clearly brighter than the surrounding asphalt (and, in shadow, brighter by ratio);
  * vehicles (compact blobs of non-asphalt colour 1.3 m wide or more) and anything bright and wider than 0.8 m are
    removed, with a 0.2 m rim, so white car roofs do not turn into paint;
  * each painted component is fitted: a straight band becomes a stroke (two end points and a width), a long curved
    line is split until its pieces are straight, and what is left (arrows, letters, bicycles, triangles) becomes a
    smoothed polygon, triangulated.
Strokes that continue each other across tile borders are merged afterwards. Painted lines hidden under vehicles or
tree crowns are bridged when both sides are long lines and the gap is not visible asphalt.

Output <map>/omarks.bin.gz: strokes (x0, z0, x1, z1, width, colour) and triangles (x, z per vertex) with a colour per
triangle; colour 0 white, 1 yellow.
"""
import os, sys, math, functools, collections
import numpy as np
from scipy import ndimage as ndi
from PIL import Image, ImageDraw, ImageFile

ImageFile.LOAD_TRUNCATED_IMAGES = True
TILE, PX, RES, PAD = 100, 1000, 0.1, 60
OCC_RES = 0.2                       # occlusion mask resolution (m)
DEBUG = {}
DEBUG_ON = False
HUG_FILTER = True


def disk(r):
    a = np.arange(-r, r + 1) ** 2
    return np.add.outer(a, a) <= r * r


class Tiles:
    def __init__(self, raw):
        self.d = os.path.join(raw, 'orto10')
        self.have = {tuple(map(int, f[:-4].split('_'))) for f in os.listdir(self.d) if f.endswith('.jpg')}

    @functools.lru_cache(maxsize=24)
    def get(self, i, j):
        if (i, j) not in self.have:
            return None
        im = Image.open(os.path.join(self.d, f'{i}_{j}.jpg')).convert('RGB')
        if im.size != (PX, PX):
            im = im.resize((PX, PX), Image.BILINEAR)
        return np.asarray(im)

    def padded(self, i, j):
        N = PX + 2 * PAD
        out = np.zeros((N, N, 3), np.uint8)
        ok = np.zeros((N, N), bool)
        for dj in (-1, 0, 1):
            for di in (-1, 0, 1):
                t = self.get(i + di, j + dj)
                if t is None:
                    continue
                # destination window in the padded image
                x0, x1 = PAD + di * PX, PAD + di * PX + PX
                y0, y1 = PAD + dj * PX, PAD + dj * PX + PX
                cx0, cy0 = max(0, x0), max(0, y0)
                cx1, cy1 = min(N, x1), min(N, y1)
                if cx0 >= cx1 or cy0 >= cy1:
                    continue
                out[cy0:cy1, cx0:cx1] = t[cy0 - y0:cy1 - y0, cx0 - x0:cx1 - x0]
                ok[cy0:cy1, cx0:cx1] = True
        return out, ok


def raster_polys(geom, x0, z0, N, res):
    """Rasterise a (Multi)Polygon onto an N x N grid with origin (x0, z0) (pixel centres at +res/2)."""
    mk = Image.new('L', (N, N), 0)
    d = ImageDraw.Draw(mk)
    gs = [geom] if geom.geom_type == 'Polygon' else [g for g in getattr(geom, 'geoms', []) if g.geom_type == 'Polygon']
    tr = lambda cs: [((x - x0) / res - 0.5, (z - z0) / res - 0.5) for x, z in cs]
    for p in gs:
        if p.is_empty:
            continue
        d.polygon(tr(p.exterior.coords), fill=255)
        for r in p.interiors:
            d.polygon(tr(r.coords), fill=0)
    return np.asarray(mk) > 0


def detect(a, ok, asph, curbzone=None):
    """Paint masks (white, yellow), vehicles mask and occlusion mask on a padded tile."""
    af = a.astype(np.float32)
    L = af.mean(2)
    mx, mn = af.max(2), af.min(2)
    sat = (mx - mn) / np.maximum(mx, 1)
    asph = asph & ok
    if asph.sum() < 50:
        return None
    # asphalt background, separately in sun and in shadow (sunlit asphalt beside a building shadow is not paint):
    # the illumination class of a place comes from its 1.5 m median brightness against the sunlit level (75th
    # percentile in 11 m); the background is the mean of the ordinary asphalt of the same class in a 6 m window,
    # leaving out what is clearly brighter, so dense paint (zebra crossings) does not raise it
    am = asph[::3, ::3]
    small = np.where(am, L[::3, ::3], np.nan)
    med = np.nanmedian(small) if np.isfinite(small).any() else 120.0
    small = np.where(np.isnan(small), med, small)
    sun_lvl = ndi.percentile_filter(small[::2, ::2], 75, size=19)
    sun_lvl = np.kron(sun_lvl, np.ones((2, 2), np.float32))[:small.shape[0], :small.shape[1]]
    ctxL = ndi.median_filter(small, 5)
    sunny = ctxL >= 0.72 * sun_lvl
    bgs = np.empty_like(small)
    for cls in (sunny, ~sunny):
        m0 = (am & cls).astype(np.float32)
        den0 = ndi.uniform_filter(m0, 21)
        b1 = np.where(den0 > 0.02, ndi.uniform_filter(small * m0, 21) / np.maximum(den0, 1e-3), med)
        m1 = m0 * (small < b1 + 20)
        num, den = ndi.uniform_filter(small * m1, 21), ndi.uniform_filter(m1, 21)
        b2 = np.where(den > 0.03, num / np.maximum(den, 1e-3), b1)
        bgs[cls] = b2[cls]
    # a lighter surface inside the carriageway (gore areas, concrete bus bays, newer patches) is its own background:
    # the 30th percentile in 2.7 m follows it, while lines, zebra stripes and chevrons cover less than half of
    # such a window and do not move it
    loc = ndi.percentile_filter(small, 30, size=9)
    bgs = np.maximum(bgs, loc)
    bg = np.kron(bgs, np.ones((3, 3), np.float32))[:L.shape[0], :L.shape[1]]
    th = L - bg
    ratio = L / np.maximum(bg, 1)
    # hysteresis: weak paint pixels kept when connected to a few clearly painted ones (faded lines on pale asphalt)
    strong = (((th > 35) & (L > 140)) | ((ratio > 1.45) & (th > 22))) & (sat < 0.25)
    weak = (th > 20) & (ratio > 1.1) & (sat < 0.27)
    lab_, n_ = ndi.label(weak, structure=np.ones((3, 3)))
    if n_:
        cnt = np.bincount(lab_[strong], minlength=n_ + 1)
        okc = cnt >= 3
        okc[0] = False
        white = okc[lab_]
    else:
        white = weak & False
    yellow = (th > 16) & (af[..., 0] > af[..., 2] + 35) & (af[..., 1] > af[..., 2] + 20) & (af[..., 0] > 110)
    # vehicles: compact blobs of non-asphalt colour, 1.3 m wide or more, 2.5-45 m2
    nonasph = ((np.abs(th) > 28) | (sat > 0.22)) & ok
    nonasph = ndi.binary_closing(nonasph, structure=disk(3))
    veh = ndi.binary_opening(nonasph, structure=disk(4))
    lab, n = ndi.label(veh)
    if n:
        sz = ndi.sum(veh, lab, np.arange(1, n + 1)) * RES * RES
        sl = ndi.find_objects(lab)
        keep = np.zeros(n + 1, bool)
        for k, s_ in enumerate(sl):
            h_, w_ = (s_[0].stop - s_[0].start) * RES, (s_[1].stop - s_[1].start) * RES
            # a vehicle touches the carriageway and is not a long coloured surface; it is strongly unlike asphalt
            # (white body, dark glass and paint, or a saturated colour), which dappled tree shadow is not
            if not (2.5 <= sz[k] <= 45 and math.hypot(h_, w_) <= 16 and asph[s_].any()):
                continue
            m = lab[s_] == k + 1
            thm, Lm, sm = th[s_][m], L[s_][m], sat[s_][m]
            # a vehicle always has dark parts (glass, tyres, its shadow) or a saturated body colour; a blob that
            # is only bright is a painted area (chevrons, filled island), not a vehicle
            keep[k + 1] = (np.mean(sm) > 0.25 or np.mean(Lm < 70) > 0.2
                           or (np.mean(thm < -30) > 0.1 and (np.mean(np.abs(thm)) > 55 or np.mean(thm > 40) > 0.3)))
        veh = keep[lab]
    DEBUG['veh'] = veh
    paint = (white | yellow) & asph
    if curbzone is not None:
        paint &= ~(curbzone & ~yellow)              # yellow no-parking paint is on the curb itself
    DEBUG['cand'] = (white | yellow); DEBUG['asph'] = asph
    # wide bright things on a vehicle (white roofs and bonnets): measured on the clearly bright pixels only, so the
    # blur between the stripes of a zebra crossing does not make it one wide blob; a wide painted area (arrow
    # head, chevron, filled island) touches no vehicle and stays
    wide = ndi.binary_opening((strong | yellow) & asph, structure=disk(4))
    if wide.any():
        # a wide bright piece belongs to a vehicle (or is a light patch) when it touches one, is mostly broader
        # than 1.5 m (chevrons, arrow heads and wide lines are narrower, but for a solid gore nose) or has dark things (glass,
        # tyres, shadow) within 1 m: parked rows merged with the pavement are no vehicle blob, but each white
        # car still has its windows and its shadow next to the bright body; paint lies in the open
        labw, nw = ndi.label(wide)
        idw = np.arange(1, nw + 1)
        onveh = np.bincount(labw[ndi.binary_dilation(veh, iterations=3) & wide], minlength=nw + 1) > 0
        area = np.bincount(labw.ravel(), minlength=nw + 1) * RES * RES
        near = ndi.grey_dilation(labw, footprint=disk(10))
        ring = (near > 0) & (labw == 0) & ok
        dark = ring & ((ratio < 0.6) | (L < 60))
        rtot = np.bincount(near[ring], minlength=nw + 1)
        rdark = np.bincount(near[dark], minlength=nw + 1)
        dk = rdark / np.maximum(rtot, 1)
        bro = ndi.binary_opening(wide, structure=disk(7))
        broad = np.bincount(labw[bro], minlength=nw + 1) > 0.5 * np.bincount(labw.ravel(), minlength=nw + 1)
        if DEBUG_ON:
            DEBUG['broad'] = bro
        car = onveh | broad | (dk > 0.06) | ((dk > 0.02) & (area > 1.0))
        car[0] = False
        DEBUG['wide_paint'] = wide & ~car[labw]
        if DEBUG_ON:
            DEBUG['wide_car'] = wide & car[labw]
            DEBUG['wide_why'] = [(int(k), bool(onveh[k]), round(float(area[k]), 2), round(float(dk[k]), 3), bool(broad[k]))
                                 for k in range(1, nw + 1)]
        wide = car[labw]
    paint &= ~ndi.binary_dilation(wide, iterations=2)
    # paint lies on asphalt: a bright piece whose surroundings are not asphalt is a glint on a vehicle
    asphlike = (np.abs(th) < 22) & (sat < 0.2)
    lab_, n_ = ndi.label(paint, structure=np.ones((3, 3)))
    if n_:
        near = ndi.binary_dilation(paint, iterations=3) & ~ndi.binary_dilation(paint, iterations=1)
        # give each ring pixel the label of the nearest paint piece
        idx = ndi.distance_transform_edt(lab_ == 0, return_distances=False, return_indices=True)
        rl = lab_[idx[0], idx[1]]
        tot = np.bincount(rl[near], minlength=n_ + 1)
        good = np.bincount(rl[near & asphlike], minlength=n_ + 1)
        frac = good / np.maximum(tot, 1)
        okp = frac >= 0.45
        okp[0] = False
        paint = okp[lab_]
        ctx = frac[lab_].astype(np.float32)
    else:
        ctx = np.zeros(paint.shape, np.float32)
    # a narrow bright streak along the flank of a parked car (sunlit side, sill, reflection on the asphalt) is no line:
    # white pieces lying almost entirely within 0.6 m of a vehicle go; a parking-lane line also runs beside the
    # cars, but it shows in the gaps between them, so its pieces reach out into the open
    # cars against the curb merge with the light pavement into one huge blob above, so they are found again
    # on the carriageway alone: car-sized blobs with dark parts (glass, tyres, shadow) or a saturated body,
    # and not mostly bright (zebra stripes and filled islands are bright and have neither)
    na2 = ndi.binary_closing(((np.abs(th) > 28) | (sat > 0.22)) & ok & asph, structure=disk(3))
    v2 = ndi.binary_opening(na2, structure=disk(4))
    lab3, n3 = ndi.label(v2)
    carv = np.zeros_like(v2)
    if n3:
        keep3 = np.zeros(n3 + 1, bool)
        for k, s_ in enumerate(ndi.find_objects(lab3)):
            m = lab3[s_] == k + 1
            ar = m.sum() * RES * RES
            h_, w_ = (s_[0].stop - s_[0].start) * RES, (s_[1].stop - s_[1].start) * RES
            if ar < 2.5:
                continue
            Lm, sm, thm = L[s_][m], sat[s_][m], th[s_][m]
            dark, bright = np.mean(Lm < 70), np.mean(thm > 40)
            if ar <= 30 and math.hypot(h_, w_) <= 8:
                keep3[k + 1] = (np.mean(sm > 0.3) > 0.35 or dark > 0.12) and bright < 0.6
                continue
            # a row of cars parked bumper to bumper is one long blob as wide as a car (parallel) or as long as one
            # (battery); it has windows and gaps (dark) and is no painted area (zebra stripes stay paint here)
            rr, cc = np.nonzero(m)
            if len(rr) > 60000:
                continue
            C = np.cov(np.vstack([cc, rr]).astype(np.float32))
            ev, evec = np.linalg.eigh(C)
            u = cc * evec[0, 1] + rr * evec[1, 1]; q = -cc * evec[1, 1] + rr * evec[0, 1]
            Lb = (u.max() - u.min() + 1) * RES
            Wb = (np.percentile(q, 97) - np.percentile(q, 3) + 1) * RES
            lit = Lm >= 70                                 # the car bodies, without their shadow beside them
            Wn = (np.percentile(q[lit], 95) - np.percentile(q[lit], 5) + 1) * RES if lit.sum() > 50 else Wb
            fill = ar / max(Lb * Wb, 1e-3)
            row = Lb <= 90 and fill > 0.5 and ((1.3 <= Wn <= 2.8 and Lb >= 6) or (3.6 <= Wn <= 5.6 and Lb >= 5))
            keep3[k + 1] = row and 0.08 < dark < 0.55 and bright < 0.6 and np.mean(paint[s_][m]) < 0.25
            if DEBUG_ON:
                DEBUG.setdefault('rows', []).append((int(np.mean(cc)), int(np.mean(rr)), round(Lb, 1), round(Wb, 1), round(Wn, 1), round(fill, 2),
                                                     round(float(dark), 2), round(float(bright), 2), round(float(np.mean(paint[s_][m])), 2), bool(keep3[k + 1])))
        carv = keep3[lab3]
    DEBUG['carv'] = carv
    if HUG_FILTER and paint.any():
        nearv = ndi.binary_dilation(veh | wide | carv, iterations=6)
        lab2, n2 = ndi.label(paint, structure=np.ones((3, 3)))
        tot2 = np.bincount(lab2.ravel(), minlength=n2 + 1)
        nv2 = np.bincount(lab2[nearv], minlength=n2 + 1)
        ys2 = np.bincount(lab2[yellow], minlength=n2 + 1)
        hug = (nv2 > 0.85 * np.maximum(tot2, 1)) & (ys2 < 0.5 * tot2)
        hug[0] = False
        DEBUG['hug'] = hug[lab2]
        paint &= ~hug[lab2]
    bad = ndi.binary_dilation(veh | wide, iterations=2)
    DEBUG['paint'] = paint.copy()
    # occluded: vehicles, vegetation and deep shadow over the carriageway (where a line may be hidden)
    green = (af[..., 1] > af[..., 0] + 6) & (af[..., 1] > af[..., 2] + 6)
    occ = (bad | green | (ratio < 0.55)) & asph
    DEBUG['th'] = th
    return paint, yellow & paint, occ, th, ctx, (veh | carv)


_ANG = np.radians(np.arange(0, 180, 2.0))
_DIR = np.c_[np.cos(_ANG), np.sin(_ANG)]
_NRM = np.c_[-np.sin(_ANG), np.cos(_ANG)]


def peel_lines(P, col, strokes, wcap, min_len=1.0, max_fail=5):
    """Take the straight painted bars out of a pixel set P (n x 2, metres): the densest straight band first
    (Hough in 2 degree steps and 5 cm bins), kept when it is a filled bar 1 m or longer; repeated on what is
    left. Hatched areas, zebra crossings touching their border line, arrow shafts and the bars of letters
    come apart into clean strokes; returns the mask of the pixels used."""
    n = len(P)
    used = np.zeros(n, bool)
    if n < 15:
        return used
    BIN = 0.05
    c0 = P.mean(0)
    R = (P - c0) @ _NRM.T
    T = (P - c0) @ _DIR.T
    base = R.min()
    nb = int(np.ceil((R.max() - base) / BIN)) + 3
    A = len(_ANG)
    Bi = np.floor((R - base) / BIN).astype(np.int64) + np.arange(A) * nb
    banned = np.zeros((A, nb), bool)
    fails = 0
    while fails < max_fail:
        free = ~used
        if free.sum() < 15:
            break
        H = np.bincount(Bi[free].ravel(), minlength=A * nb).reshape(A, nb).astype(np.float32)
        Hs = np.zeros_like(H)
        Hs[:, 1:-1] = H[:, :-2] + H[:, 1:-1] + H[:, 2:]          # 15 cm band
        Hs[banned] = 0
        a, k = np.unravel_index(int(np.argmax(Hs)), Hs.shape)
        if Hs[a, k] < 12:
            break
        h = H[a]
        top = h[k - 1:k + 2].max()
        lo, hi = k - 1, k + 1
        while lo > 0 and h[lo - 1] >= 0.35 * top:
            lo -= 1
        while hi < nb - 1 and h[hi + 1] >= 0.35 * top:
            hi += 1
        r_lo, r_hi = base + lo * BIN, base + (hi + 1) * BIN
        sel = np.nonzero(free & (R[:, a] >= r_lo) & (R[:, a] < r_hi))[0]
        ok_ = False
        if len(sel) >= 10:
            t = T[sel, a]
            o = np.argsort(t)
            ts = t[o]
            gaps = np.nonzero(np.diff(ts) > 0.15)[0]
            starts = np.r_[0, gaps + 1]
            ends = np.r_[gaps, len(ts) - 1]
            q = int(np.argmax(ts[ends] - ts[starts]))
            t0, t1 = ts[starts[q]] - RES / 2, ts[ends[q]] + RES / 2
            run = sel[o[starts[q]:ends[q] + 1]]
            Ln = t1 - t0
            bw = r_hi - r_lo
            fill = len(run) * RES * RES / max(Ln * bw, 1e-6)
            w = len(run) * RES * RES / max(Ln, RES)
            if Ln >= min_len and w <= 0.9 and fill >= 0.75:
                rc = float(np.median(R[run, a]))
                a_ = c0 + _DIR[a] * t0 + _NRM[a] * rc
                b_ = c0 + _DIR[a] * t1 + _NRM[a] * rc
                strokes.append((a_[0], a_[1], b_[0], b_[1], float(np.clip(w, 0.08, wcap)), col))
                used[run] = True
                ok_ = True
        if not ok_:
            fails += 1
            banned[max(0, a - 3):a + 4, max(0, lo - 2):hi + 3] = True
    return used


def fit_component(mask, oy, ox, X0, Z0, col, strokes, tris, depth=0, th=None, allow_poly=True, wcap=0.9):
    """mask: bool sub-raster of one connected component, top-left (oy, ox) in padded pixels; th: its contrast."""
    rr, cc = np.nonzero(mask)
    n = len(rr)
    if n < 4:
        return
    # paint extent at half the peak contrast (the blur halo of the JPEG is not paint)
    tv = th[rr, cc]
    half = tv >= 0.5 * np.percentile(tv, 90)
    nh = max(int(half.sum()), 1)
    P = np.c_[X0 + (ox + cc + 0.5) * RES, Z0 + (oy + rr + 0.5) * RES]
    mu = P.mean(0)
    C = np.cov((P - mu).T) if n > 2 else np.eye(2)
    ev, V = np.linalg.eigh(C)
    u, v = V[:, 1], V[:, 0]
    t = (P - mu) @ u
    r = (P - mu) @ v
    t0, t1 = t[half].min() - RES / 2, t[half].max() + RES / 2
    Ln = t1 - t0
    w = nh * RES * RES / max(Ln, RES)
    rm = np.median(r[half])
    straight = np.percentile(np.abs(r[half] - rm), 97) <= w / 2 + 0.08
    if Ln >= 0.5 and straight and w <= 0.9:
        w = float(np.clip(w, 0.08, wcap))
        a_ = mu + u * t0 + v * rm
        b_ = mu + u * t1 + v * rm
        strokes.append((a_[0], a_[1], b_[0], b_[1], w, col))
        return
    if depth == 0 and Ln > 1.2:
        # several bars in one piece (hatching, a zebra touching its border, arrow shaft + head): peel the
        # straight bars off, then fit what is left (curves, arrow heads, symbols) on its own
        used = peel_lines(P[half], col, strokes, wcap)
        if used.any():
            um = np.zeros_like(mask)
            um[rr[half][used], cc[half][used]] = True
            rest = mask & ~ndi.binary_dilation(um, iterations=1)
            lab, k = ndi.label(rest, structure=np.ones((3, 3)))
            for q in range(1, k + 1):
                fit_component(lab == q, oy, ox, X0, Z0, col, strokes, tris, 1, th, allow_poly, wcap)
            return
    if Ln > 1.6 and depth < 12:
        cut = np.median(t)
        for side in (t < cut, t >= cut):
            sub = np.zeros_like(mask)
            sub[rr[side], cc[side]] = True
            lab, k = ndi.label(sub, structure=np.ones((3, 3)))
            for q in range(1, k + 1):
                fit_component(lab == q, oy, ox, X0, Z0, col, strokes, tris, depth + 1, th, allow_poly, wcap)
        return
    # symbol piece: smoothed outline, triangulated
    import shapely
    from shapely.geometry import box
    from shapely.ops import unary_union
    boxes = [box(X0 + (ox + c_) * RES, Z0 + (oy + r_) * RES, X0 + (ox + c_ + 1) * RES, Z0 + (oy + r_ + 1) * RES)
             for r_, c_ in zip(rr[half], cc[half])]
    if Ln >= 0.5 and Ln >= 4 * w and np.percentile(np.abs(r[half] - rm), 97) <= 0.2:
        # short wobbly piece of a thin line: keep it as a stroke, never as a ragged polygon
        w = float(np.clip(w, 0.08, wcap))
        a_ = mu + u * t0 + v * rm
        b_ = mu + u * t1 + v * rm
        strokes.append((a_[0], a_[1], b_[0], b_[1], w, col))
        return
    if not allow_poly or nh * RES * RES < 0.06 or nh < 0.35 * n:
        return                          # specks, gutter fragments, glare
    hm = np.zeros_like(mask)
    hm[rr[half], cc[half]] = True
    if ndi.binary_erosion(hm).sum() < 0.25 * nh:
        return                          # one pixel thin and ragged: not a painted symbol
    # painted shapes have smooth outlines: close small notches, round the pixel stairs, drop thin ragged arms
    g = unary_union(boxes).buffer(0.08, join_style='round').buffer(-0.11, join_style='round')
    g = g.buffer(0.03, join_style='round').simplify(0.03)
    if g.is_empty or g.area < 0.05:
        return
    T = shapely.constrained_delaunay_triangles(g)
    for tri in getattr(T, 'geoms', []):
        cs = np.asarray(tri.exterior.coords)[:3]
        tris.append((cs, col))


def curb_zone(curbs, X0, Z0, N, half=0.3):
    """Pixels within `half` m of a surveyed curb line (AMB 1:1000 COM_17): the curb top and the light concrete
    gutter beside it are as bright as paint."""
    import shapely
    from shapely.geometry import box
    mk = Image.new('L', (N, N), 0)
    if curbs is None:
        return np.zeros((N, N), bool)
    tree, geoms = curbs
    d = ImageDraw.Draw(mk)
    wpx = max(1, int(round(2 * half / RES)))
    for k in tree.query(box(X0, Z0, X0 + N * RES, Z0 + N * RES)):
        cs = [((x - X0) / RES - 0.5, (z - Z0) / RES - 0.5) for x, z in np.asarray(geoms[k].coords)]
        d.line(cs, fill=255, width=wpx, joint='curve')
    return np.asarray(mk) > 0


def tile_cars(carm, rgb, X0, Z0, i, j):
    """Vehicles seen on the ortho: (x, z, angle of the long axis, length, width, r, g, b) for blobs centred in the
    tile's own 100 m (not its padding). The size includes the car's shadow on one side; the colour is the median of
    the lighter half of the blob (body and roof rather than glass, tyres and shadow)."""
    out = []
    lab, n = ndi.label(carm)
    if not n:
        return out
    for k, s_ in enumerate(ndi.find_objects(lab)):
        m = lab[s_] == k + 1
        rr, cc = np.nonzero(m)
        if len(rr) * RES * RES < 3.0:
            continue
        x = X0 + (s_[1].start + cc + 0.5) * RES; z = Z0 + (s_[0].start + rr + 0.5) * RES
        cx, cz = float(x.mean()), float(z.mean())
        if not (i * TILE <= cx < (i + 1) * TILE and j * TILE <= cz < (j + 1) * TILE):
            continue
        C = np.cov(np.vstack([x - cx, z - cz]))
        w_, v_ = np.linalg.eigh(C)
        ax = v_[:, 1]
        u = (x - cx) * ax[0] + (z - cz) * ax[1]; q = -(x - cx) * ax[1] + (z - cz) * ax[0]
        u0, u1 = float(u.min()), float(u.max()) + RES
        px = rgb[s_][m].astype(np.float32)
        lit = px.mean(1) >= 70                         # body width without the shadow beside it
        qq = q[lit] if lit.sum() > 50 else q
        Lc, Wc = u1 - u0, float(np.percentile(qq, 95) - np.percentile(qq, 5)) + RES
        ang = float(math.atan2(ax[1], ax[0]))

        def colour(sel):
            p_ = px[sel] if sel is not None else px
            if len(p_) < 10:
                p_ = px
            lum = p_.mean(1)
            return np.median(p_[lum >= np.median(lum)], 0)
        if Lc > 6.5 and Wc <= 2.8:
            # parallel row: split into cars at the usual pitch
            nc = max(2, int(round((Lc + 0.5) / 4.8)))
            pitch = Lc / nc
            for t in range(nc):
                a_ = u0 + t * pitch
                c_ = (a_ + pitch / 2)
                r, g, b = colour((u >= a_) & (u < a_ + pitch))
                out.append((cx + ax[0] * c_, cz + ax[1] * c_, ang, min(pitch - 0.4, 5.2), min(Wc, 2.0), float(r), float(g), float(b)))
            continue
        if 3.6 <= Wc <= 5.6 and Lc >= 5:
            # battery row: cars across the row, 2.5 m bays
            nc = max(2, int(round(Lc / 2.5)))
            pitch = Lc / nc
            for t in range(nc):
                a_ = u0 + t * pitch
                c_ = (a_ + pitch / 2)
                r, g, b = colour((u >= a_) & (u < a_ + pitch))
                out.append((cx + ax[0] * c_, cz + ax[1] * c_, ang + math.pi / 2, min(Wc, 4.8), min(pitch - 0.5, 1.9), float(r), float(g), float(b)))
            continue
        if not (2.8 <= Lc <= 6.5 and 1.3 <= Wc <= 3.2 and Lc >= Wc * 1.25):
            continue
        r, g, b = colour(None)
        out.append((cx, cz, ang, Lc, Wc, float(r), float(g), float(b)))
    return out


def process_tile(T, i, j, asphalt, curbs=None):
    import shapely
    N = PX + 2 * PAD
    X0, Z0 = i * TILE - PAD * RES, j * TILE - PAD * RES
    a, ok = T.padded(i, j)
    clip = shapely.clip_by_rect(asphalt, X0, Z0, X0 + N * RES, Z0 + N * RES)
    if clip.is_empty:
        return [], [], None, []
    asph = raster_polys(clip, X0, Z0, N, RES)
    edged = ndi.distance_transform_edt(asph)          # pixels to the edge of the carriageway
    asph = ndi.binary_erosion(asph, iterations=2)     # the curb / light concrete gutter is not paint
    cz = curb_zone(curbs, X0, Z0, N)
    # work on the part of the padded tile around the carriageway only
    rows = np.nonzero(asph.any(1))[0]
    cols = np.nonzero(asph.any(0))[0]
    if not len(rows):
        return [], [], None, []
    r0, r1 = max(0, rows[0] - 40), min(N, rows[-1] + 41)
    c0, c1 = max(0, cols[0] - 40), min(N, cols[-1] + 41)
    det = detect(a[r0:r1, c0:c1], ok[r0:r1, c0:c1], asph[r0:r1, c0:c1], cz[r0:r1, c0:c1])
    if det is None:
        return [], [], None, []
    paint, yel, occ_c, th, ctx, carm = det
    cars = tile_cars(carm, a[r0:r1, c0:c1], X0 + c0 * RES, Z0 + r0 * RES, i, j)
    if DEBUG_ON:
        for k_ in list(DEBUG):
            if getattr(DEBUG[k_], "shape", None) == paint.shape:
                full_ = np.zeros((N, N), DEBUG[k_].dtype)
                full_[r0:r1, c0:c1] = DEBUG[k_]
                DEBUG[k_] = full_
    occ = np.zeros((N, N), bool)
    occ[r0:r1, c0:c1] = occ_c
    core = np.zeros((N, N), bool)
    core[PAD:PAD + PX, PAD:PAD + PX] = True
    paint &= core[r0:r1, c0:c1]
    X0, Z0 = X0 + c0 * RES, Z0 + r0 * RES          # the fitter works in cropped pixels
    lab, n = ndi.label(paint, structure=np.ones((3, 3)))
    strokes, tris = [], []
    if n:
        sl = ndi.find_objects(lab)
        ysum = ndi.sum(yel, lab, np.arange(1, n + 1))
        psum = ndi.sum(paint, lab, np.arange(1, n + 1))
        for k, s_ in enumerate(sl):
            if psum[k] < 5:
                continue
            m = lab[s_] == k + 1
            rr, cc = np.nonzero(m)
            # drop specks: shorter than 0.5 m and smaller than 0.12 m2
            ext = max(rr.max() - rr.min(), cc.max() - cc.min()) * RES
            if ext < 0.5 and psum[k] * RES * RES < 0.12:
                continue
            # colour code: 0 white / 1 yellow, plus half the freshness (0 worn .. 1 fresh, from the paint contrast)
            fresh = float(np.clip((np.percentile(th[s_][m], 90) - 40) / 80, 0, 1))
            col = (1 if ysum[k] > 0.5 * psum[k] else 0) + 0.5 * fresh
            tv = th[s_][m]
            half_area = (tv >= 0.5 * np.percentile(tv, 90)).sum() * RES * RES
            # a symbol (arrow, letter, bicycle) is a solid shape of 0.2 m2 or more; smaller irregular bits are
            # fragments of the gutter or of a worn line and only count where they are straight
            # and it is painted in the open lane: its surroundings are asphalt (glints next to cars are not)
            # a light strip hugging the carriageway edge (concrete gutter, kerb apron) is not paint: no symbol
            # there, and no line wider than 0.3 m
            # a line hugging the carriageway edge is measured together with the light curb or gutter beside it:
            # its width is capped at 0.22 m, and no symbol is painted there
            edge = float(np.mean(edged[r0:r1, c0:c1][s_][m] <= 7)) > 0.75 and col < 1
            fit_component(m, s_[0].start, s_[1].start, X0, Z0, col, strokes, tris, th=th[s_],
                          allow_poly=half_area >= 0.2 and float(np.median(ctx[s_][m])) >= 0.7 and not edge,
                          wcap=0.22 if edge else 0.9)
    o = occ[PAD:PAD + PX, PAD:PAD + PX]
    f = int(round(OCC_RES / RES))
    o = o.reshape(PX // f, f, PX // f, f).mean((1, 3)) > 0.3
    return strokes, tris, np.packbits(o), cars


def merge_strokes(S, log=print):
    """Join strokes that continue each other (collinear, touching or overlapping ends)."""
    S = [list(s) for s in S]
    alive = [True] * len(S)
    def ends(s):
        return np.array([[s[0], s[1]], [s[2], s[3]]])
    changed = True
    rounds = 0
    while changed and rounds < 6:
        changed = False
        rounds += 1
        E = np.array([[s[0], s[1], s[2], s[3]] for s in S], np.float64)
        from scipy.spatial import cKDTree
        pts = np.r_[E[:, :2], E[:, 2:]]
        tree = cKDTree(pts)
        m = len(S)
        pairs = tree.query_pairs(0.3)
        for p, q in sorted(pairs):
            a_, b_ = p % m, q % m
            if a_ == b_ or not alive[a_] or not alive[b_]:
                continue
            s, t = S[a_], S[b_]
            if int(s[5]) != int(t[5]):
                continue
            ds = np.array([s[2] - s[0], s[3] - s[1]]); ls = np.hypot(*ds)
            dt = np.array([t[2] - t[0], t[3] - t[1]]); lt = np.hypot(*dt)
            if ls < 1e-3 or lt < 1e-3:
                continue
            us, ut = ds / ls, dt / lt
            if abs(us @ ut) < math.cos(math.radians(4)):
                continue
            if abs(s[4] - t[4]) > 0.08:
                continue
            nrm = np.array([-us[1], us[0]])
            P4 = np.array([[s[0], s[1]], [s[2], s[3]], [t[0], t[1]], [t[2], t[3]]])
            if np.abs((P4[2:] - P4[0]) @ nrm).max() > 0.07:
                continue
            tt = (P4 - P4[0]) @ us
            k0, k1 = tt.argmin(), tt.argmax()
            w = (s[4] * ls + t[4] * lt) / (ls + lt)
            S[a_] = [P4[k0][0], P4[k0][1], P4[k1][0], P4[k1][1], w, s[5]]
            alive[b_] = False
            changed = True
        S = [s for s, al in zip(S, alive) if al]
        alive = [True] * len(S)
    return S


def harmonise_widths(S, log=print):
    """A stretch of a line next to a white curb or a parked car is measured too wide (the bright neighbour joins
    the paint): give it the width its own line has on its clean stretches (collinear strokes within 15 m that are
    together much longer). A line that is wide all along (acceleration lane, bus lane) keeps its width."""
    from scipy.spatial import cKDTree
    if not len(S):
        return S
    A = np.asarray(S, np.float64)
    mid = (A[:, :2] + A[:, 2:4]) / 2
    L = np.hypot(A[:, 2] - A[:, 0], A[:, 3] - A[:, 1])
    U = (A[:, 2:4] - A[:, :2]) / np.maximum(L, 1e-6)[:, None]
    tree = cKDTree(mid)
    out = [list(s) for s in S]
    changed = 0
    for k in range(len(S)):
        if L[k] < 0.5:
            continue
        nb = tree.query_ball_point(mid[k], 15.0 + L[k] / 2)
        n_ = np.array([-U[k, 1], U[k, 0]])
        ws, ls = [], []
        for q in nb:
            if q == k or int(A[q, 5]) != int(A[k, 5]) or abs(U[q] @ U[k]) < math.cos(math.radians(4)):
                continue
            if abs((mid[q] - mid[k]) @ n_) > 0.25 or A[q, 4] > A[k, 4] - 0.05:
                continue
            ws.append(A[q, 4]); ls.append(L[q])
        if ls and sum(ls) > 1.5 * L[k]:
            w_line = float(np.average(ws, weights=ls))
            if A[k, 4] > w_line + 0.05:
                out[k][4] = w_line; changed += 1
    log('stroke widths harmonised', changed)
    return out


def occluded_widths(S, occ_of, log=print, asphalt=None):
    """A line running beside a parked car, a crown or the curb is measured with the bright body or the blur next to
    it: where one side of a stroke is mostly occluded or off the carriageway, it gets the width of the clean lines of its colour around
    it (median of strokes 2 m or longer, 0.25 m or narrower, within 30 m; 0.15 m if there are none)."""
    from scipy.spatial import cKDTree
    if not len(S):
        return S
    A = np.asarray(S, np.float64)
    mid = (A[:, :2] + A[:, 2:4]) / 2
    L = np.hypot(A[:, 2] - A[:, 0], A[:, 3] - A[:, 1])
    clean = np.nonzero((L >= 2.0) & (A[:, 4] <= 0.25))[0]
    tree = cKDTree(mid[clean]) if len(clean) else None
    out = [list(s) for s in S]
    changed = 0
    cand = np.nonzero((A[:, 4] > 0.2) & (L >= 0.5))[0]
    # sample points 0.35 m beyond each side of every wide-ish stroke; a side is blocked where it is occluded
    # (vehicle, crown, deep shadow) or off the carriageway (curb, median, verge)
    smp, own = [], []
    for k in cand:
        u = (A[k, 2:4] - A[k, :2]) / L[k]
        nrm = np.array([-u[1], u[0]])
        ts = np.linspace(0.1, 0.9, max(2, int(L[k] / 0.5)))
        for si, sg in enumerate((1, -1)):
            off = sg * (A[k, 4] / 2 + 0.35)
            for t in ts:
                smp.append(A[k, :2] + u * L[k] * t + nrm * off); own.append(2 * k + si)
    if not smp:
        return S
    smp = np.asarray(smp); own = np.asarray(own)
    blk = np.array([occ_of(x, z) for x, z in smp]) > 0.5
    if asphalt is not None:
        import shapely
        blk |= ~shapely.contains_xy(asphalt, smp[:, 0], smp[:, 1])
    frac = np.bincount(own, weights=blk, minlength=2 * len(S)) / np.maximum(np.bincount(own, minlength=2 * len(S)), 1)
    for k in cand:
        if max(frac[2 * k], frac[2 * k + 1]) <= 0.5:
            continue
        w = 0.15
        if tree is not None:
            nb = [clean[q] for q in tree.query_ball_point(mid[k], 30.0) if int(A[clean[q], 5]) == int(A[k, 5])]
            if nb:
                w = float(np.median(A[nb, 4]))
        if w < A[k, 4]:
            out[k][4] = w; changed += 1
    log('strokes beside occlusion narrowed', changed)
    return out


def bridge(S, occ_of, log=print):
    """Fill gaps of continuous lines hidden under vehicles / crowns: two collinear long strokes, gap 0.3-20 m, the
    gap mostly over occluded carriageway."""
    from scipy.spatial import cKDTree
    long_ = [k for k, s in enumerate(S) if math.hypot(s[2] - s[0], s[3] - s[1]) >= 4.0]
    if not long_:
        return S
    E = []
    for k in long_:
        s = S[k]
        E.append((s[0], s[1], k, 0)); E.append((s[2], s[3], k, 1))
    pts = np.array([[e[0], e[1]] for e in E])
    tree = cKDTree(pts)
    used = set()
    added = []
    for p, q in sorted(tree.query_pairs(20.0)):
        ka, ea = E[p][2], E[p][3]
        kb, eb = E[q][2], E[q][3]
        if ka == kb or (ka, ea) in used or (kb, eb) in used:
            continue
        s, t = S[ka], S[kb]
        if int(s[5]) != int(t[5]) or abs(s[4] - t[4]) > 0.06:
            continue
        us = np.array([s[2] - s[0], s[3] - s[1]]); us /= np.hypot(*us)
        ut = np.array([t[2] - t[0], t[3] - t[1]]); ut /= np.hypot(*ut)
        if abs(us @ ut) < math.cos(math.radians(3)):
            continue
        A_ = pts[p]; B_ = pts[q]
        g = B_ - A_; gl = np.hypot(*g)
        if gl < 0.3:
            continue
        # the gap must run along the line and leave both strokes outwards
        if abs(g @ np.array([-us[1], us[0]])) > 0.08 + 0.01 * gl:
            continue
        out_a = us if ea == 1 else -us
        out_b = ut if eb == 1 else -ut
        if g @ out_a <= 0 or (-g) @ out_b <= 0:
            continue
        n_ = max(2, int(gl / 0.5))
        fr = np.mean([occ_of(A_[0] + g[0] * f, A_[1] + g[1] * f) for f in np.linspace(0.05, 0.95, n_)])
        if fr < 0.7:
            continue
        used.add((ka, ea)); used.add((kb, eb))
        added.append((A_[0], A_[1], B_[0], B_[1], (s[4] + t[4]) / 2, s[5]))
    log('bridged gaps', len(added), 'm %.0f' % sum(math.hypot(a[2] - a[0], a[3] - a[1]) for a in added))
    return S + added


def reconcile_crossings(S, TR, CR, log=print):
    """Zebra crossings: the surveyed ones (AMB 1:1000, exact edges) win, so the stripes measured on the photo
    inside them are dropped; a crossing only known from OSM (fixed 4 m depth) whose stripes the photo shows is
    left to the photo and skipped by the renderer. Returns strokes, triangles and the skipped crossing indices."""
    import shapely
    from shapely.geometry import Polygon
    CR = np.asarray(CR, np.float32).reshape(-1, 6)
    if not len(CR) or not len(S):
        return S, TR, np.zeros(0, np.int32)
    polys = []
    for x, z, ang, w, kind, depth in CR:
        hl = max(1.0, depth / 2 - 0.05) + 0.4
        hw = w / 2 + 0.4
        u = np.array([math.cos(ang), math.sin(ang)]); n = np.array([-u[1], u[0]])
        c = np.array([x, z])
        polys.append(Polygon([c + u * hl + n * hw, c - u * hl + n * hw, c - u * hl - n * hw, c + u * hl - n * hw]))
    polys = np.array(polys, dtype=object)
    tree = shapely.STRtree(polys)
    Sa = np.asarray(S, np.float64)
    mids = shapely.points((Sa[:, 0] + Sa[:, 2]) / 2, (Sa[:, 1] + Sa[:, 3]) / 2)
    si, ci = tree.query(mids, predicate='within')
    inside = collections.defaultdict(list)
    for a_, b_ in zip(si, ci):
        inside[b_].append(a_)
    drop = set()
    skip = []
    for k, lst in inside.items():
        osm = abs(float(CR[k, 5]) - 4.0) < 1e-3
        stripes = [q for q in lst if Sa[q, 4] >= 0.3]
        if osm and len(stripes) >= 2:
            skip.append(k)
        else:
            drop.update(lst)
    S = [s for q, s in enumerate(S) if q not in drop]
    if TR:
        cen = shapely.points([t[0].mean(0) for t in TR])
        ti, _ = tree.query(cen, predicate='within')
        dt = set(ti.tolist())
        TR = [t for q, t in enumerate(TR) if q not in dt]
    log('crossings: photo strokes dropped inside surveyed crossings', len(drop), 'crossings left to the photo', len(skip))
    return S, TR, np.array(sorted(skip), np.int32)


def curb_index(lines):
    import shapely
    geoms = np.array([l for l in lines if l.length > 0.2], dtype=object)
    return shapely.STRtree(geoms), geoms


def run(raw, outdir, asphalt, curb_lines=None, crossings=None, log=print, only=None):
    import pack
    T = Tiles(raw)
    curbs = curb_index(curb_lines) if curb_lines else None
    tiles = sorted(T.have, key=lambda t: (t[1], t[0]))
    if only:
        tiles = [t for t in tiles if t in only]
    log('ortho tiles', len(tiles))
    S, TR, OCC, CARS = [], [], {}, []
    for k, (i, j) in enumerate(tiles):
        st, tr, oc, cr = process_tile(T, i, j, asphalt, curbs)
        S += st; TR += tr; CARS += cr
        if oc is not None:
            OCC[(i, j)] = oc
        if k % 100 == 0:
            log('  marks tile', k, len(tiles), 'strokes', len(S), 'triangles', len(TR))
    n0 = len(S)
    S = merge_strokes(S, log)
    S = harmonise_widths(S, log)
    S = merge_strokes(S, log)
    log('strokes', n0, 'merged into', len(S))
    M = PX // int(round(OCC_RES / RES))
    cache = {}

    def occ_of(x, z):
        i, j = int(math.floor(x / TILE)), int(math.floor(z / TILE))
        if (i, j) not in OCC:
            return 1.0
        if (i, j) not in cache:
            cache[(i, j)] = np.unpackbits(OCC[(i, j)])[:M * M].reshape(M, M)
        r = min(M - 1, int((z - j * TILE) / OCC_RES)); c = min(M - 1, int((x - i * TILE) / OCC_RES))
        return float(cache[(i, j)][r, c])
    S = occluded_widths(S, occ_of, log, asphalt)
    S = bridge(S, occ_of, log)
    skip = np.zeros(0, np.int32)
    if crossings is not None:
        S, TR, skip = reconcile_crossings(S, TR, crossings, log)
    S = np.array(S, np.float32).reshape(-1, 6)
    tv = np.array([t[0] for t in TR], np.float32).reshape(-1, 3, 2)
    tc = np.array([int(t[1]) * 16 + int(round((t[1] % 1) * 2 * 15)) for t in TR], np.uint8)
    pack.write(os.path.join(outdir, 'omarks.bin.gz'), {'strokes': S.ravel(), 'tris': tv.ravel(), 'tcol': tc, 'skipx': skip},
               {'strides': {'strokes': 6, 'tris': 6, 'tcol': 1, 'skipx': 1}, 'colours': ['white', 'yellow'], 'colour_code': 'strokes: colour + freshness/2; tcol: colour*16 + freshness*15',
                'source': 'road markings measured on the ICGC orthophoto 10 cm 2020 (CC BY 4.0)'})
    # vehicles of the ortho (2020) for the parked-car step: they complete the rows the 2022 LiDAR saw
    np.save(os.path.join(raw, '_cache', 'ortho_cars.npy'), np.array(CARS, np.float32).reshape(-1, 8))
    log('ortho vehicles', len(CARS))
    log('omarks written strokes', len(S), 'km %.1f' % (np.hypot(S[:, 2] - S[:, 0], S[:, 3] - S[:, 1]).sum() / 1000),
        'triangles', len(tv), 'tiles with occlusion', len(OCC))
