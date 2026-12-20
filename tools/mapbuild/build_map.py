"""GavaNite map builder.

Usage:  GAVA_PYLIBS=<site-packages> python3 -I build_map.py <raw_dir> <out_dir> [steps...]
raw_dir layout (see tools/fetch_data.sh):
  osm/gava_full.json            Overpass dump of the region
  catastro/mXXXXX/*.gml         Catastro INSPIRE buildings per municipality
  dem/dem5_t*.tif, dem/dem25_far.tif
  ortho/t_X_Y.jpg (1 m/px) and ortho/wide.jpg
"""
import os, sys, json, gzip, glob, time, pickle, math, collections
_libs = os.environ.get('GAVA_PYLIBS')
if _libs:
    sys.path.insert(0, _libs)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import geo, dem as demmod, osm as osmmod, terrain

RAW = os.path.abspath(sys.argv[1])
OUT = os.path.abspath(sys.argv[2])
STEPS = sys.argv[3:] or ['all']
CACHE = os.environ.get('GAVA_CACHE') or os.path.join(RAW, '_cache')     # GAVA_CACHE: try a step without touching the cache
os.makedirs(OUT, exist_ok=True)
os.makedirs(CACHE, exist_ok=True)
DEBUG = os.path.join(RAW, '_debug')
os.makedirs(DEBUG, exist_ok=True)


def want(s):
    return 'all' in STEPS or s in STEPS


def log(*a):
    print(time.strftime('%H:%M:%S'), *a, flush=True)


def cached(name, fn):
    p = os.path.join(CACHE, name + '.pkl')
    if os.path.exists(p) and name not in STEPS:
        with open(p, 'rb') as f:
            return pickle.load(f)
    v = fn()
    with open(p, 'wb') as f:
        pickle.dump(v, f, protocol=pickle.HIGHEST_PROTOCOL)
    return v


def write_gz(path, data: bytes):
    with gzip.open(path, 'wb', compresslevel=9) as f:
        f.write(data)


def load_osm():
    log('loading OSM')
    return osmmod.OSM(os.path.join(RAW, 'osm/gava_full.json'), geo.DET_X0, geo.DET_X1, geo.DET_Z0, geo.DET_Z1)


def load_dem():
    return demmod.Dem(sorted(glob.glob(os.path.join(RAW, 'dem/dem5_t*.tif'))), os.path.join(RAW, 'dem/dem25_far.tif'))


O = None
def get_osm():
    global O
    if O is None:
        O = cached('osm', load_osm)
    return O


def load_blocks():
    """Union of Catastro urban blocks (manzanas) of all downloaded municipalities, world coords."""
    import catastro
    from shapely.geometry import Polygon as _P
    from shapely.ops import unary_union as _uu
    from shapely.validation import make_valid
    polys = []
    for path in sorted(glob.glob(os.path.join(RAW, 'catastro/p*/*.cadastralzoning.gml'))):
        n0 = len(polys)
        for zid, kind, plist in catastro.parse_zoning(path):
            if kind != 'block':
                continue
            for ext, holes in plist:
                ex = np.array(ext); x, z = geo.utm_to_world(ex[:, 0], ex[:, 1])
                if x.max() < geo.DET_X0 or x.min() > geo.DET_X1 or z.max() < geo.DET_Z0 or z.min() > geo.DET_Z1:
                    continue
                hs = []
                for h in holes:
                    hh = np.array(h); hx, hz = geo.utm_to_world(hh[:, 0], hh[:, 1]); hs.append(list(zip(hx, hz)))
                p = _P(list(zip(x, z)), hs)
                polys.append(p if p.is_valid else make_valid(p))
        log('blocks', os.path.basename(path), len(polys) - n0)
    return _uu(polys).buffer(0) if polys else None


def load_parcels():
    """Catastro parcels inside the detail box: [(14-char ref, shapely polygon in world coords)]."""
    import catastro
    from shapely.geometry import Polygon as _P
    from shapely.validation import make_valid
    out = []
    for path in sorted(glob.glob(os.path.join(RAW, 'catastro/p*/*.cadastralparcel.gml'))):
        n0 = len(out)
        for ref, plist in catastro.parse_parcels(path):
            for ext, holes in plist:
                ex = np.array(ext); x, z = geo.utm_to_world(ex[:, 0], ex[:, 1])
                if x.max() < geo.DET_X0 or x.min() > geo.DET_X1 or z.max() < geo.DET_Z0 or z.min() > geo.DET_Z1:
                    continue
                p = _P(list(zip(x, z)))
                out.append((ref[:14], p if p.is_valid else make_valid(p)))
        log('parcels', os.path.basename(path), len(out) - n0)
    return out


def measure_streets(LID, roads, blocks):
    """Real carriageway widths: curbs found in the LiDAR DTM move the centreline and set per-vertex widths."""
    from PIL import Image, ImageDraw
    from shapely.geometry import LineString, Polygon, Point
    from shapely.ops import unary_union
    import vectors as V
    blocked = None
    if blocks is not None:
        img = Image.new('1', (LID.W, LID.H), 0); d = ImageDraw.Draw(img)
        for p in osmmod.polys_of(blocks):
            d.polygon([((x - LID.X0) / LID.res, (z - LID.Z0) / LID.res) for x, z in p.exterior.coords], fill=1)
            for r in p.interiors:
                d.polygon([((x - LID.X0) / LID.res, (z - LID.Z0) / LID.res) for x, z in r.coords], fill=0)
        bmask = np.asarray(img, bool); del img
        def blocked(X, Z):
            j = np.clip(((Z - LID.Z0) / LID.res).astype(int), 0, LID.H - 1); i = np.clip(((X - LID.X0) / LID.res).astype(int), 0, LID.W - 1)
            return bmask[j, i]
    MAXH = {3: 12.0, 4: 10.0, 5: 10.0, 6: 9.0, 7: 6.0}
    stat = collections.Counter()
    # AMB 1:1000 curbs (photogrammetric, 20 cm) take precedence over the LiDAR step detection
    import ct1m as ct1m_mod
    import shapely
    CT = get_ct1m()
    ctree = cgeoms = btree = bgeoms = None
    if CT:
        cgeoms = np.array(ct1m_mod.lines2d(CT, ('COM_17', 'COM_03')), dtype=object)
        ctree = shapely.STRtree(cgeoms)
        if blocks is not None:
            bgeoms = np.array([g for p in osmmod.polys_of(blocks) for g in [p.exterior] + list(p.interiors)], dtype=object)
            btree = shapely.STRtree(bgeoms)
        log('ct1m curb lines', len(cgeoms))
    widths_old, widths_new = [], []
    for r in roads:
        cls = r['cls']
        if cls not in MAXH or not (r['flags'] & 1) or r['flags'] & 32 or r['line'].length < 10:
            continue
        ln = r['line']
        c0 = ln.interpolate(0.5, normalized=True)
        if not LID.covers(c0.x, c0.y):
            continue
        s, a, b = lidar_mod.measure_carriageway(LID, ln, MAXH[cls], 4.0, blocked)
        if ctree is not None:
            ac, bc = ct1m_mod.profile_curbs(ln, s, ctree, cgeoms, MAXH[cls] + 2.0, btree, bgeoms)
            okc = np.isfinite(ac) | np.isfinite(bc)
            if okc.mean() > 0.25:
                stat['ct1m curbs'] += 1
                a = np.where(np.isfinite(ac), ac, a); b = np.where(np.isfinite(bc), bc, b)
        a2 = lidar_mod.clean_profile(a); b2 = lidar_mod.clean_profile(b)
        if a2 is None and b2 is None:
            stat['no curbs'] += 1
            continue
        half0 = r['w'] / 2
        if a2 is None:
            a2 = np.full(len(s), float(np.median(b2)) if r['flags'] & 8 == 0 else half0)
            stat['one side'] += 1
        if b2 is None:
            b2 = np.full(len(s), float(np.median(a2)) if r['flags'] & 8 == 0 else half0)
            stat['one side'] += 1
        a2 = np.clip(a2, 1.6, MAXH[cls] + 2.0); b2 = np.clip(b2, 1.6, MAXH[cls] + 2.0)
        P = np.array([ln.interpolate(v).coords[0] for v in s])
        A = np.array([ln.interpolate(max(0.0, v - 1.0)).coords[0] for v in s]); Bq = np.array([ln.interpolate(min(ln.length, v + 1.0)).coords[0] for v in s])
        t = Bq - A; t /= np.maximum(np.hypot(t[:, 0], t[:, 1]), 1e-6)[:, None]
        nrm = np.stack([-t[:, 1], t[:, 0]], 1)
        shift = (a2 - b2) / 2
        C = P + nrm * shift[:, None]
        e0, e1 = np.array(ln.coords[0]), np.array(ln.coords[-1])
        # keep the original end points so the street still meets its junctions
        C = np.vstack([e0 + nrm[0] * shift[0], C, e1 + nrm[-1] * shift[-1]])
        half = np.concatenate([[a2[0] + b2[0]], a2 + b2, [a2[-1] + b2[-1]]]) / 2
        N2 = np.vstack([nrm[0], nrm, nrm[-1]])
        left = C + N2 * half[:, None]; right = C - N2 * half[:, None]
        try:
            # union of convex quads between consecutive stations: valid even where the ribbon folds on itself
            # (a single left+right ring self-intersects on sharp bends and buffer(0) then drops whole pieces)
            quads = [Polygon(np.vstack([left[k:k + 2], right[k:k + 2][::-1]])).convex_hull for k in range(len(C) - 1)]
            poly = unary_union(quads + [Point(*C[0]).buffer(half[0], quad_segs=4), Point(*C[-1]).buffer(half[-1], quad_segs=4)])
            old_poly = Polygon(np.vstack([left, right[::-1]])).buffer(0)
            if old_poly.area < 0.8 * poly.area:
                stat['ribbon fixed'] += 1
        except Exception:
            stat['bad poly'] += 1
            continue
        widths_old.append(r['w'])
        r['line'] = LineString(C).simplify(0.15)
        r['w'] = float(np.median(2 * half))
        r['poly'] = poly
        lanes = r.get('lanes') or (1 if r['flags'] & 8 else 2)
        lw = lanes * 3.1
        r['park'] = float(np.clip((r['w'] - lw) / 2, 0.0, 2.4)) if r['w'] > lw + 1.6 else 0.0
        widths_new.append(r['w'])
        stat['measured'] += 1
    if widths_new:
        log('carriageways', dict(stat), 'median width OSM %.1f → LiDAR %.1f' % (np.median(widths_old), np.median(widths_new)))
    else:
        log('carriageways', dict(stat))


def _curb_side_heights(faces, cub, LID, step=0.75, off=0.6):
    """For each face: median ground height just inside minus just outside its curb-bounded edges
    (LiDAR DTM), NaN where the face has no curb edge. Raised (> 0) = sidewalk / island, lowered = carriageway."""
    import shapely
    from shapely.geometry.polygon import orient
    P, Nn, owner = [], [], []
    for k, f in enumerate(faces):
        ring = orient(f, 1.0).exterior
        L = ring.length
        if L < 1.0:
            continue
        ds = np.arange(step / 2, L, step)
        pts = np.array([ring.interpolate(d).coords[0] for d in ds])
        nxt = np.array([ring.interpolate(min(L, d + 0.2)).coords[0] for d in ds])
        prv = np.array([ring.interpolate(max(0.0, d - 0.2)).coords[0] for d in ds])
        t = nxt - prv
        t /= np.maximum(np.hypot(t[:, 0], t[:, 1]), 1e-6)[:, None]
        on = shapely.contains_xy(cub, pts[:, 0], pts[:, 1])
        if not on.any():
            continue
        P.append(pts[on]); Nn.append(np.stack([-t[on, 1], t[on, 0]], 1)); owner.append(np.full(int(on.sum()), k))
    out = np.full(len(faces), np.nan)
    if not P:
        return out
    P = np.concatenate(P); Nn = np.concatenate(Nn); owner = np.concatenate(owner)
    hi = LID.terrain((P + Nn * off)[:, 0], (P + Nn * off)[:, 1])
    ho = LID.terrain((P - Nn * off)[:, 0], (P - Nn * off)[:, 1])
    dif = hi - ho
    for k in np.unique(owner):
        v = dif[owner == k]
        v = v[np.isfinite(v)]
        if len(v) >= 2:
            out[k] = float(np.median(v))
    return out


def asphalt_colour(up, mask, log=print, B=8, skip=None):
    """Albedo of the carriageway, street by street, from the orthophoto: in 8 m blocks, the mean colour of the asphalt
    pixels between the 50th and 90th luminance percentile (sunlit asphalt: no shadows, cars or paint), blocks without
    asphalt filled from the nearest one, smoothed, and mapped to albedo around an aged-asphalt grey (sRGB 104: Gavà's
    old asphalt is a light warm grey, new asphalt is darker).

    skip: cells where the photo does not show the road (under tree crowns, per the LiDAR). Those and the pixels that
    are not asphalt-coloured (the green of a crown, the brown of pine needles and earth: saturated, where asphalt is a
    near-neutral grey) are left out, so a street under pines takes the colour of its nearest open stretch instead of
    coming out green or brown (the streets of Gavà Mar)."""
    from scipy import ndimage as _nd
    from PIL import Image
    H, W = mask.shape
    mx, mn = up.max(-1), up.min(-1)
    grey = (mx - mn) <= 0.16 * mx + 6.0
    n0 = int(mask.sum())
    mask = mask & grey if skip is None else mask & grey & ~skip
    log('asphalt colour: carriageway cells', n0, 'seen and asphalt-coloured', int(mask.sum()))
    del mx, mn, grey
    Hb, Wb = H // B, W // B
    def blocks(a):
        return a[:Hb * B, :Wb * B].reshape(Hb, B, Wb, B, *a.shape[2:]).swapaxes(1, 2).reshape(Hb, Wb, B * B, *a.shape[2:])
    sel = blocks(mask)
    lum = blocks(up.mean(-1))
    Lm = np.where(sel, lum, np.nan)
    cnt = sel.sum(2)
    with np.errstate(all='ignore'):
        import warnings
        warnings.simplefilter('ignore')
        p50 = np.nanpercentile(Lm, 50, axis=2)
        p90 = np.nanpercentile(Lm, 90, axis=2)
    use = sel & (lum >= p50[..., None]) & (lum <= p90[..., None])
    n = use.sum(2)
    out = np.stack([(blocks(up[..., c]) * use).sum(2) for c in range(3)], -1) / np.maximum(n, 1)[..., None]
    del Lm, lum, sel, use
    valid = (cnt >= 12) & (n >= 4)
    if not valid.any():
        return np.array((58, 59, 62), np.float32)
    idx = _nd.distance_transform_edt(~valid, return_distances=False, return_indices=True)
    out = out[idx[0], idx[1]]
    for c in range(3):
        out[..., c] = _nd.gaussian_filter(out[..., c], 1.2)
    # photo brightness varies between flight strips and with the sun on each street far more than the asphalt
    # does: keep 45% of each street's departure from the town median (new dark / old pale asphalt), centred on
    # an aged-asphalt grey, and 70% of its colour cast
    lum = out.mean(-1, keepdims=True)
    med = float(np.median(lum[valid]))
    lum2 = 104.0 + 0.45 * (lum - med) * 0.68
    out = np.clip(lum2 + 0.7 * (out - lum) * 0.68, 50, 130)
    log('asphalt colour from the ortho: median', np.median(out[valid], 0).round(), 'p10', np.percentile(out[valid].mean(-1), 10).round(),
        'p90', np.percentile(out[valid].mean(-1), 90).round())
    full = np.zeros((H, W, 3), np.float32)
    big = np.asarray(Image.fromarray(out.astype(np.uint8)).resize((Wb * B, Hb * B), Image.BILINEAR)).astype(np.float32)
    full[:Hb * B, :Wb * B] = big
    full[Hb * B:, :] = full[Hb * B - 1:Hb * B, :] if Hb * B < H else 0
    full[:, Wb * B:] = full[:, Wb * B - 1:Wb * B] if Wb * B < W else 0
    return full


def paving_tint(t3, tkind, log=print, cell=8.0, nsamp=24):
    """Colour of the pavement under each sidewalk / paved-platform triangle, from the 10 cm orthophoto, as a gain on
    the shader's calibrated material tone (128 = 1.0): Sant Nicasi's mauve pavers, red sidewalks, pale granite
    plazas. Per 8 m cell and kind, the mean of the sunlit pavement pixels (50th-90th luminance percentile; no
    vegetation, shade, cars or paint), relative to the town median of that kind; 60% of the brightness departure
    and 85% of the colour cast are kept."""
    import marks as _mk
    T = _mk.Tiles(RAW)
    N = len(t3)
    tint = np.full((N, 3), 128, np.uint8)
    sel = np.nonzero((tkind == 0) | (tkind == 5))[0]
    if not len(sel):
        return tint
    rng = np.random.default_rng(7)
    a = rng.random((len(sel), nsamp, 1)); b = rng.random((len(sel), nsamp, 1))
    flip = (a + b) > 1
    a = np.where(flip, 1 - a, a); b = np.where(flip, 1 - b, b)
    P0, P1, P2 = t3[sel, 0][:, None], t3[sel, 1][:, None], t3[sel, 2][:, None]
    pts = (P0 + a * (P1 - P0) + b * (P2 - P0)).reshape(-1, 2)
    owner = np.repeat(sel, nsamp)
    ti, tj = np.floor(pts[:, 0] / 100).astype(int), np.floor(pts[:, 1] / 100).astype(int)
    rgb = np.full((len(pts), 3), np.nan, np.float32)
    key = ti * 100003 + tj
    order = np.argsort(key, kind='stable')
    ks = key[order]
    bounds = np.r_[0, np.nonzero(np.diff(ks))[0] + 1, len(ks)]
    for q in range(len(bounds) - 1):
        idx = order[bounds[q]:bounds[q + 1]]
        tile = T.get(int(ti[idx[0]]), int(tj[idx[0]]))
        if tile is None:
            continue
        px = np.clip(((pts[idx, 0] - ti[idx] * 100) * (tile.shape[1] / 100)).astype(int), 0, tile.shape[1] - 1)
        pz = np.clip(((pts[idx, 1] - tj[idx] * 100) * (tile.shape[0] / 100)).astype(int), 0, tile.shape[0] - 1)
        rgb[idx] = tile[pz, px]
    ok = np.isfinite(rgb[:, 0])
    r, g, bl = rgb[:, 0], rgb[:, 1], rgb[:, 2]
    veg = (g > r + 6) & (g > bl + 6)
    ok &= ~veg
    # cell per 8 m and kind
    cen = t3[owner].mean(1)
    ck = (np.floor(cen[:, 0] / cell).astype(np.int64) * 200003 + np.floor(cen[:, 1] / cell).astype(np.int64)) * 8 + tkind[owner]
    lum = rgb.mean(1)
    cells = {}
    order = np.argsort(ck, kind='stable')
    cks = ck[order]
    bounds = np.r_[0, np.nonzero(np.diff(cks))[0] + 1, len(cks)]
    for q in range(len(bounds) - 1):
        idx = order[bounds[q]:bounds[q + 1]]
        idx = idx[ok[idx]]
        if len(idx) < 12:
            continue
        L = lum[idx]
        lo, hi = np.percentile(L, 50), np.percentile(L, 90)
        u = idx[(L >= lo) & (L <= hi)]
        if len(u) < 6:
            continue
        cells[int(cks[bounds[q]])] = rgb[u].mean(0)
    tri_ck = (np.floor(t3[:, :, 0].mean(1) / cell).astype(np.int64) * 200003 + np.floor(t3[:, :, 1].mean(1) / cell).astype(np.int64)) * 8 + tkind
    for kd in (0, 5):
        vals = np.array([v for k_, v in cells.items() if k_ % 8 == kd])
        if not len(vals):
            continue
        med = np.median(vals, 0)
        mlum = med.mean()
        for i in sel[tkind[sel] == kd]:
            v = cells.get(int(tri_ck[i]))
            if v is None:
                continue
            l = v.mean()
            gain_l = (l / mlum) ** 0.6
            cast = (v / max(l, 1)) / (med / mlum)
            cast = 1 + 0.85 * (cast - 1)
            tint[i] = np.clip(np.round(128 * gain_l * cast), 77, 205)
        got = np.array([cells.get(int(tri_ck[i])) is not None for i in sel[tkind[sel] == kd]])
        log('paving tint kind', kd, 'town median ortho colour', med.round(), 'cells', len(vals), 'triangles tinted', int(got.sum()), 'of', len(got))
    return tint


def _axis_through(f, edge, axes, acls, atree, clear=1.25):
    """True when a carriageway axis runs through the piece `f` clear of its curb-bounded outline `edge`: at least
    3 m of one road axis inside, 60 % of it (and 2.5 m) farther than `clear` from every curb of the piece. That is a
    lane between its two curbs, whatever the LiDAR step across the curb says; a refuge island or a median is too
    narrow for it, and a driveway over the sidewalk (a service way, class 7) comes in across the curb."""
    for i in atree.query(f):
        part = axes[i].intersection(f)
        L = part.length
        if L < 3.0:
            continue
        if acls[i] >= 7 and part.distance(edge) < 0.3:
            continue
        far = part.difference(edge.buffer(clear, quad_segs=3)).length
        if far >= 2.5 and far >= 0.6 * L:
            return True
    return False


def snap_asphalt_to_curbs(asphalt, blocks, LID=None, tile=128.0, cell=16.0, axes=None):
    """Replace the measured carriageway outline by the AMB 1:1000 curb lines wherever they bound it.

    The street space is cut by the curbs, the block fronts and a `cell` grid; a piece mostly covered by the
    measured asphalt becomes carriageway whole (exact curb corners), a piece bounded by a curb but barely
    covered is sidewalk, and curbless pieces keep the measured outline.

    axes: [(line, class)] of the motor roads. A piece with a road axis running along its middle, clear of its curbs,
    is carriageway even when the LiDAR says it stands higher than what lies beyond its curbs (a road on a bank, under
    pines, beside a ditch: the 16 m pieces at (872, 2380), (-3097, -1568) or (-1086, -846) that came out as sidewalk
    slabs across the street; tools/review/suelo measures them) or when the measured outline barely covers it."""
    import ct1m as ct1m_mod
    import shapely
    from shapely.geometry import box, LineString
    from shapely.ops import unary_union, polygonize
    CT = get_ct1m()
    if not CT or asphalt.is_empty:
        return asphalt
    curbs = np.array(ct1m_mod.lines2d(CT, ('COM_17', 'COM_03')), dtype=object)
    ctree = shapely.STRtree(curbs)
    bb = [g for p in osmmod.polys_of(blocks) for g in [p.exterior] + list(p.interiors)] if blocks is not None else []
    bgeoms = np.array(bb, dtype=object)
    btree = shapely.STRtree(bgeoms) if len(bgeoms) else None
    shapely.prepare(asphalt)
    ax_lines = np.array([a for a, c in axes], dtype=object) if axes else None
    ax_cls = [c for a, c in axes] if axes else None
    atree = shapely.STRtree(ax_lines) if axes else None
    x0, z0, x1, z1 = asphalt.bounds
    pieces = []
    stat = collections.Counter()
    for tz in np.arange(np.floor(z0 / tile) * tile, z1, tile):
        for tx in np.arange(np.floor(x0 / tile) * tile, x1, tile):
            T = box(tx, tz, tx + tile, tz + tile)
            A = asphalt.intersection(T)
            if A.is_empty or A.area < 1.0:
                continue
            ci = ctree.query(T)
            if not len(ci):
                pieces.append(A); stat['tiles without curbs'] += 1
                continue
            lines = [shapely.intersection(c, T.buffer(0.5)) for c in curbs[ci]]
            cu = unary_union(lines)
            if btree is not None:
                lines += [shapely.intersection(g, T.buffer(0.5)) for g in bgeoms[btree.query(T)]]
            for k in np.arange(tx, tx + tile + 0.1, cell):
                lines.append(LineString([(k, tz - 0.5), (k, tz + tile + 0.5)]))
            for k in np.arange(tz, tz + tile + 0.1, cell):
                lines.append(LineString([(tx - 0.5, k), (tx + tile + 0.5, k)]))
            net = unary_union([g for g in lines if not g.is_empty])
            cub = cu.buffer(0.08)
            shapely.prepare(cub)
            faces = []
            for f in polygonize(net):
                if not f.intersects(A):
                    continue
                f = f.intersection(T)
                if f.is_empty or f.area < 0.01:
                    continue
                for g in osmmod.polys_of(f):
                    faces.append(g)
            dh = _curb_side_heights(faces, cub, LID) if LID is not None else np.full(len(faces), np.nan)
            Awide = None
            for f, h in zip(faces, dh):
                cov = f.intersection(A).area / f.area
                raised, lowered = np.isfinite(h) and h > 0.05, np.isfinite(h) and h < -0.05
                whole = cov >= 0.25 if lowered else (cov >= 0.5 and not raised)
                if atree is not None and not whole:
                    # would be dropped or cut back to the measured outline: unless a road axis runs through it
                    edge = f.boundary.intersection(cub)
                    if not edge.is_empty and edge.length < 0.85 * f.boundary.length and _axis_through(f, edge, ax_lines, ax_cls, atree):
                        # whole only when its curbs are the outline (nothing of it farther than 2.5 m from the measured
                        # carriageway): a piece open towards a field or a yard would spill over them, so that one
                        # keeps the measured outline
                        if Awide is None:
                            Awide = A.buffer(2.5, quad_segs=2)
                        whole = cov >= 0.25 and f.difference(Awide).area <= max(1.0, 0.03 * f.area)
                        pieces.append(f if whole else f.intersection(A))
                        stat['carriageway (axis through)' if whole else 'carriageway (axis through), measured outline'] += 1
                        continue
                if np.isfinite(h) and h > 0.05:
                    stat['raised (sidewalk, island)'] += 1          # higher than the far side of its curbs
                elif np.isfinite(h) and h < -0.05:
                    if cov >= 0.25:
                        pieces.append(f); stat['lowered, adopted'] += 1
                    else:
                        pieces.append(f.intersection(A)); stat['lowered, kept measured'] += 1
                elif cov >= 0.5:
                    pieces.append(f); stat['adopted'] += 1
                elif f.boundary.intersection(cub).length >= 1.0:
                    stat['dropped beyond curb'] += 1
                else:
                    pieces.append(f.intersection(A)); stat['kept measured'] += 1
    out = unary_union([p for p in pieces if not p.is_empty]).buffer(0.02).buffer(-0.02)
    log('asphalt snapped to curbs', dict(stat), 'area %.0f → %.0f m2' % (asphalt.area, out.area))
    return out


def ct1m_crossings(CT, osm_crossings):
    """Zebra crossings from the AMB 1:1000 map: each pas de vianants (COM_51) is drawn as its two edges across
    the road; pair parallel, overlapping edges 1.8–7 m apart. Inside the map coverage they replace OSM nodes.
    Returns (x, z, road angle, width across, kind 3, depth along the road)."""
    import ct1m as ct1m_mod
    from shapely.prepared import prep
    from scipy.spatial import cKDTree
    segs = []
    for ln in ct1m_mod.lines2d(CT, ('COM_51',)):
        c = np.asarray(ln.coords, np.float64)
        chord = np.hypot(*(c[-1] - c[0]))
        if len(c) == 2 or (ln.length > 0 and chord / ln.length > 0.96):
            if chord >= 1.5:
                segs.append((c[0], c[-1]))
        else:
            for k in range(len(c) - 1):
                if np.hypot(*(c[k + 1] - c[k])) >= 1.5:
                    segs.append((c[k], c[k + 1]))
    if not segs:
        return osm_crossings
    A = np.array([a for a, b in segs]); B = np.array([b for a, b in segs])
    M = (A + B) / 2; D = B - A; L = np.hypot(D[:, 0], D[:, 1]); U = D / L[:, None]
    kd = cKDTree(M)
    cand = []
    for i, js in enumerate(kd.query_ball_point(M, 9.0)):
        for j in js:
            if j <= i or abs(U[i] @ U[j]) < 0.978:          # 12 degrees
                continue
            v = M[j] - M[i]
            d = abs(U[i, 0] * v[1] - U[i, 1] * v[0])
            if not 1.8 <= d <= 7.0:
                continue
            pj = sorted(((A[j] - M[i]) @ U[i], (B[j] - M[i]) @ U[i]))
            lo, hi = max(-L[i] / 2, pj[0]), min(L[i] / 2, pj[1])
            if hi - lo < 0.5 * min(L[i], L[j]):
                continue
            cand.append((d, i, j, lo, hi))
    cand.sort()
    used = np.zeros(len(segs), bool)
    out = []
    for d, i, j, lo, hi in cand:
        if used[i] or used[j]:
            continue
        used[i] = used[j] = True
        v = M[j] - M[i]
        nrm = np.array([-U[i, 1], U[i, 0]])
        if nrm @ v < 0:
            nrm = -nrm
        c = M[i] + U[i] * (lo + hi) / 2 + nrm * d / 2
        out.append((float(c[0]), float(c[1]), math.atan2(nrm[1], nrm[0]), float(hi - lo), 3, float(d)))
    cov = prep(ct1m_mod.coverage(RAW))
    from shapely.geometry import Point
    keep = [c for c in osm_crossings if not cov.contains(Point(c[0], c[1]))]
    log('ct1m crossings', len(out), 'edges unpaired', int((~used).sum()), 'osm kept outside coverage', len(keep))
    return keep + out


def get_lowveg():
    """Hedge / bush mask on the LiDAR grid (bool, packed in the cache)."""
    path = os.path.join(CACHE, 'lowveg.npz')
    LID = load_lidar()
    if LID is None:
        return None
    if os.path.exists(path) and 'lowveg' not in STEPS:
        z = np.load(path)
        return np.unpackbits(z['m'], count=LID.H * LID.W).reshape(LID.H, LID.W).astype(bool)
    from PIL import Image, ImageDraw
    import ortho as orthomod, ct1m as ct1m_mod
    log('low vegetation: block mask')
    with open(os.path.join(CACHE, 'buildings_recs.pkl'), 'rb') as fh:
        recs = pickle.load(fh)
    img = Image.new('L', (LID.W, LID.H), 0); d = ImageDraw.Draw(img)
    P = lambda c: [((x - LID.X0) / LID.res, (z - LID.Z0) / LID.res) for x, z in c]
    for poly, roof, style, height, ni in recs:
        d.polygon(P(poly.buffer(0.5).exterior.coords), fill=255)
    CT = get_ct1m()
    if CT:
        for ln in ct1m_mod.lines2d(CT, ('CON_14', 'CON_15', 'CON_16', 'CON_17', 'CON_20', 'COM_16', 'CON_32', 'CON_09')):
            d.line(P(ln.coords), fill=255, width=3)
    # vehicles placed by the cars step (forward = (cos h, sin h)): a parked car is never a bush
    cpath = os.path.join(OUT, 'cars.bin.gz')
    if os.path.exists(cpath):
        import pack
        C = pack.load(cpath)['arrays']['cars'].reshape(-1, 7)
        for x, z, hd, t, rnd, ln, hh in C:
            fx, fz = math.cos(hd) * (ln / 2 + 0.3), math.sin(hd) * (ln / 2 + 0.3)
            sx, sz = -math.sin(hd) * 1.25, math.cos(hd) * 1.25
            d.polygon(P([(x + fx + sx, z + fz + sz), (x + fx - sx, z + fz - sz), (x - fx - sx, z - fz - sz), (x - fx + sx, z - fz + sz)]), fill=255)
    block = np.asarray(img) > 0
    del img
    # planters and gardens surveyed by the AMB map (VEG_06 jardí, VEG_07 parterre): bushes live there
    img = Image.new('L', (LID.W, LID.H), 0); d = ImageDraw.Draw(img)
    if CT:
        for cas, items in CT.items():
            if not cas.startswith(('VEG_06', 'VEG_07')):
                continue
            for it in items:
                W = it[1]
                if it[0] == 'pt' or len(W) < 2:
                    continue
                c = P(W[:, [0, 2]])
                if len(W) > 3 and np.allclose(W[0, [0, 2]], W[-1, [0, 2]], atol=0.05):
                    d.polygon(c, fill=255)
                d.line(c, fill=255, width=3)
    hint = np.asarray(img) > 0
    del img
    m = lidar_mod.detect_low_veg(LID, lambda j0, i0, h, w: block[j0:j0 + h, i0:i0 + w], orthomod.Ortho(RAW),
                                 hint_fn=lambda j0, i0, h, w: hint[j0:j0 + h, i0:i0 + w], log=log)
    np.savez_compressed(path, m=np.packbits(m.ravel()))
    log('low vegetation area %.0f m2' % (m.sum() * LID.res ** 2))
    return m


def raster_mask(geom, LID):
    """Bool raster of a (multi)polygon on the LiDAR grid."""
    from PIL import Image, ImageDraw
    img = Image.new('L', (LID.W, LID.H), 0); d = ImageDraw.Draw(img)
    P = lambda c: [((x - LID.X0) / LID.res, (z - LID.Z0) / LID.res) for x, z in c]
    polys = osmmod.polys_of(geom)
    for p in polys:
        d.polygon(P(p.exterior.coords), fill=255)
    for p in polys:
        for r in p.interiors:
            d.polygon(P(r.coords), fill=0)
    return np.asarray(img) > 0


def lowveg_polys(region_m, asph_m, LV, LID, tile=512):
    """Hedge / bush patches of the LiDAR mask inside the street space (bool rasters on the LiDAR grid).
    Returns [(polygon, is_median)]: a median / island patch lies on the carriageway with road all around it."""
    from scipy import ndimage
    from shapely.geometry import box
    from shapely.ops import unary_union
    out = []
    for tj in range(0, LID.H, tile):
        for ti in range(0, LID.W, tile):
            h, w = min(tile, LID.H - tj), min(tile, LID.W - ti)
            m = LV[tj:tj + h, ti:ti + w]
            if not m.any():
                continue
            rm = region_m[tj:tj + h, ti:ti + w]
            mm = ndimage.binary_closing(m & rm, iterations=1) & rm
            if not mm.any():
                continue
            am = asph_m[tj:tj + h, ti:ti + w]
            lab, n = ndimage.label(mm)
            bx0, bz0 = LID.X0 + ti * LID.res, LID.Z0 + tj * LID.res
            for k, sl in enumerate(ndimage.find_objects(lab), 1):
                comp = lab[sl] == k
                if comp.sum() < 6:
                    continue
                # median test on a padded window
                j0, j1 = max(0, sl[0].start - 4), min(h, sl[0].stop + 4); i0, i1 = max(0, sl[1].start - 4), min(w, sl[1].stop + 4)
                c2 = np.zeros((j1 - j0, i1 - i0), bool)
                c2[sl[0].start - j0:sl[0].stop - j0, sl[1].start - i0:sl[1].stop - i0] = comp
                a2 = am[j0:j1, i0:i1]
                ring = ndimage.binary_dilation(c2, iterations=3) & ~ndimage.binary_dilation(c2, iterations=1)
                is_med = c2.sum() >= 8 and a2[c2].mean() > 0.6 and ring.any() and a2[ring].mean() > 0.85
                boxes = []
                for r_ in range(comp.shape[0]):
                    row = comp[r_]
                    if not row.any():
                        continue
                    edges = np.flatnonzero(np.diff(np.r_[0, row.astype(np.int8), 0]))
                    zb = bz0 + (sl[0].start + r_) * LID.res
                    for a, b in zip(edges[::2], edges[1::2]):
                        boxes.append(box(bx0 + (sl[1].start + a) * LID.res, zb, bx0 + (sl[1].start + b) * LID.res, zb + LID.res))
                g = unary_union(boxes).buffer(0.2, join_style=2).buffer(-0.2, join_style=2).simplify(0.2)
                if not g.is_empty:
                    out.append((g, bool(is_med)))
    return out


def ct1m_medians(CT, asphalt, LV, LID):
    """Planted medians from the AMB map: a parterre line (VEG_07) running inside the carriageway with road on
    both sides. Side and width of the planter from the LiDAR hedge mask across the line (default 1.6 m).
    Returns [(polygon, centreline, width)]; a planter box comes as (polygon, centreline or None if nothing grows
    in it, width, the carriageway behind its kerb side or None, True if it is a garden rather than a planter)."""
    import shapely, ct1m as ct1m_mod
    from shapely.ops import substring
    from shapely.geometry import LineString, Polygon
    shapely.prepare(asphalt)
    offs = np.arange(-2.0, 2.01, 0.25)
    out = []
    st = collections.Counter()
    for ln in ct1m_mod.lines2d(CT, ('VEG_07',)):
        if ln.length < 4 or not asphalt.intersects(ln):
            st['off road'] += 1
            continue
        n = max(3, int(ln.length / 1.5))
        ss = np.linspace(0, ln.length, n)
        P = np.array([ln.interpolate(s_).coords[0] for s_ in ss])
        A = np.array([ln.interpolate(max(0, s_ - 0.5)).coords[0] for s_ in ss]); B = np.array([ln.interpolate(min(ln.length, s_ + 0.5)).coords[0] for s_ in ss])
        T = B - A; T /= np.maximum(np.hypot(T[:, 0], T[:, 1]), 1e-6)[:, None]
        N = np.stack([-T[:, 1], T[:, 0]], 1)
        both = shapely.contains_xy(asphalt, P[:, 0] + N[:, 0] * 2.8, P[:, 1] + N[:, 1] * 2.8) & shapely.contains_xy(asphalt, P[:, 0] - N[:, 0] * 2.8, P[:, 1] - N[:, 1] * 2.8)
        if both.mean() < 0.3:
            st['not between carriageways'] += 1
            continue
        # a parterre drawn as a box (a closed outline, or three sides of one whose fourth side is the kerb it
        # stands against) is the bed itself: the planter is what the line encloses, not a strip along the line
        # (a strip made a tree pit between two parking spaces into a 5 x 7 m horseshoe with asphalt inside)
        c_ = np.array(ln.coords)[:, :2]
        gap = float(np.hypot(*(c_[0] - c_[-1])))
        if len(c_) >= 3 and gap < 0.6 * ln.length:
            box = Polygon(c_)
            if not box.is_valid:
                box = box.buffer(0)
            if box.geom_type == 'Polygon' and box.area >= 1.5:
                q_ = np.array(box.minimum_rotated_rectangle.exterior.coords)[:4]
                e0, e1 = q_[1] - q_[0], q_[2] - q_[1]
                l0, l1 = float(np.hypot(*e0)), float(np.hypot(*e1))
                (a_, ea) = (l0, e0) if l0 >= l1 else (l1, e1)
                b_ = min(l0, l1)
                # only where the map has carriageway inside the box: an arc of a roundabout's rim or the edge of a
                # garden block also closes into a compact shape, but what it encloses is already open ground
                if b_ >= 0.9 and a_ <= 30.0 and box.area >= 0.6 * a_ * b_ and asphalt.intersection(box).area >= 0.5 * box.area:
                    gx, gz = np.meshgrid(np.arange(box.bounds[0], box.bounds[2] + 0.01, 0.5), np.arange(box.bounds[1], box.bounds[3] + 0.01, 0.5))
                    gx, gz = gx.ravel(), gz.ravel()
                    kin = shapely.contains_xy(box, gx, gz)
                    # a big box is a garden (the island of a roundabout, a square with its fountain), not a planter:
                    # it only stops being carriageway, and stays open ground with whatever grows on it
                    big = box.area > 40.0
                    planted = False
                    if kin.any() and not big:
                        j, i = LID.ij(gx[kin], gz[kin])
                        ok = (j >= 0) & (j < LID.H) & (i >= 0) & (i < LID.W)
                        planted = bool(ok.any() and LV[j[ok], i[ok]].mean() > 0.25)
                    cl_ = None
                    if planted:                          # the hedge fills the bed: its axis is the long axis of the box
                        c0 = np.array(box.minimum_rotated_rectangle.centroid.coords[0]); u_ = ea / a_
                        cl_ = LineString([c0 - u_ * (a_ / 2 - 0.15), c0 + u_ * (a_ / 2 - 0.15)])
                    # an open side is the kerb the box stands against: no lane runs behind it
                    plug = None
                    if gap > 0.5:
                        m_ = (c_[0] + c_[-1]) / 2; g_ = c_[0] - c_[-1]
                        nr = np.array([-g_[1], g_[0]]) / gap
                        if np.dot(nr, m_ - np.array(box.centroid.coords[0])) < 0:
                            nr = -nr
                        ds_ = np.arange(0.4, 3.21, 0.3)
                        on = shapely.contains_xy(asphalt, m_[0] + nr[0] * ds_, m_[1] + nr[1] * ds_)
                        if not on.all():
                            d_ = float(ds_[int(np.argmin(on))]) + 0.3
                            plug = Polygon([c_[-1], c_[0], c_[0] + nr * d_, c_[-1] + nr * d_])
                            st['boxes against a kerb'] += 1
                    st['gardens' if big else 'boxes planted' if planted else 'boxes bare'] += 1
                    out.append((box, cl_, float(np.clip(b_, 1.0, 3.0)), plug, big))
                    continue
        st['medians'] += 1
        # vegetation profile across the line
        prof = np.zeros(len(offs))
        for q, o in enumerate(offs):
            X = P[:, 0] + N[:, 0] * o; Z = P[:, 1] + N[:, 1] * o
            j, i = LID.ij(X, Z)
            ok = (j >= 0) & (j < LID.H) & (i >= 0) & (i < LID.W)
            prof[q] = LV[j[ok], i[ok]].mean() if ok.any() else 0
        veg = prof > max(0.2, prof.max() * 0.45)
        c0 = int(np.argmin(np.abs(offs)))
        if veg.any():
            # contiguous vegetated run nearest to the line
            idx = np.flatnonzero(veg); k0 = idx[np.argmin(np.abs(idx - c0))]
            a = b = k0
            while a > 0 and veg[a - 1]: a -= 1
            while b < len(offs) - 1 and veg[b + 1]: b += 1
            lo, hi = offs[a] - 0.25, offs[b] + 0.25
            if lo > 0.3 or hi < -0.3:            # vegetation not touching the line: planter edge on the line
                lo, hi = (0.0, max(hi, 1.0)) if lo > 0 else (min(lo, -1.0), 0.0)
        else:
            lo, hi = -0.8, 0.8
        w = float(np.clip(hi - lo, 1.0, 3.0)); c = float((hi + lo) / 2)
        # runs of stations with road on both sides
        k = 0
        while k < len(ss):
            if not both[k]:
                k += 1; continue
            k1 = k
            while k1 + 1 < len(ss) and both[k1 + 1]:
                k1 += 1
            s0, s1 = max(0.0, ss[k] - 0.75), min(ln.length, ss[k1] + 0.75)
            if s1 - s0 >= 4:
                part = substring(ln, s0, s1)
                cl = part.offset_curve(c) if abs(c) > 0.05 else part
                if cl.geom_type == 'MultiLineString':
                    from shapely.ops import linemerge
                    cl = linemerge(cl)
                for cl_ in osmmod.lines_of(cl):          # a long, bent line can offset into several pieces
                    if cl_.length < 3:
                        continue
                    poly = cl_.buffer(w / 2, cap_style='flat', join_style='mitre', mitre_limit=2.0)
                    if not poly.is_empty:
                        out.append((poly, cl_, w))
            k = k1 + 1
    log('  ct1m median lines', dict(st))
    return out


def get_ct1m():
    """AMB 1:1000 topographic map features (tools/mapbuild/ct1m.py), or None if not downloaded."""
    import ct1m as ct1m_mod
    d = os.path.join(RAW, 'ct1m')
    if not os.path.isdir(d):
        return None
    n = len([c for c in os.listdir(d) if os.path.exists(os.path.join(d, c, '.ok'))])
    if not n:
        return None
    return cached('ct1m_%d' % n, lambda: ct1m_mod.load(RAW, ct1m_mod.USED))


def load_lidar():
    """ICGC LiDAR AMB 2022 grids if downloaded (tools/mapbuild/cog.py), else None."""
    global lidar_mod
    import lidar as lidar_mod
    if not os.path.exists(os.path.join(RAW, 'lidar', 'dtm050.npy')):
        log('no lidar grids, using floor-count heights')
        return None
    return lidar_mod.Lidar(RAW)


lidar_mod = None


def retaining_feet(xs, zs, h):
    """Retaining walls (AMB 1:1000 CON_14) more than 0.8 m tall: the 4 m terrain grid ramps across them (a slope up the
    wall in front of it, a trough behind). Each grid cell such a wall crosses from side to side gets a record
    (i, j, lx, lz, c): the wall line lx*x + lz*z = c, (lx, lz) the unit normal towards the low side. Its corner nodes
    take the street level in front and the upper ground behind; at runtime (src/world/heightfield.js) the cell is two
    flat pieces split on the wall line, the street and the terrace, and the wall stands between them.
    Returns the adjusted grid and the records (float32, n x 5)."""
    CT = get_ct1m(); LID = load_lidar()
    if not CT or LID is None:
        return h, np.zeros((0, 5), np.float32)
    st = terrain.NEAR_STEP; x0, z0 = float(xs[0]), float(zs[0]); NX, NZ = len(xs), len(zs)
    per = collections.defaultdict(list)        # cell key -> [(coverage m, step, lx, lz, c, lo, hi)]
    nseg = 0
    for cas, items in CT.items():
        if not cas.startswith('CON_14'):
            continue
        field = cas.endswith('_C')
        for it in items:
            if it[0] == 'pt' or len(it[1]) < 2:
                continue
            W = np.asarray(it[1], np.float64)
            for a, b in zip(W[:-1], W[1:]):
                L = math.hypot(b[0] - a[0], b[2] - a[2])
                if L < 0.5:
                    continue
                tx, tz = (b[0] - a[0]) / L, (b[2] - a[2]) / L
                nx_, nz_ = -tz, tx
                n = max(2, int(L / 0.25) + 1)
                t = np.linspace(0, 1, n)
                px = a[0] + (b[0] - a[0]) * t; pz = a[2] + (b[2] - a[2]) * t; py = a[1] + (b[1] - a[1]) * t
                dl = LID.terrain(px + nx_ * 1.2, pz + nz_ * 1.2); dr = LID.terrain(px - nx_ * 1.2, pz - nz_ * 1.2)
                if not (np.isfinite(dl) & np.isfinite(dr)).any():
                    continue
                sg = 1.0 if np.nanmean(dl - dr) > 0 else -1.0       # +n is the high side when sg = 1
                hi = np.fmax.reduce([LID.terrain(px + sg * nx_ * o, pz + sg * nz_ * o) for o in (1.2, 2.0, 3.0, 4.0)])
                if not field:
                    hi = np.where(np.isfinite(py) & (py > np.fmax(dl, dr)), np.fmin(hi, py), hi)
                lo = np.fmin(LID.terrain(px - sg * nx_ * 1.2, pz - sg * nz_ * 1.2), LID.terrain(px - sg * nx_ * 2.0, pz - sg * nz_ * 2.0))
                stp = hi - lo
                if not np.isfinite(stp).any() or np.nanmedian(stp) < 0.8:
                    continue
                nseg += 1
                lx, lz = -sg * nx_, -sg * nz_
                c = lx * a[0] + lz * a[2]
                # cell membership at 5 cm, so a wall clipping a cell corner by a few cm still claims that cell (left
                # as an ordinary ramp it would rise to the terrace node in front of the wall)
                n2 = max(2, int(L / 0.05) + 1)
                t2 = np.linspace(0, 1, n2)
                fx = a[0] + (b[0] - a[0]) * t2; fz = a[2] + (b[2] - a[2]) * t2
                ci = np.floor((fx - x0) / st).astype(int); cj = np.floor((fz - z0) / st).astype(int)
                dlen = L / (n2 - 1)
                acc = {}
                kk = np.clip(np.round(t2 * (n - 1)).astype(int), 0, n - 1)
                for k in range(n2):
                    i, j = int(ci[k]), int(cj[k])
                    if not (0 <= i < NX - 1 and 0 <= j < NZ - 1) or not np.isfinite(stp[kk[k]]):
                        continue
                    e = acc.setdefault(j * NX + i, [0.0, [], [], [], (fx[k], fz[k]), None])
                    e[0] += dlen; e[1].append(stp[kk[k]]); e[2].append(lo[kk[k]]); e[3].append(hi[kk[k]]); e[5] = (fx[k], fz[k])
                for key, (cov, sv, lv, hv, pin, pout) in acc.items():   # pin / pout: where the segment enters / leaves the cell
                    per[key].append((cov, float(np.median(sv)), lx, lz, c, float(np.median(lv)), float(np.median(hv)), pin, pout))
    recs = []; rlh = []
    stat = collections.Counter()
    h_in = h; h = h.copy()
    for key, lst in per.items():
        j, i = divmod(key, NX)
        best = max(lst, key=lambda r: r[0] * r[1])
        X0, Z0 = x0 + i * st, z0 + j * st
        # the pieces of the same wall in this cell (a polyline bends inside cells: its segments have different lines,
        # compared by their offset at the cell centre, not by c) and the chord from where it enters to where it leaves
        cx, cz = X0 + st / 2, Z0 + st / 2
        ob = best[2] * cx + best[3] * cz - best[4]
        grp = [r for r in lst if r[2] * best[2] + r[3] * best[3] > 0.9 and abs(r[2] * cx + r[3] * cz - r[4] - ob) < 0.8]
        tx, tz = -best[3], best[2]
        P = [r[7] for r in grp] + [r[8] for r in grp]
        tt = [p[0] * tx + p[1] * tz for p in P]
        pa, pb = P[int(np.argmin(tt))], P[int(np.argmax(tt))]
        L = math.hypot(pb[0] - pa[0], pb[1] - pa[1])
        if L > 0.5:
            lx, lz = -(pb[1] - pa[1]) / L, (pb[0] - pa[0]) / L
            if lx * best[2] + lz * best[3] < 0:
                lx, lz = -lx, -lz
            c = lx * pa[0] + lz * pa[1]
        else:
            lx, lz, c = best[2], best[3], best[4]
        wsum = sum(r[0] for r in grp)
        lo = sum(r[0] * r[5] for r in grp) / wsum; hi = sum(r[0] * r[6] for r in grp) / wsum
        # the wall must cross the whole cell: coverage of its pieces vs the chord of the line through the cell
        pts = []
        for (ax, az, bx, bz) in ((X0, Z0, X0 + st, Z0), (X0 + st, Z0, X0 + st, Z0 + st), (X0 + st, Z0 + st, X0, Z0 + st), (X0, Z0 + st, X0, Z0)):
            sa, sb = lx * ax + lz * az - c, lx * bx + lz * bz - c
            if (sa >= 0) != (sb >= 0):
                f = sa / (sa - sb); pts.append((ax + (bx - ax) * f, az + (bz - az) * f))
        if len(pts) < 2:
            stat['line misses cell'] += 1; continue
        chord = max(math.hypot(p[0] - q[0], p[1] - q[1]) for p in pts for q in pts)
        cov = wsum
        if cov < min(0.8 * chord, chord - 0.12):
            stat['partly crossed (wall end / bend)'] += 1; continue
        recs.append((i, j, lx, lz, c)); rlh.append((lo, hi))
        stat['cells'] += 1
    # corner nodes: the street level in front, the upper ground behind, both measured locally (the DTM smears down the
    # wall face, so the lowest ground 0-2 m in front / the highest 0-3 m behind, bounded by the wall's own foot and
    # top); near a wall's end the ground behind is low again and the node stays put
    R = np.array(recs, np.float64).reshape(-1, 5); LH = np.array(rlh, np.float64).reshape(-1, 2)
    if len(R):
        ci_, cj_ = R[:, 0].astype(int), R[:, 1].astype(int)
        for di, dj in ((0, 0), (1, 0), (0, 1), (1, 1)):
            ii, jj = ci_ + di, cj_ + dj
            X, Z = x0 + ii * st, z0 + jj * st
            sd = R[:, 2] * X + R[:, 3] * Z - R[:, 4]
            fr = sd >= 0
            sg = np.where(fr, 1.0, -1.0)
            smp = np.stack([LID.terrain(X + sg * R[:, 2] * o, Z + sg * R[:, 3] * o) for o in (0.0, 1.0, 2.0, 3.0)])
            vf = np.fmax(np.nanmin(np.where(np.isfinite(smp[:3]), smp[:3], np.inf), 0), LH[:, 0] - 0.3)
            vb = np.fmin(np.nanmax(np.where(np.isfinite(smp), smp, -np.inf), 0), LH[:, 1] + 0.3)
            okf = fr & np.isfinite(vf); okb = ~fr & np.isfinite(vb)
            np.minimum.at(h, (jj[okf], ii[okf]), vf[okf])
            np.maximum.at(h, (jj[okb], ii[okb]), vb[okb])
    # cells left as ordinary ramps between a raised and a lowered node (a wall clipping a corner, a bend, the last
    # metres of a wall): split on a neighbouring record's line when it puts every raised node behind and every
    # lowered node in front, else they would stand as steep fins along the wall
    if len(R):
        d = h - h_in
        def rng_(a):
            q = np.stack([a[:-1, :-1], a[:-1, 1:], a[1:, :-1], a[1:, 1:]]); return q.max(0) - q.min(0)
        isrec = np.zeros((NZ - 1, NX - 1), bool); isrec[R[:, 1].astype(int), R[:, 0].astype(int)] = True
        fin = ~isrec & (rng_(h) - rng_(h_in) > 0.8)
        lut = {(int(a), int(b)): k for k, (a, b) in enumerate(R[:, :2])}
        add = []
        for j, i in zip(*np.nonzero(fin)):
            cs = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
            best = None
            for di in (-1, 0, 1):
                for dj in (-1, 0, 1):
                    k = lut.get((i + di, j + dj))
                    if k is None:
                        continue
                    lx, lz, c = R[k, 2:5]
                    sv = [lx * (x0 + a * st) + lz * (z0 + b * st) - c for a, b in cs]
                    if min(sv) >= 0 or max(sv) < 0:
                        continue
                    if any((d[b, a] < -0.3 and v < -0.05) or (d[b, a] > 0.3 and v > 0.05) for (a, b), v in zip(cs, sv)):
                        continue
                    m = min(abs(v) for v in sv)
                    if best is None or m < best[0]:
                        best = (m, (i, j, lx, lz, c))
            if best:
                add.append(best[1])
        stat['split from a neighbour (corner / bend)'] = len(add)
        if add:
            R = np.vstack([R, np.array(add, np.float64)])
            isrec[np.array([a[1] for a in add], int), np.array([a[0] for a in add], int)] = True
        # what is still a steep ramp next to a wall (its ends, gaps between CT1M pieces): its moved corners go back
        # to the plain grid height, raised ones first (a ramp as before, never a fin). Record cells sharing such a
        # corner keep their split; their piece on that side slopes to it.
        for it in range(3):
            rh = rng_(h)
            fin = ~isrec & (rh - rng_(h_in) > 0.8) & (rh > 2.0)
            if not fin.any():
                break
            fj, fi = np.nonzero(fin)
            for dj, di in ((0, 0), (0, 1), (1, 0), (1, 1)):
                jj, ii = fj + dj, fi + di
                m = (h[jj, ii] > h_in[jj, ii] + 0.05) if it == 0 else (np.abs(h[jj, ii] - h_in[jj, ii]) > 0.05)
                h[jj[m], ii[m]] = h_in[jj[m], ii[m]]
            stat['fin corners reset, pass %d' % it] = int(fin.sum())
    log('retaining walls > 0.8 m: segments', nseg, dict(stat))
    return h, R.astype(np.float32)


def step_terrain():
    o = get_osm()
    d = load_dem()
    log('terrain near')
    xs, zs, h, seam, sea, raw = terrain.build_near(d, o, load_lidar(), log)
    log('near grid', h.shape, float(h.min()), float(h.max()))
    h, feet = retaining_feet(xs, zs, h)
    write_gz(os.path.join(OUT, 'feet.bin.gz'), feet.astype(np.float32).tobytes())
    log('terrain far')
    fxs, fzs, fh = terrain.build_far(d)
    meta = {
        'near': {'x0': float(xs[0]), 'z0': float(zs[0]), 'step': terrain.NEAR_STEP, 'nx': len(xs), 'nz': len(zs)},
        'far': {'x0': float(fxs[0]), 'z0': float(fzs[0]), 'step': terrain.FAR_STEP, 'nx': len(fxs), 'nz': len(fzs)},
        'offset': terrain.H_OFFSET, 'scale': terrain.H_SCALE,
        'feet': int(len(feet)),      # feet.bin.gz: retaining-wall cells (i, j, lx, lz, c) float32
    }
    write_gz(os.path.join(OUT, 'height_near.bin.gz'), terrain.encode_u16(h).tobytes())
    write_gz(os.path.join(OUT, 'height_far.bin.gz'), terrain.encode_u16(fh).tobytes())
    json.dump(meta, open(os.path.join(OUT, 'terrain.json'), 'w'), indent=1)
    with open(os.path.join(CACHE, 'terrain_arrays.pkl'), 'wb') as f:
        pickle.dump({'xs': xs, 'zs': zs, 'h': h, 'seam': seam, 'sea': sea, 'feet': feet}, f, protocol=pickle.HIGHEST_PROTOCOL)
    # debug hillshade
    from PIL import Image
    gy, gx = np.gradient(h, terrain.NEAR_STEP)
    sh = np.clip(0.55 - gx * 0.9 - gy * 0.9, 0, 1)
    col = np.where(seam[..., None], np.array([40, 90, 150]) * (0.6 + 0.4 * np.clip(1 + h[..., None] / 22, 0, 1)), np.stack([150 + h * 0.15, 160 + h * 0.05, 120 + 0 * h], -1) * sh[..., None] * 1.4)
    Image.fromarray(np.clip(col, 0, 255).astype(np.uint8)).resize((875, 1000)).save(os.path.join(DEBUG, 'terrain.png'))
    log('terrain done')


if want('terrain'):
    step_terrain()


def terrain_sampler():
    with open(os.path.join(CACHE, 'terrain_arrays.pkl'), 'rb') as f:
        T = pickle.load(f)
    xs, zs, h = T['xs'], T['zs'], T['h']
    from scipy import ndimage
    def sample(x, z):
        c = (np.asarray(x) - xs[0]) / terrain.NEAR_STEP
        r = (np.asarray(z) - zs[0]) / terrain.NEAR_STEP
        return ndimage.map_coordinates(h, [r, c], order=1, mode='nearest')
    return sample, T


def load_landmarks():
    """tools/mapbuild/landmarks.json: hand-built landmarks (church, town hall, ...) measured on the LiDAR and checked
    against Street View. Each one replaces the generic Catastro pieces inside its `drop` area by its own parts.
    Coordinates are in the landmark's frame: u along `ang` (degrees, world x-z), v to its left."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'landmarks.json')
    if not os.path.exists(path):
        return []
    from shapely.geometry import Polygon as _P
    with open(path, encoding='utf-8') as fh:
        L = json.load(fh).get('landmarks', [])
    out = []
    for lm in L:
        cx, cz = lm['frame']['c']; a = math.radians(lm['frame']['ang'])
        ux, uz, vx, vz = math.cos(a), math.sin(a), -math.sin(a), math.cos(a)
        W = lambda u, v: (cx + u * ux + v * vx, cz + u * uz + v * vz)
        def shape(d):
            if 'rect' in d:
                u0, u1, v0, v1 = d['rect']
                return _P([W(u0, v0), W(u1, v0), W(u1, v1), W(u0, v1)])
            if 'oct' in d or 'ngon' in d:
                u, v, r = d.get('oct') or d['ngon'][:3]
                n = 8 if 'oct' in d else int(d['ngon'][3])
                return _P([W(u + r * math.cos((k + 0.5) * 2 * math.pi / n), v + r * math.sin((k + 0.5) * 2 * math.pi / n)) for k in range(n)])
            return _P([W(u, v) for u, v in d['poly']])
        lm = dict(lm)
        lm['_W'] = W; lm['_axis'] = a
        lm['_drop'] = shape(lm['drop'])
        lm['_parts'] = []
        for d in lm['parts']:
            d = dict(d); d['_poly'] = shape(d)
            d['_facades'] = [(W(*f['at']), f['sheet']) for f in d.get('facades', [])]
            lm['_parts'].append(d)
        out.append(lm)
    return out


def step_buildings():
    import buildings as B, ortho as orthomod, pack
    from shapely.geometry import box, Point, LineString
    from shapely.strtree import STRtree
    o = get_osm()
    region = box(geo.DET_X0 + 500, geo.DET_Z0 + 500, geo.DET_X1 - 500, geo.DET_Z1 - 500)
    log('catastro parse')
    pieces, binfo = cached('catastro', lambda: B.load_catastro(RAW, region))
    log('pieces', len(pieces), 'buildings', len(binfo))
    log('osm buildings')
    ob = B.osm_buildings(o)
    log('osm polys', len(ob))
    tree = STRtree([p for t, p in ob])
    # OSM buildings not covered by catastro → add (levels tag or default)
    ctree = STRtree([p['poly'] for p in pieces])
    extra = 0
    for i, (t, p) in enumerate(ob):
        if 'building:part' in t:
            continue
        hits = ctree.query(p, predicate='intersects')
        cov = sum(pieces[j]['poly'].intersection(p).area for j in hits) if len(hits) else 0
        if cov < 0.3 * p.area and region.intersects(p):
            try:
                lv = int(float(t.get('building:levels', '0')))
            except ValueError:
                lv = 0
            if lv > 25:
                lv = 0
            if lv <= 0:
                lv = {'house': 2, 'detached': 2, 'apartments': 5, 'residential': 4, 'industrial': 1, 'warehouse': 1,
                      'retail': 1, 'school': 2, 'shed': 1, 'garage': 1, 'hut': 1, 'barn': 1, 'greenhouse': 1}.get(t.get('building'), 2)
            pieces.append({'bid': 'osm%d' % i, 'floors': lv, 'poly': p.buffer(0), 'muni': 'osm'})
            extra += 1
    log('added osm-only', extra)
    LMS = load_landmarks()
    if LMS:
        n0 = len(pieces)
        pieces = [pc for pc in pieces if not any(lm['_drop'].contains(pc['poly'].representative_point()) for lm in LMS)]
        log('landmarks', len(LMS), 'generic pieces replaced', n0 - len(pieces))
    log('loading ortho')
    ort = orthomod.Ortho(RAW)
    tsample, T = terrain_sampler()
    import collections
    LID = load_lidar()
    LSTAT = collections.Counter()
    recs = []
    names = []
    name_idx = {}
    for k, pc in enumerate(pieces):
        poly = pc['poly'].simplify(0.12, preserve_topology=True)
        if poly.is_empty or poly.geom_type != 'Polygon' or poly.area < 2.0:
            continue
        info = binfo.get(pc['bid'])
        if pc['floors'] > 22:
            pc['floors'] = 4   # obvious cadastre typo (e.g. 100)
        # OSM tag join by max overlap
        otags = None
        best = 0
        for j in tree.query(poly, predicate='intersects'):
            a = ob[j][1].intersection(poly).area
            if a > best:
                best, otags = a, ob[j][0]
        if best < 0.25 * poly.area:
            otags = None if not otags or best < 0.05 * poly.area else otags
        rc = B.roof_colour(ort, poly)
        roof, style, ob_ = B.classify(pc, info, otags, rc)
        height = B.building_height(pc['floors'], style, poly.area, roof)
        lid = None
        if LID is not None:
            lid = lidar_mod.measure_building(LID, poly)
            if lid and 'h50' in lid and lid['valid'] > 0.55:
                pitched_l = lid['slope'] > 0.55 and (lid['h97'] - lid['h08']) > 1.2
                # a pitched roof never spans a whole block: on wide pieces the LiDAR 'slope' is rooftop clutter (stair
                # towers, terraces at several levels), and a 45 m gable would stand on the street facade like a sail
                wide = ob_ is not None and ob_[4] > 16 and style not in (B.S_INDUSTRIAL, B.S_RURAL, B.S_CIVIC, B.S_CHURCH)
                if pitched_l and roof in (B.R_FLAT, B.R_FLAT_PLAIN) and ob_ and poly.area < 2500 and not wide:
                    roof = B.R_HIP if ob_[3] < ob_[4] * 1.35 else B.R_GABLE
                elif wide and roof in (B.R_GABLE, B.R_HIP):
                    roof = B.R_FLAT
                elif not pitched_l and roof in (B.R_GABLE, B.R_HIP) and lid['slope'] < 0.3:
                    roof = B.R_FLAT if style not in (B.S_INDUSTRIAL, B.S_RURAL) else B.R_FLAT_PLAIN
                if roof in (B.R_GABLE, B.R_HIP):
                    height = max(2.4, lid['h08'])
                    lid['ridge'] = float(np.clip(lid['h97'] - lid['h08'], 0.4, 9.0))
                elif roof == B.R_FLAT:
                    height = max(2.6, lid['h50'] + 1.0)      # slab + parapet
                else:
                    height = max(2.4, lid['h50'])
                LSTAT['measured'] += 1
            else:
                LSTAT['fallback'] += 1
        ex = np.array(poly.exterior.coords)[:-1]
        g = tsample(ex[:, 0], ex[:, 1])
        gmin, gmean = float(g.min()), float(g.mean())
        if gmean < -0.5:
            continue   # in the sea (piers etc.)
        nm = (otags or {}).get('name')
        ni = -1
        if nm:
            ni = name_idx.setdefault(nm, len(names))
            if ni == len(names):
                names.append(nm)
        recs.append((pc, poly, info, otags, rc, roof, style, ob_, height, gmin, gmean, ni, lid))
        if roof == B.R_FLAT and lid and lid.get('boxes') and lid['valid'] > 0.55:
            slab = gmean + lid['h50']
            for bpoly, hrel in lid['boxes']:
                # floors 0 → plain wall; base just under the slab, facade v=0 at the slab
                bpc = {'bid': pc['bid'] + '_r', 'floors': 0, 'poly': bpoly, 'muni': pc.get('muni')}
                recs.append((bpc, bpoly, info, None, rc, B.R_FLAT_PLAIN, style, None, hrel, slab + 0.5, slab, -1, None))
                LSTAT['rooftop'] += 1
        if k % 5000 == 0:
            log('  ', k, '/', len(pieces))
    # landmark parts: their own volumes, roofs and facade sheets
    import facade_sheets as FS0
    LM_SHEETS, LM_FACADES, LM_INFO = {}, {}, {}
    RCODE = {'flat': B.R_FLAT, 'gable': B.R_GABLE, 'hip': B.R_HIP, 'plain': B.R_FLAT_PLAIN, 'cone': 5, 'pyramid': 5, 'dome': 6}
    SCODE = {'old': B.S_OLD, 'brick': B.S_BRICK, 'modern': B.S_MODERN, 'villa': B.S_VILLA, 'civic': B.S_CIVIC, 'church': B.S_CHURCH}
    for lm in LMS:
        rcol = FS0.hexrgb(lm.get('roof_col'), (166, 92, 64))
        for k, d in enumerate(lm['_parts']):
            poly = d['_poly']
            bid = 'LM%s%02d' % (lm['id'], k)
            g = tsample(*np.array(poly.exterior.coords).T)
            ground = float(g.mean()) if lm.get('flat_ground', True) else float(g.min())
            b = float(d.get('base', 0.0)); h = float(d['h'])
            gmean = ground + b
            gmin = float(g.min()) if b <= 0 else ground + b + 0.5      # base = gmin - 0.6: elevated parts start just under b
            roof = RCODE[d.get('roof', 'flat')]
            style = SCODE.get(d.get('style', lm.get('style', 'civic')), B.S_CIVIC)
            cxp, czp = poly.centroid.x, poly.centroid.y
            if 'rect' in d:
                u0, u1, v0, v1 = d['rect']
                lu, lv = abs(u1 - u0), abs(v1 - v0)
                along_u = d.get('axis', 'u' if lu >= lv else 'v') == 'u'
                ang = lm['_axis'] if along_u else lm['_axis'] + math.pi / 2
                ob_ = (cxp, czp, ang, lu if along_u else lv, lv if along_u else lu, poly.area)
            else:
                ob_ = B.obb(poly)
            ni = -1
            if k == 0 and lm.get('name'):
                ni = name_idx.setdefault(lm['name'], len(names))
                if ni == len(names):
                    names.append(lm['name'])
            sheet = dict(lm.get('sheet', {})); sheet.update(d.get('sheet', {}))
            sheet.setdefault('ok', True); sheet.setdefault('upper', 'X')
            LM_SHEETS[bid] = sheet
            LM_INFO[bid] = (poly, b, h)
            if d['_facades']:
                LM_FACADES[bid] = [(xy, {**sheet, **fs_}) for xy, fs_ in d['_facades']]
            pc = {'bid': bid, 'floors': int(d.get('floors', 1)), 'poly': poly, 'muni': 'lm'}
            lid = {'ridge': float(d.get('ridge', 0.0))}
            recs.append((pc, poly, {'year': lm.get('year', 0)}, {'name': lm.get('name')} if k == 0 else None, np.array(rcol, np.uint8),
                         roof, style, ob_, h - b, gmin, gmean, ni, lid))
            LSTAT['landmark parts'] += 1
    log('records', len(recs), 'lidar', dict(LSTAT))
    # chunking
    CH = 256.0
    cx0, cz0 = geo.DET_X0, geo.DET_Z0
    ncx = int((geo.DET_X1 - geo.DET_X0) / CH); ncz = int((geo.DET_Z1 - geo.DET_Z0) / CH)
    def chunk_of(x, z):
        return int(min(ncz - 1, max(0, (z - cz0) // CH))) * ncx + int(min(ncx - 1, max(0, (x - cx0) // CH)))
    keyed = []
    for r in recs:
        poly = r[1]; ob_ = r[7]
        if ob_ and r[5] in (B.R_GABLE, B.R_HIP):
            ax, az = ob_[0], ob_[1]
        else:
            c = poly.centroid; ax, az = c.x, c.y
        keyed.append((chunk_of(ax, az), ax, az, r))
    keyed.sort(key=lambda k: k[0])
    n = len(keyed)
    pf = np.zeros((n, 10), np.float32)   # ax, az, base, top, angle, L, W, ridge, gref, height
    pm = np.zeros((n, 12), np.uint8)     # floors, use, roof, style, roof r, g, b, flags, wall r, g, b, wall flags
    # facade colour / brick measured on the Catastro facade photo of each parcel (tools/mapbuild/fachadas.py)
    FEAT = {}
    fpath = os.path.join(RAW, 'fachadas', 'features.json')
    if os.path.exists(fpath):
        with open(fpath) as fh:
            FEAT = json.load(fh)
    fstat = collections.Counter()
    import facade_sheets as FS
    SHEETS = FS.load_sheets(RAW)
    log('facade sheets', len(SHEETS), 'usable', sum(1 for v in SHEETS.values() if v.get('ok', True)))
    SHEETS.update(LM_SHEETS)
    piece_ref = [''] * n; piece_fe = [None] * n; piece_street = np.zeros(n, np.float32)
    pi = np.zeros((n, 4), np.int32)      # ringStart, ringCount, nameIdx, year
    rings = []    # (vertStart, count, scaleFlag)
    verts = []
    eflags = []   # per vertex: 1 = the edge starting here faces the street (gets 3D balconies)
    street_cand = []
    import shapely as shp
    blocks_p = cached('catastro_blocks', load_blocks)
    if blocks_p is not None:
        shp.prepare(blocks_p)
        bunion = shp.union_all([k[3][1].buffer(0) for k in keyed])
        shp.prepare(bunion)
    # party walls (medianeras): the ground just outside the edge belongs to a building of another parcel
    ptree = shp.STRtree([k[3][1] for k in keyed])
    pref = [str(k[3][0].get('bid', ''))[:14] for k in keyed]
    vcount = 0
    chunk_first = np.zeros(ncx * ncz, np.uint32); chunk_count = np.zeros(ncx * ncz, np.uint32)
    for i, (ch, ax, az, r) in enumerate(keyed):
        pc, poly, info, otags, rc, roof, style, ob_, height, gmin, gmean, ni, lid = r
        if chunk_count[ch] == 0:
            chunk_first[ch] = i
        chunk_count[ch] += 1
        ridge = 0.0
        ang = L = W = 0.0
        if ob_:
            _, _, ang, L, W, _ = ob_
            if roof in (5, 6):
                ridge = float(lid.get('ridge', 0.0)) if lid else 0.0
            elif roof == B.R_HIP or roof == B.R_GABLE:
                if lid and 'ridge' in lid:
                    ridge = min(lid['ridge'], W * 0.5 * 0.9)     # measured, max ~42° pitch
                else:
                    pitch = 0.5 if style in (B.S_VILLA, B.S_OLD, B.S_CHURCH) else 0.2
                    ridge = min(W * 0.5 * pitch, 5.0)
        base = gmin - 0.6
        top = gmean + height
        pf[i] = (ax, az, base, top, ang, L, W, ridge, gmean, height)
        flags = 0
        if otags and otags.get('name'): flags |= 1
        wcol = (0, 0, 0, 0)
        fe = FEAT.get(str(pc.get('bid', ''))[:14])
        byear = (info or {}).get('year') or 0
        if fe and len(fe) > 8 and fe[8] and byear and byear >= fe[8]:
            fstat['photo older than the building'] += 1
            fe = None
        piece_ref[i] = str(pc.get('bid', ''))[:14] if not str(pc.get('bid', '')).startswith('osm') else 'osm%d' % i
        if fe and fe[4] >= 20:
            piece_fe[i] = fe
            wcol = (fe[0], fe[1], fe[2], fe[3] & 3)
            fstat['brick' if fe[3] & 2 else 'colour'] += 1
        else:
            fstat['none'] += 1
        pm[i] = (min(pc['floors'], 255), B.USE.get((info or {}).get('use'), 0), roof, style, rc[0], rc[1], rc[2], flags) + wcol
        rlist = [poly.exterior] + list(poly.interiors)
        pi[i] = (len(rings), len(rlist), ni, (info or {}).get('year') or 0)
        rooftop = str(pc.get('bid', '')).endswith('_r')
        for ri, ring in enumerate(rlist):
            co = np.array(ring.coords)[:-1]
            # ensure CCW exterior / CW holes in x-z (we fix winding in JS anyway)
            rel = co - np.array([ax, az])
            ext = np.abs(rel).max()
            scale = 100.0 if ext < 320 else 10.0
            q = np.round(rel * scale).astype(np.int16)
            rings.append((vcount, len(q), 0 if scale == 100.0 else 1))
            verts.append(q); vcount += len(q)
            # edge k (vertex k → k+1) faces the street when the ground 1.5 m outside it is not in a Catastro block
            ef = np.zeros(len(co), np.uint8)
            lmk = LM_INFO.get(str(pc.get('bid', '')))
            if lmk and ri == 0 and len(co) >= 3:
                # landmark part: every wall is a facade unless another part at least as tall, standing on the
                # ground, hides it (an elevated frontis panel or the low entrance steps do not)
                nxt = np.roll(co, -1, axis=0); mid = (co + nxt) / 2; dv = nxt - co
                ln_ = np.maximum(np.hypot(dv[:, 0], dv[:, 1]), 1e-6)
                nrm = np.stack([dv[:, 1], -dv[:, 0]], 1) / ln_[:, None]
                nrm[shp.contains_xy(poly, mid[:, 0] + nrm[:, 0] * 0.08, mid[:, 1] + nrm[:, 1] * 0.08)] *= -1
                ef[:] = 1
                for obid, (op, ob, oh) in LM_INFO.items():
                    if obid == pc['bid'] or oh < lmk[2] - 0.3 or ob > lmk[1] + 1.0:
                        continue
                    ef[shp.contains_xy(op, mid[:, 0] + nrm[:, 0] * 0.12, mid[:, 1] + nrm[:, 1] * 0.12)] = 0
                if (ef == 1).any():
                    piece_street[i] = float(ln_[ef == 1].max())
            elif blocks_p is not None and ri == 0 and not rooftop and len(co) >= 3:
                nxt = np.roll(co, -1, axis=0)
                mid = (co + nxt) / 2
                dv = nxt - co
                ln_ = np.maximum(np.hypot(dv[:, 0], dv[:, 1]), 1e-6)
                nrm = np.stack([dv[:, 1], -dv[:, 0]], 1) / ln_[:, None]
                inside = shp.contains_xy(poly, mid[:, 0] + nrm[:, 0] * 0.3, mid[:, 1] + nrm[:, 1] * 0.3)
                nrm[inside] *= -1
                # walk outwards: the facade faces the street (or a front yard on it) when the ray leaves the
                # Catastro block within 6.5 m without crossing any building first
                street = np.zeros(len(co), bool); blocked = np.zeros(len(co), bool)
                for dd in (1.5, 4.0, 6.5):
                    tx, tz = mid[:, 0] + nrm[:, 0] * dd, mid[:, 1] + nrm[:, 1] * dd
                    blocked |= shp.contains_xy(bunion, tx, tz)
                    street |= ~blocked & ~shp.contains_xy(blocks_p, tx, tz)
                ef[street & (ln_ > 2.5)] = 1
                street_cand.append((i, ef, mid, nrm, ln_, street))   # short street edges: per-parcel pass below
                px, pz = mid[:, 0] + nrm[:, 0] * 0.35, mid[:, 1] + nrm[:, 1] * 0.35
                pa, pb = ptree.query(shp.points(px, pz), predicate='within')
                own = pref[i]
                for a_, b_ in zip(pa, pb):
                    if ef[a_] == 0 and pref[b_] != own and ln_[a_] > 1.0:
                        ef[a_] = 2
                if (ef == 1).any():
                    piece_street[i] = float(ln_[ef == 1].max())
            eflags.append(ef)
    # jagged Catastro outlines (stepped fronts on an oblique street, loggia recesses, balcony volumes cut out as their
    # own pieces): the street front comes as short parallel edges (<= 2.5 m each) joined by short returns. Such an
    # edge is a facade too when the street edges of the same parcel (any of its pieces) facing the same way (within
    # ~20 deg) on the same front (within 3 m of it, 30 m along it) add up to a real frontage; the returns stay plain
    # walls, and a front made only of steps counts as a whole for the bay width. Av. de l'Eramprunya 13: 2.1 + 2.3 + 2.5 m steps
    # with 1.4 m returns and a balcony piece had no 3D balconies or awnings (2026-12-08).
    byref = collections.defaultdict(list)
    for rec_ in street_cand:
        byref[piece_ref[rec_[0]]].append(rec_)
    for grp_ in byref.values():
        Mp = np.concatenate([r_[2] for r_ in grp_]); Np_ = np.concatenate([r_[3] for r_ in grp_])
        Lp = np.concatenate([r_[4] for r_ in grp_]); Cp = np.concatenate([r_[5] for r_ in grp_]) & (Lp > 0.8)
        if not Cp.any():
            continue
        angp = np.arctan2(Np_[:, 1], Np_[:, 0])
        # the bay width of parcels that already had a long street edge stays as it was (sheets checked against
        # Street View); only a front made of steps alone takes its whole length as the frontage
        keep_bw = any(piece_street[r_[0]] > 0 for r_ in grp_)
        for i_, ef_, mid_, nrm_, ln__, st_ in grp_:
            for k in np.nonzero(st_ & (ln__ > 0.8) & (ln__ <= 2.5) & (ef_ == 0))[0]:
                d_ = Mp - mid_[k]
                same = Cp & (np.cos(angp - math.atan2(nrm_[k, 1], nrm_[k, 0])) > 0.94)
                same &= (np.abs(d_ @ nrm_[k]) < 3.0) & (np.abs(d_ @ np.array([-nrm_[k, 1], nrm_[k, 0]])) < 30.0)
                tot = float(Lp[same].sum())
                if tot > 4.0:
                    ef_[k] = 1
                    if not keep_bw:
                        piece_street[i_] = max(float(piece_street[i_]), tot)
    # facade sheets: one record per parcel (annotated from its photo, else synthesised for its style); the bay
    # width comes from the main frontage: the longest street edge of the parcel's tallest piece
    par = collections.defaultdict(list)
    for i in range(n):
        par[piece_ref[i]].append(i)
    fd = []; fdi = np.zeros(n, np.uint32)
    for ref, idxs in par.items():
        top = max(int(pm[j, 0]) for j in idxs)
        main = max((float(piece_street[j]) for j in idxs if int(pm[j, 0]) == top), default=0.0) or max(float(piece_street[j]) for j in idxs)
        sh = SHEETS.get(ref)
        ann = bool(sh) and sh.get('ok', True) is not False and 'upper' in sh
        if ann:
            fstat['sheet annotated'] += 1
        else:
            j0 = max(idxs, key=lambda j: int(pm[j, 0]))
            sh = FS.synth(ref, int(pm[j0, 3]), top, piece_fe[j0])
            fstat['sheet synthesised'] += 1
        nb = max(1, len(sh.get('upper') or ''))
        bw = FS.BAYW.get(sh.get('kind'), 3.4)
        if main > 2.0:
            bw = main / nb if ann else main / max(1, round(main / bw))
        if sh.get('bay'):
            bw = float(sh['bay'])
        rec = FS.encode(sh, float(np.clip(bw, 1.4, 20.0)), ann)
        for j in idxs:
            fdi[j] = len(fd)
        fd.append(rec)
    # landmark facades with their own sheet (the church front, ...): the ring-0 edge nearest to each `at` point
    esh = np.full(vcount, 0xFFFFFFFF, np.uint32)
    for i in range(n):
        fl = LM_FACADES.get(piece_ref[i])
        if not fl:
            continue
        co = np.array(keyed[i][3][1].exterior.coords)[:-1]
        nxt = np.roll(co, -1, axis=0)
        v0 = rings[pi[i, 0]][0]
        for (fx, fz), fsh in fl:
            d_ = [Point(fx, fz).distance(LineString([a_, b_])) for a_, b_ in zip(co, nxt)]
            k_ = int(np.argmin(d_))
            esh[v0 + k_] = len(fd)
            fd.append(FS.encode(fsh, float(np.clip(fsh.get('bay') or FS.BAYW.get(fsh.get('kind'), 3.4), 1.4, 20.0)), True))
    fd = np.concatenate(fd).astype(np.uint8)
    log('facade records', len(fd) // (FS.TEX * 4), 'landmark facades', int((esh != 0xFFFFFFFF).sum()))
    rings = np.array(rings, np.uint32)
    verts = np.concatenate(verts).astype(np.int16)
    eflags = np.concatenate(eflags).astype(np.uint8)
    log('street-facing facade edges', int((eflags == 1).sum()), 'party walls', int((eflags == 2).sum()), 'of', len(eflags))
    log('facade photo data', dict(fstat))
    meta = {'count': n, 'pmStride': 12, 'chunk': {'size': CH, 'x0': cx0, 'z0': cz0, 'nx': ncx, 'nz': ncz}, 'names': names,
            'source': 'Catastro (DG del Catastro; facade colours derived from its facade photos) + OpenStreetMap (ODbL) + ICGC ortho & LiDAR (CC BY 4.0)'}
    size = pack.write(os.path.join(OUT, 'buildings.bin.gz'),
                      {'pf': pf.ravel(), 'pm': pm.ravel(), 'pi': pi.ravel(), 'rings': rings.ravel(), 'verts': verts.ravel(), 'edgeFlags': eflags,
                       'chunkFirst': chunk_first, 'chunkCount': chunk_count, 'fd': fd, 'fdi': fdi, 'esh': esh}, meta)
    log('buildings written', n, 'raw bytes', size, 'gz', os.path.getsize(os.path.join(OUT, 'buildings.bin.gz')))
    # stats
    import collections
    log('roof types', collections.Counter(int(v) for v in pm[:, 2]))
    log('styles', collections.Counter(int(v) for v in pm[:, 3]))
    log('floors', sorted(collections.Counter(int(v) for v in pm[:, 0]).items()))
    with open(os.path.join(CACHE, 'buildings_recs.pkl'), 'wb') as f:
        pickle.dump([(r[1], r[5], r[6], r[8], r[11]) for r in recs], f, protocol=pickle.HIGHEST_PROTOCOL)
    with open(os.path.join(CACHE, 'buildings_lidar.pkl'), 'wb') as f:
        pickle.dump([(r[0]['bid'], r[0]['floors'], r[5], r[8], r[12]) for r in recs], f, protocol=pickle.HIGHEST_PROTOCOL)


if want('buildings'):
    step_buildings()


def inpaint(img, valid, levels=7):
    """Fill invalid pixels by pyramid normalised convolution (smooth, seamless)."""
    from scipy import ndimage
    img = img.astype(np.float32)
    w = valid.astype(np.float32)
    out = img.copy()
    filled = valid.copy()
    for lv in range(levels):
        s = 1.5 * (2 ** lv)
        num = np.stack([ndimage.gaussian_filter(img[..., c] * w, s) for c in range(3)], -1)
        den = ndimage.gaussian_filter(w, s)[..., None]
        est = num / np.maximum(den, 1e-6)
        take = (~filled) & (den[..., 0] > 0.02)
        out[take] = est[take]
        filled |= take
        if filled.all():
            break
    return out


def step_ground():
    import ortho as orthomod
    from PIL import Image, ImageDraw
    log('ground texture')
    ort = orthomod.Ortho(RAW)
    RES = 2.0
    W = int((geo.DET_X1 - geo.DET_X0) / RES); H = int((geo.DET_Z1 - geo.DET_Z0) / RES)
    xs = geo.DET_X0 + (np.arange(W) + 0.5) * RES; zs = geo.DET_Z0 + (np.arange(H) + 0.5) * RES
    # fine area: box-filter 1 m → 2 m
    f = ort.fine.astype(np.float32)
    f2 = (f[0::2, 0::2] + f[1::2, 0::2] + f[0::2, 1::2] + f[1::2, 1::2]) / 4
    # wide (4 m) bilinear for the rest
    from scipy import ndimage
    X, Z = np.meshgrid(xs, zs)
    wc = (X - ort.wx0) / ort.wres - 0.5; wr = (Z - ort.wz0) / ort.wres - 0.5
    img = np.stack([ndimage.map_coordinates(ort.wide[..., c].astype(np.float32), [wr, wc], order=1, mode='nearest') for c in range(3)], -1)
    ox = int((-2500 - geo.DET_X0) / RES); oz = int((-3000 - geo.DET_Z0) / RES)
    # colour-match wide to fine in the overlap to avoid a seam
    region = img[oz:oz + f2.shape[0], ox:ox + f2.shape[1]]
    gain = (f2.reshape(-1, 3).mean(0) + 1) / (region.reshape(-1, 3).mean(0) + 1)
    img *= gain
    # feather the fine mosaic in over 40 px
    fw = np.ones(f2.shape[:2], np.float32)
    ramp = np.minimum.reduce([np.arange(f2.shape[1])[None, :].repeat(f2.shape[0], 0), np.arange(f2.shape[1])[::-1][None, :].repeat(f2.shape[0], 0),
                              np.arange(f2.shape[0])[:, None].repeat(f2.shape[1], 1), np.arange(f2.shape[0])[::-1][:, None].repeat(f2.shape[1], 1)])
    fw = np.clip(ramp / 40.0, 0, 1)[..., None]
    img[oz:oz + f2.shape[0], ox:ox + f2.shape[1]] = f2 * fw + region * gain * (1 - fw)
    # building mask (dilated) → inpaint
    with open(os.path.join(CACHE, 'buildings_recs.pkl'), 'rb') as fh:
        recs = pickle.load(fh)
    mask = Image.new('L', (W, H), 0)
    d = ImageDraw.Draw(mask)
    def P(pt):
        return ((pt[0] - geo.DET_X0) / RES, (pt[1] - geo.DET_Z0) / RES)
    for poly, roof, style, height, ni in recs:
        g = poly.buffer(1.2 + min(height, 30) * 0.06)
        for pg in ([g] if g.geom_type == 'Polygon' else list(g.geoms)):
            d.polygon([P(p) for p in pg.exterior.coords], fill=255)
    m = np.asarray(mask) > 0
    log('inpainting', m.mean())
    out = inpaint(img, ~m)
    out = np.clip(out, 0, 255).astype(np.uint8)
    Image.fromarray(out).save(os.path.join(OUT, 'ground.webp'), quality=88, method=6)
    Image.fromarray(out).resize((W // 4, H // 4), Image.LANCZOS).save(os.path.join(DEBUG, 'ground_small.jpg'), quality=85)
    Image.fromarray(out[1700:2300, 1300:2000]).save(os.path.join(DEBUG, 'ground_crop.jpg'), quality=85)
    np.save(os.path.join(CACHE, 'ground_rgb.npy'), out)
    log('ground done', os.path.getsize(os.path.join(OUT, 'ground.webp')))


if want('ground'):
    step_ground()


def step_far():
    from PIL import Image
    from scipy import ndimage
    im = np.asarray(Image.open(os.path.join(RAW, 'ortho/far.jpg')).convert('RGB')).astype(np.float32)
    white = (im.min(-1) > 235)
    white = ndimage.binary_dilation(white, iterations=2)
    sea = np.array([22, 52, 82], np.float32)
    im[white] = sea
    out = np.clip(im, 0, 255).astype(np.uint8)
    Image.fromarray(out).save(os.path.join(OUT, 'far.webp'), quality=82, method=6)
    log('far texture', os.path.getsize(os.path.join(OUT, 'far.webp')))


if want('far'):
    step_far()


def step_vectors():
    import vectors as V, pack
    from shapely.geometry import LineString, Point, box, Polygon
    from shapely.ops import unary_union, linemerge
    from shapely.strtree import STRtree
    from scipy.spatial import cKDTree
    import shapely
    o = get_osm()
    det = box(geo.DET_X0, geo.DET_Z0, geo.DET_X1, geo.DET_Z1)
    with open(os.path.join(CACHE, 'buildings_recs.pkl'), 'rb') as fh:
        recs = pickle.load(fh)
    bpolys = [r[0] for r in recs]
    bcent = np.array([[p.centroid.x, p.centroid.y] for p in bpolys])
    bkd = cKDTree(bcent)
    log('urban landuse')
    urban_polys = [g for k, t, g in o.areas(lambda t: t.get('landuse') in ('residential', 'commercial', 'retail', 'industrial', 'education') or t.get('amenity') in ('school',))]
    urban_tree = STRtree(urban_polys)
    names, name_idx = [], {}
    def nidx(n):
        if not n:
            return -1
        if n not in name_idx:
            name_idx[n] = len(names); names.append(n)
        return name_idx[n]

    log('roads')
    roads = []
    for wid, t, ls in o.lines(lambda t: 'highway' in t and t['highway'] in V.RC and t.get('area') != 'yes'):
        cls = V.RC[t['highway']]
        if cls == 11 and (t.get('surface') in ('asphalt', 'paved', 'concrete', 'chipseal', 'concrete:plates')
                          or (t.get('tracktype') == 'grade1' and t.get('surface') is None)):
            cls = 7     # paved farm lane (Camí del Pi Tort, Parets a la Murtra...): asphalt, not dirt
        tunnel = t.get('tunnel') in ('yes', 'building_passage', 'culvert') or (V._f(t.get('layer'), 0) or 0) < 0 and t.get('tunnel')
        bridge = t.get('bridge') not in (None, 'no')
        for ln in osmmod.lines_of(ls.intersection(det)):
            if ln.length < 1.0:
                continue
            # urban test: samples along the way
            n = max(2, int(ln.length / 20))
            pts = [ln.interpolate(i / (n - 1), normalized=True) for i in range(n)]
            urb = 0
            for p in pts:
                hit = any(urban_polys[j].contains(p) for j in urban_tree.query(p))
                if hit or len(bkd.query_ball_point([p.x, p.y], 40)) >= 3:
                    urb += 1
            urban = urb >= 0.5 * n
            w, park = V.road_width(cls, t, urban)
            sw = V.SIDEWALK_W.get(cls, 0.0) if urban and not bridge and t.get('junction') != 'roundabout' else 0.0
            if t.get('sidewalk') in ('no', 'none') or t.get('sidewalk:both') in ('no', 'none') \
                    or (t.get('sidewalk:left') == 'no' and t.get('sidewalk:right') == 'no'):
                sw = 0.0     # e.g. Carretera d'Enllaç through the pine wood: guardrail and dirt verge, no kerb
            flags = (1 if urban else 0) | (2 if bridge else 0) | (4 if tunnel else 0) | (8 if t.get('oneway') in ('yes', '1', '-1') or t.get('junction') == 'roundabout' else 0) \
                | (16 if t.get('junction') == 'roundabout' else 0) | (32 if t.get('surface') in ('unpaved', 'dirt', 'gravel', 'ground', 'compacted', 'fine_gravel', 'sand', 'earth', 'grass') else 0) \
                | (64 if t.get('surface') in ('paving_stones', 'sett', 'cobblestone', 'concrete:plates') else 0)
            lanes = int(V._f(t.get('lanes'), 0) or 0)
            roads.append({'line': ln, 'cls': cls, 'w': w, 'park': park, 'sw': sw, 'flags': flags, 'lanes': lanes,
                          'layer': int(V._f(t.get('layer'), 0) or 0), 'name': nidx(t.get('name')), 'id': wid, 'hw': t['highway']})
    log('roads', len(roads))
    surf_roads = [r for r in roads if not (r['flags'] & 6)]
    blocks = cached('catastro_blocks', load_blocks)
    LID = load_lidar()
    if LID is not None:
        measure_streets(LID, surf_roads, blocks)
    log('asphalt union')
    motor = [(r['poly'] if 'poly' in r else r['line'].buffer(r['w'] / 2, quad_segs=4)) for r in surf_roads if r['cls'] in V.MOTOR and not (r['flags'] & 32)]
    asphalt = unary_union(motor)
    if LID is not None:
        asphalt = snap_asphalt_to_curbs(asphalt, blocks, LID, axes=[(r['line'], r['cls']) for r in surf_roads if r['cls'] in V.MOTOR and not (r['flags'] & 32)])
    log('sidewalk union')
    outer = unary_union([r['line'].buffer(r['w'] / 2 + r['sw'], quad_segs=4) for r in surf_roads if r['sw'] > 0])
    # Catastro urban blocks (manzanas): the public street space runs exactly from facade line to facade line
    ped_zone = None
    if blocks is not None and not blocks.is_empty:
        env = blocks.buffer(22, join_style=2).buffer(-22, join_style=2)
        public = env.difference(blocks)
        near = unary_union([r['line'].buffer(r['w'] / 2 + 30, quad_segs=2) for r in surf_roads if 3 <= r['cls'] <= 10])
        fast = unary_union([r['line'].buffer(r['w'] / 2 + 6, quad_segs=2) for r in surf_roads if r['cls'] <= 2])
        green = unary_union([g for k, t, g in o.areas(lambda t: t.get('leisure') in ('park', 'garden', 'pitch', 'playground', 'golf_course', 'dog_park')
                                                      or t.get('landuse') in ('grass', 'meadow', 'farmland', 'orchard', 'forest', 'cemetery', 'allotments', 'village_green', 'railway')
                                                      or t.get('natural') in ('water', 'wood', 'scrub', 'beach', 'sand', 'grassland'))])
        street_space = public.intersection(near).difference(fast).difference(green).buffer(0)
        log('catastro public street space m2', int(street_space.area))
        outer = outer.union(street_space)
        # living streets / pedestrian ways: single-level paved platform (adoquín), not panot sidewalk
        ped = [r for r in surf_roads if r['cls'] in (8, 9)]
        mot = [r for r in surf_roads if r['cls'] in V.MOTOR]
        if ped:
            ped_zone = unary_union([r['line'].buffer(r['w'] / 2 + 30, quad_segs=2) for r in ped]).difference(
                unary_union([r['line'].buffer(r['w'] / 2 + 4.0, quad_segs=2) for r in mot]))
    # hedges / bushes (LiDAR) in the street space: medians and islands come out of the carriageway, and the
    # sidewalk under a bush is a planter (soil)
    import shapely
    plant = Polygon()
    medians = []
    beds = []
    gardens = []
    LV = get_lowveg() if LID is not None else None
    if LV is not None:
        am_ = raster_mask(asphalt, LID)
        rm_ = raster_mask(outer, LID) | am_
        hpm = lowveg_polys(rm_, am_, LV, LID)
        del am_, rm_
        hp = [g for g, im in hpm]
        med = [g.buffer(0.3, join_style=2).buffer(0.3).buffer(-0.3).simplify(0.15) for g, im in hpm if im and g.area >= 2.0]
        CTm = get_ct1m()
        # a LiDAR 'island' alone in the carriageway that the AMB map does not draw as garden / parterre is a vehicle
        # caught by the survey (a van stopped at a junction, a lorry in its lane, a row of parked cars or of
        # containers), not a planter: inside the AMB sheets it needs 40 % of its area within 1.5 m of a surveyed
        # garden line; outside them, where nothing is surveyed, the old rule stays (bigger than a van).
        # (tools/review/suelo/islas.py: of 560 unbacked blobs sampled against the orthophoto, the planters were the
        # backed ones; the unbacked 14-60 m2 ones were lorries, bin rows and parked cars, kerbs across a lane.)
        if med:
            import ct1m as ct1m_mod
            vegCT = unary_union([ln.buffer(1.5) for ln in ct1m_mod.lines2d(CTm, ('VEG_06', 'VEG_07'))]) if CTm else Polygon()
            cov_ct = ct1m_mod.coverage(RAW) if CTm else None
            if cov_ct is not None:
                shapely.prepare(cov_ct)
            shapely.prepare(vegCT)
            def _planter(g):
                if cov_ct is not None and cov_ct.contains(g.representative_point()):
                    return g.intersects(vegCT) and g.intersection(vegCT).area >= 0.4 * g.area
                return g.area >= 14.0 or g.intersects(vegCT)
            n0 = len(med)
            med = [g for g in med if _planter(g)]
            log('lidar islands dropped as vehicles (not surveyed as garden)', n0 - len(med), 'kept', len(med))
        if CTm:
            medians = ct1m_medians(CTm, asphalt, LV, LID)
            plugs = [m[3] for m in medians if len(m) > 3 and m[3] is not None]
            gardens = [m[0] for m in medians if len(m) > 4 and m[4]]
            beds = [m[0] for m in medians if m[1] is None and not (len(m) > 4 and m[4])]   # planter boxes with nothing the LiDAR sees growing
            medians = [m for m in medians if m[1] is not None]
            log('ct1m planted medians', len(medians), 'km %.1f' % (sum(m[1].length for m in medians) / 1000), 'bare planter boxes', len(beds),
                'gardens', len(gardens), 'closed behind a kerb-side box', len(plugs))
            # a LiDAR median patch along a surveyed median is the same planter
            if medians or beds or gardens:
                MU = unary_union([m[0] for m in medians] + beds + gardens).buffer(1.0)
                med = [g for g in med if g.intersection(MU).area < 0.5 * g.area] + [m[0] for m in medians] + beds + gardens + plugs
        stat_m = len(med)
        if med:
            M_ = unary_union(med)
            asphalt = asphalt.difference(M_).buffer(0)
        plant = unary_union([g.buffer(0.25, join_style=2).buffer(0.3).buffer(-0.3).simplify(0.15) for g in hp] + [m[0] for m in medians] + beds) if (hp or medians or beds) else Polygon()
        log('hedges in street space', len(hp), 'medians / islands cut from the carriageway', stat_m, 'm2 %.0f' % (unary_union(med).area if med else 0))
    bunion = unary_union([p.buffer(0.05) for p in bpolys if p.intersects(outer)]) if not outer.is_empty else None
    water_areas = []
    sidewalk = outer.difference(asphalt)
    if bunion is not None:
        sidewalk = sidewalk.difference(bunion)
    if gardens:                       # a garden box is open ground: neither carriageway nor a slab of paving
        sidewalk = sidewalk.difference(unary_union(gardens))
    # an unpaved road (a sandy lane of Gavà Mar, a forest track on public ground) has no sidewalk: the public street
    # space along it stays bare ground with the track painted on it, instead of a 14 cm slab of paving tiles with the
    # track's axis inside (tools/review/suelo/ejes_en_acera.mjs). Next to a paved street only the track's own ribbon
    # is cleared, so that street keeps its sidewalk.
    dirt = [r for r in surf_roads if r['cls'] in V.MOTOR and (r['flags'] & 32)]
    if dirt:
        own = unary_union([r['line'].buffer(r['w'] / 2 + 0.3, quad_segs=2) for r in dirt])
        along = unary_union([r['line'].buffer(r['w'] / 2 + 12.0, quad_segs=2) for r in dirt])
        paved = unary_union([r['line'].buffer(r['w'] / 2 + 14.0, quad_segs=2) for r in surf_roads if r['cls'] <= 9 and not (r['flags'] & 32)
                             and r['line'].intersects(along)])
        a0 = sidewalk.area
        sidewalk = sidewalk.difference(own.union(along.difference(paved)))
        log('sidewalk cleared along unpaved roads m2', int(a0 - sidewalk.area), 'roads', len(dirt))
    sidewalk = sidewalk.buffer(0)
    log('sidewalk area m2', int(sidewalk.area))
    from shapely.geometry.polygon import orient
    from shapely.geometry import MultiPolygon as _MP
    asphalt_o = _MP([orient(p, sign=1.0) for p in osmmod.polys_of(asphalt)])
    curbs = asphalt_o.boundary.intersection(outer.buffer(0.05))
    curb_lines = [l.simplify(0.08) for l in osmmod.lines_of(linemerge(curbs) if not curbs.is_empty else curbs) if l.length > 0.5]
    log('curbs', len(curb_lines), 'km', int(sum(l.length for l in curb_lines) / 1000))
    log('sidewalk triangulation')
    if ped_zone is not None:
        sw_ped = sidewalk.intersection(ped_zone).buffer(0)
        sw_reg = sidewalk.difference(ped_zone).buffer(0)
    else:
        sw_ped, sw_reg = Polygon(), sidewalk
    sw_pl = Polygon()
    if not plant.is_empty:
        sw_pl = sidewalk.intersection(plant).buffer(0)
        sw_reg = sw_reg.difference(sw_pl).buffer(0)
        sw_ped = sw_ped.difference(sw_pl).buffer(0) if not sw_ped.is_empty else sw_ped
    tris_r = V.triangulate(V.grid_split(sw_reg.simplify(0.05), 8.0))
    tris_p = V.triangulate(V.grid_split(sw_ped.simplify(0.05), 8.0)) if not sw_ped.is_empty else np.zeros((0, 2), np.float32)
    tris_g = V.triangulate(V.grid_split(sw_pl.simplify(0.05), 8.0)) if not sw_pl.is_empty else np.zeros((0, 2), np.float32)
    tris = np.concatenate([np.asarray(t_, np.float32).reshape(-1, 2) for t_ in (tris_r, tris_p, tris_g)])
    tkind = np.concatenate([np.zeros(len(tris_r) // 3, np.uint8), np.full(len(tris_p) // 3, 5, np.uint8), np.full(len(tris_g) // 3, 6, np.uint8)])
    log('sidewalk triangles', len(tris) // 3, 'paved platform', len(tris_p) // 3, 'planter', len(tris_g) // 3)

    log('crossings')
    road_lines = [r['line'] for r in surf_roads if r['cls'] in V.MOTOR]
    road_meta = [r for r in surf_roads if r['cls'] in V.MOTOR]
    rtree = STRtree(road_lines)
    crossings = []
    for nid, x, z, t in o.points(lambda t: t.get('highway') == 'crossing' or t.get('crossing') in ('zebra', 'marked', 'uncontrolled', 'traffic_signals') or t.get('crossing_ref') == 'zebra'):
        p = Point(x, z)
        idx = rtree.query(p.buffer(2.0))
        best = None
        for j in idx:
            d = road_lines[j].distance(p)
            if best is None or d < best[0]:
                best = (d, j)
        if best is None or best[0] > 2.0:
            continue
        ln = road_lines[best[1]]
        s = ln.project(p)
        a = ln.interpolate(max(0, s - 1)); b = ln.interpolate(min(ln.length, s + 1))
        ang = math.atan2(b.y - a.y, b.x - a.x)
        r = road_meta[best[1]]
        kind = 1 if t.get('crossing') in ('unmarked', 'no') else (2 if 'traffic_signals' in (t.get('crossing') or '') or t.get('highway') == 'traffic_signals' else 0)
        if kind == 1:
            continue
        crossings.append((x, z, ang, r['w'] - r['park'] * 0.0, kind, 4.0))
    log('osm crossings', len(crossings))
    CT = get_ct1m()
    if CT:
        crossings = ct1m_crossings(CT, crossings)

    log('junctions')
    cnt = {}
    for r in road_meta:
        w = o.ways.get(r['id'])
        if not w:
            continue
        for k, nd in enumerate(w['nodes']):
            cnt[nd] = cnt.get(nd, 0) + (2 if k in (0, len(w['nodes']) - 1) else 1) if False else cnt.get(nd, 0) + 1
    junc = [o.node_xy[nd] for nd, c in cnt.items() if c >= 2 and nd in o.node_xy]
    junc = [p for p in junc if geo.DET_X0 <= p[0] <= geo.DET_X1 and geo.DET_Z0 <= p[1] <= geo.DET_Z1]
    log('junction nodes', len(junc))

    log('areas')
    areas = []
    for key, t, g in o.areas(lambda t: True):
        if 'building' in t or 'building:part' in t:
            continue
        mat, prio = V.material_for_area(t)
        if not mat:
            continue
        g = g.intersection(det)
        if g.is_empty:
            continue
        tol = 0.25 if g.area < 20000 else 0.8
        g = g.simplify(tol)
        for rings in V.ring_list(g):
            areas.append((mat, prio, rings, nidx(t.get('name')) if t.get('leisure') in ('park', 'garden') or t.get('place') == 'square' else -1))
    # roundabout islands → park
    for r in roads:
        if r['flags'] & 16:
            ln = r['line']
            if ln.is_ring and ln.length > 20:
                isl = Polygon(ln.coords).buffer(-(r['w'] / 2) - 0.6)
                for rings in V.ring_list(isl):
                    areas.append((V.M['PARK'], 7, rings, -1))
    areas.sort(key=lambda a: a[1])
    log('areas', len(areas))

    log('rail, waterways, barriers')
    rails = []
    for wid, t, ls in o.lines(lambda t: t.get('railway') in ('rail', 'light_rail', 'tram', 'narrow_gauge', 'platform', 'abandoned', 'disused')):
        if t.get('tunnel') in ('yes',) or (V._f(t.get('layer'), 0) or 0) < 0:
            continue
        kind = {'rail': 0, 'light_rail': 0, 'tram': 1, 'narrow_gauge': 0, 'platform': 2, 'abandoned': 3, 'disused': 3}[t['railway']]
        for ln in osmmod.lines_of(ls.intersection(det)):
            if ln.length > 2:
                rails.append((ln, kind, 1 if t.get('bridge') not in (None, 'no') else 0))
    wways = []
    for wid, t, ls in o.lines(lambda t: t.get('waterway') in ('ditch', 'drain', 'stream', 'canal', 'river')):
        if t.get('tunnel') or t.get('location') == 'underground':
            continue
        w = V._f(t.get('width')) or {'ditch': 1.4, 'drain': 1.8, 'stream': 2.6, 'canal': 5.0, 'river': 14.0}[t['waterway']]
        for ln in osmmod.lines_of(ls.intersection(det)):
            if ln.length > 2:
                wways.append((ln, w))
    barriers = []
    for wid, t, ls in o.lines(lambda t: t.get('barrier') in ('wall', 'fence', 'retaining_wall', 'hedge', 'city_wall', 'guard_rail', 'jersey_barrier')):
        kind = {'wall': 0, 'city_wall': 0, 'retaining_wall': 1, 'fence': 2, 'hedge': 3, 'guard_rail': 4, 'jersey_barrier': 5}[t['barrier']]
        hgt = V._f(t.get('height')) or {0: 2.0, 1: 1.2, 2: 1.8, 3: 1.6, 4: 0.8, 5: 0.9}[kind]
        for ln in osmmod.lines_of(ls.intersection(det)):
            if ln.length > 1:
                barriers.append((ln, kind, hgt))
    log('rails', len(rails), 'waterways', len(wways), 'barriers', len(barriers))

    log('points')
    PT = {'tree': 1, 'bench': 2, 'waste_basket': 3, 'recycling': 4, 'street_lamp': 5, 'traffic_signals': 6, 'bus_stop': 7,
          'fountain': 8, 'post_box': 9, 'bicycle_parking': 10, 'drinking_water': 11, 'vending_machine': 12, 'bollard': 13,
          'telephone': 14, 'atm': 15, 'shelter': 16, 'playground': 17, 'picnic_table': 18, 'fitness_station': 19,
          'charging_station': 20, 'flagpole': 21, 'tower': 22, 'mast': 23, 'palm': 24}
    points = []
    for nid, x, z, t in o.points(lambda t: True):
        k = None
        if t.get('natural') == 'tree':
            k = 'palm' if (t.get('leaf_type') == 'palmleaf' or 'Phoenix' in t.get('genus', '') or 'Washingtonia' in t.get('genus', '') or 'palm' in t.get('species', '').lower()) else 'tree'
        elif t.get('amenity') in PT:
            k = t['amenity']
        elif t.get('highway') in ('street_lamp', 'traffic_signals', 'bus_stop'):
            k = t['highway']
        elif t.get('barrier') == 'bollard':
            k = 'bollard'
        elif t.get('leisure') in ('playground', 'picnic_table', 'fitness_station'):
            k = t['leisure']
        elif t.get('man_made') in ('flagpole', 'tower', 'mast'):
            k = t['man_made']
        if k:
            points.append((x, z, PT[k], nidx(t.get('name')) if k in ('bus_stop',) else -1))
    log('points', len(points))

    log('labels')
    labels = []
    for nid, x, z, t in o.points(lambda t: t.get('place') in ('suburb', 'quarter', 'neighbourhood', 'town', 'village', 'hamlet', 'locality', 'isolated_dwelling') and t.get('name')):
        rank = {'town': 0, 'village': 1, 'suburb': 1, 'quarter': 2, 'neighbourhood': 2, 'hamlet': 3, 'locality': 3, 'isolated_dwelling': 4}[t['place']]
        labels.append((x, z, rank, nidx(t['name'])))
    for key, t, g in o.areas(lambda t: t.get('name') and (t.get('leisure') in ('park', 'stadium', 'sports_centre', 'marina') or t.get('amenity') in ('school', 'hospital', 'townhall', 'place_of_worship', 'marketplace', 'university') or t.get('railway') == 'station' or t.get('tourism') in ('museum', 'attraction', 'camp_site') or t.get('landuse') in ('cemetery',) or t.get('place') == 'square' or t.get('historic'))):
        c = g.representative_point()
        if det.contains(c):
            labels.append((c.x, c.y, 5, nidx(t['name'])))
    for nid, x, z, t in o.points(lambda t: t.get('name') and (t.get('railway') in ('station', 'halt') or t.get('amenity') in ('townhall', 'place_of_worship', 'police', 'hospital', 'library', 'theatre', 'marketplace') or t.get('tourism') in ('museum', 'attraction') or t.get('historic'))):
        labels.append((x, z, 5, nidx(t['name'])))
    log('labels', len(labels))

    # ---- pack ----
    pts = []
    def addline(coords):
        s = sum(len(p) for p in pts)
        a = np.asarray(coords, np.float32)
        pts.append(a)
        return s, len(a)
    road_rec = []
    for r in roads:
        s, n = addline(r['line'].coords)
        road_rec.append((s, n, r['cls'], int(r['w'] * 100), int(r['park'] * 100), int(r['sw'] * 100), r['flags'], r['lanes'], r['layer'], r['name']))
    area_rec, ring_rec = [], []
    for mat, prio, rings, ni in areas:
        area_rec.append((len(ring_rec), len(rings), mat, prio, ni))
        for rg in rings:
            s, n = addline(rg)
            ring_rec.append((s, n))
    curb_rec = []
    for l in curb_lines:
        s, n = addline(l.coords); curb_rec.append((s, n))
    rail_rec = []
    for ln, kind, br in rails:
        s, n = addline(ln.coords); rail_rec.append((s, n, kind, br))
    ww_rec = []
    for ln, w in wways:
        s, n = addline(ln.coords); ww_rec.append((s, n, int(w * 100)))
    bar_rec = []
    for ln, kind, h in barriers:
        s, n = addline(ln.coords); bar_rec.append((s, n, kind, int(h * 100)))
    allpts = np.concatenate(pts) if pts else np.zeros((0, 2), np.float32)
    arrays = {
        'pts': allpts.ravel(),
        'roads': np.array(road_rec, np.int32).ravel(),
        'areas': np.array(area_rec, np.int32).ravel(),
        'rings': np.array(ring_rec, np.int32).ravel(),
        'curbs': np.array(curb_rec, np.int32).ravel(),
        'rails': np.array(rail_rec, np.int32).ravel(),
        'waterways': np.array(ww_rec, np.int32).ravel(),
        'barriers': np.array(bar_rec, np.int32).ravel(),
        'crossings': np.array(crossings, np.float32).ravel(),
        'junctions': np.array(junc, np.float32).ravel(),
        'points': np.array(points, np.float32).ravel(),
        'labels': np.array(labels, np.float32).ravel(),
    }
    meta = {'names': names, 'materials': V.M, 'strides': {'roads': 10, 'areas': 5, 'rings': 2, 'curbs': 2, 'rails': 4, 'waterways': 3, 'barriers': 4, 'crossings': 6, 'junctions': 2, 'points': 4, 'labels': 4},
            'roadClasses': V.RC, 'source': 'OpenStreetMap contributors (ODbL)'}
    sz = pack.write(os.path.join(OUT, 'vectors.bin.gz'), arrays, meta)
    log('vectors written raw', sz, 'gz', os.path.getsize(os.path.join(OUT, 'vectors.bin.gz')))
    # sidewalks chunked by 256 m
    CH = 256.0
    ncx = int((geo.DET_X1 - geo.DET_X0) / CH); ncz = int((geo.DET_Z1 - geo.DET_Z0) / CH)
    t3 = tris.reshape(-1, 3, 2)
    cxy = t3.mean(1)
    ch = (np.clip(((cxy[:, 1] - geo.DET_Z0) // CH).astype(int), 0, ncz - 1) * ncx + np.clip(((cxy[:, 0] - geo.DET_X0) // CH).astype(int), 0, ncx - 1))
    order = np.argsort(ch, kind='stable')
    ptint = paving_tint(t3, tkind, log)
    t3 = t3[order]; ch = ch[order]; tkind = tkind[order]; ptint = ptint[order]
    first = np.searchsorted(ch, np.arange(ncx * ncz)).astype(np.uint32)
    count = np.bincount(ch, minlength=ncx * ncz).astype(np.uint32)
    sz = pack.write(os.path.join(OUT, 'sidewalks.bin.gz'), {'tris': t3.ravel().astype(np.float32), 'kind': tkind, 'tint': ptint.ravel(), 'chunkFirst': first, 'chunkCount': count},
                    {'chunk': {'size': CH, 'x0': geo.DET_X0, 'z0': geo.DET_Z0, 'nx': ncx, 'nz': ncz}})
    log('sidewalks written raw', sz, 'gz', os.path.getsize(os.path.join(OUT, 'sidewalks.bin.gz')))
    with open(os.path.join(CACHE, 'vectors_geo.pkl'), 'wb') as fh:
        pickle.dump({'medians': [(m[1], m[2]) for m in medians], 'asphalt': asphalt, 'sidewalk': sidewalk, 'roads': [(r['line'], r['cls'], r['w'], r['flags']) for r in roads], 'areas': areas, 'rails': rails, 'wways': wways}, fh, protocol=pickle.HIGHEST_PROTOCOL)


if want('vectors'):
    import math
    step_vectors()


def step_paint():
    """Paint vector layers over the inpainted orthophoto → ground.webp (albedo) + splat.webp (RGBA weights) at 2 m."""
    import vectors as V, paint
    from PIL import Image, ImageDraw
    log('paint ground')
    base = np.load(os.path.join(CACHE, 'ground_rgb.npy')).astype(np.float32)
    LID = load_lidar()
    if LID is not None:
        # the orthophoto sees tree crowns, not the ground below them: refill those cells from the surroundings
        gstep = (geo.DET_X1 - geo.DET_X0) / base.shape[1]
        can = lidar_mod.canopy_mask(LID, geo.DET_X0, geo.DET_Z0, base.shape[1], base.shape[0], gstep)
        # only in the town fabric (paved ground under street trees); natural areas keep the photo
        from scipy import ndimage as _nd
        with open(os.path.join(CACHE, 'buildings_recs.pkl'), 'rb') as fh:
            brecs = pickle.load(fh)
        bim = Image.new('L', (base.shape[1], base.shape[0]), 0); bd = ImageDraw.Draw(bim)
        for poly, *_ in brecs:
            bd.polygon([((x - geo.DET_X0) / gstep, (z - geo.DET_Z0) / gstep) for x, z in poly.exterior.coords], fill=255)
        town = _nd.binary_dilation(np.asarray(bim) > 0, iterations=12)
        with open(os.path.join(CACHE, 'vectors_geo.pkl'), 'rb') as fh:
            G0 = pickle.load(fh)
        fim = Image.new('L', (base.shape[1], base.shape[0]), 0); fd = ImageDraw.Draw(fim)
        for mat, prio, rings, ni in G0['areas']:
            if mat == V.M['FOREST']:
                fd.polygon([((x - geo.DET_X0) / gstep, (z - geo.DET_Z0) / gstep) for x, z in rings[0]], fill=255)
        can_all = can.copy()
        # ... and the carriageway anywhere: under the pines of Gavà Mar or of a road through the woods the photo
        # shows crowns where the ground is asphalt
        aim = Image.new('L', (base.shape[1], base.shape[0]), 0); ad = ImageDraw.Draw(aim)
        for p_ in osmmod.polys_of(G0['asphalt']):
            ad.polygon([((x - geo.DET_X0) / gstep, (z - geo.DET_Z0) / gstep) for x, z in p_.exterior.coords], fill=255)
            for r_ in p_.interiors:
                ad.polygon([((x - geo.DET_X0) / gstep, (z - geo.DET_Z0) / gstep) for x, z in r_.coords], fill=0)
        can &= (town & ~(np.asarray(fim) > 0)) | (np.asarray(aim) > 0)
        log('canopy cells (town)', int(can.sum()), 'of', can.size)
        base = inpaint(base, ~can)
        # debug: Rambla de Maria Casas / centre
        cj, ci = int((-1674 - geo.DET_Z0) / gstep), int((-929 - geo.DET_X0) / gstep)
        Image.fromarray(np.clip(base[cj - 150:cj + 150, ci - 150:ci + 150], 0, 255).astype(np.uint8)).resize((600, 600)).save(os.path.join(DEBUG, 'ground_nocanopy_town.jpg'), quality=88)
    with open(os.path.join(CACHE, 'vectors_geo.pkl'), 'rb') as fh:
        G = pickle.load(fh)
    SS = 2   # draw at 1 m, downsample to 2 m
    RES = 2.0 / SS
    H, W = base.shape[0] * SS, base.shape[1] * SS
    up = np.asarray(Image.fromarray(base.astype(np.uint8)).resize((W, H), Image.BILINEAR)).astype(np.float32)
    lum = up.mean(-1, keepdims=True)
    from scipy import ndimage as _nd
    lum_s = _nd.gaussian_filter(lum[..., 0], 6)[..., None]
    col = up.copy()
    splat = np.zeros((H, W, 4), np.float32)
    splat[..., 2] = 0.3; splat[..., 3] = 0.7   # default: natural ground
    inv_m = {v: k for k, v in V.M.items()}
    def P(c):
        return [((x - geo.DET_X0) / RES, (z - geo.DET_Z0) / RES) for x, z in c]
    def apply(maskimg, name, rgb_px=None):
        m = (np.asarray(maskimg, np.float32) / 255.0)[..., None]
        if m.max() == 0:
            return
        rgb, w4, keep = paint.PAL[name]
        rgb = np.array(rgb, np.float32) if rgb_px is None else rgb_px
        # keep some ortho luminance variation, recoloured to the material
        target = rgb * (1 - keep) + up * keep
        if keep < 0.5:
            # only a faint, blurred trace of the photo (kills baked shadows/cars on roads)
            target = target * (0.94 + 0.12 * (lum_s / np.maximum(lum_s.mean(), 1)))
        col[:] = col * (1 - m) + target * m
        splat[:] = splat * (1 - m) + np.array(w4, np.float32) * m
    def poly_mask(polys_rings):
        im = Image.new('L', (W, H), 0); d = ImageDraw.Draw(im)
        for rings in polys_rings:
            d.polygon(P(rings[0]), fill=255)
            for h in rings[1:]:
                d.polygon(P(h), fill=0)
        return im
    # areas by priority (already sorted)
    by_mat = {}
    for mat, prio, rings, ni in G['areas']:
        by_mat.setdefault((prio, mat), []).append(rings)
    for (prio, mat), lst in sorted(by_mat.items()):
        name = inv_m[mat]
        if name in paint.PAL:
            apply(poly_mask(lst), name)
    log('areas painted')
    # waterways
    im = Image.new('L', (W, H), 0); d = ImageDraw.Draw(im)
    for ln, w in G['wways']:
        d.line(P(ln.coords), fill=255, width=max(1, int(w / RES)))
    apply(im, 'WATER')
    # rails: ballast
    im = Image.new('L', (W, H), 0); d = ImageDraw.Draw(im)
    for ln, kind, br in G['rails']:
        if kind in (0, 1) and not br:
            d.line(P(ln.coords), fill=255, width=int(4.2 / RES), joint='curve')
    apply(im, 'BALLAST')
    # sidewalks
    def geom_mask(g):
        im = Image.new('L', (W, H), 0); d = ImageDraw.Draw(im)
        for p in osmmod.polys_of(g):
            d.polygon(P(p.exterior.coords), fill=255)
            for r in p.interiors:
                d.polygon(P(r.coords), fill=0)
        return im
    apply(geom_mask(G['sidewalk']), 'SIDEWALK')
    log('sidewalks painted')
    # minor roads / paths
    for group, name in (((10, 9), 'PAVING'), ((13, 11), 'DIRT_ROAD'), ((12,), 'CYCLE')):
        im = Image.new('L', (W, H), 0); d = ImageDraw.Draw(im)
        for ln, cls, w, flags in G['roads']:
            if cls in group and not (flags & 6):
                d.line(P(ln.coords), fill=255, width=max(1, int(w / RES)), joint='curve')
        apply(im, name)
    # unpaved motor roads
    im = Image.new('L', (W, H), 0); d = ImageDraw.Draw(im)
    for ln, cls, w, flags in G['roads']:
        if cls in V.MOTOR and (flags & 32) and not (flags & 6):
            d.line(P(ln.coords), fill=255, width=max(1, int(w / RES)), joint='curve')
    apply(im, 'DIRT_ROAD')
    # asphalt
    am = geom_mask(G['asphalt'])
    hidden = np.repeat(np.repeat(can_all, SS, 0), SS, 1) if LID is not None else None
    apply(am, 'ASPHALT', asphalt_colour(up, np.asarray(am) > 127, log, skip=hidden))
    log('asphalt painted')
    # downsample
    out = Image.fromarray(np.clip(col, 0, 255).astype(np.uint8)).resize((W // SS, H // SS), Image.LANCZOS)
    out.save(os.path.join(OUT, 'ground.webp'), quality=88, method=6)
    # alpha stores 1 - granular: most of the town has no granular weight, and alpha = 0 would let the
    # WebP encoder and the browser's premultiplied decode throw the RGB weights (asphalt!) away
    s8 = np.clip(splat * 255, 0, 255).astype(np.uint8)
    s8[..., 3] = 255 - s8[..., 3]
    sp = Image.fromarray(s8, 'RGBA').resize((W // SS, H // SS), Image.BILINEAR)
    sp.save(os.path.join(OUT, 'splat.webp'), quality=90, method=6, exact=True)
    o2 = np.asarray(out)
    Image.fromarray(o2[1500:2200, 400:1200]).save(os.path.join(DEBUG, 'paint_town.jpg'), quality=88)
    Image.fromarray(o2[3100:3600, 800:1700]).save(os.path.join(DEBUG, 'paint_mar.jpg'), quality=88)
    log('paint done', os.path.getsize(os.path.join(OUT, 'ground.webp')), os.path.getsize(os.path.join(OUT, 'splat.webp')))


if want('paint'):
    step_paint()


def step_trees():
    import ortho as orthomod, trees as TR, vectors as V, pack
    from PIL import Image, ImageDraw
    from shapely.geometry import Point
    from shapely.strtree import STRtree
    log('trees: exclusion mask')
    ort = orthomod.Ortho(RAW)
    Hh, Ww = ort.fine.shape[:2]
    with open(os.path.join(CACHE, 'buildings_recs.pkl'), 'rb') as fh:
        recs = pickle.load(fh)
    with open(os.path.join(CACHE, 'vectors_geo.pkl'), 'rb') as fh:
        G = pickle.load(fh)
    ex = Image.new('L', (Ww, Hh), 0); d = ImageDraw.Draw(ex)
    def P(c):
        return [((x - ort.fx0) / ort.fres, (z - ort.fz0) / ort.fres) for x, z in c]
    for poly, roof, style, height, ni in recs:
        d.polygon(P(poly.buffer(0.6).exterior.coords), fill=255)
    # crops / turf / water / pools are green but not trees
    for mat, prio, rings, ni in G['areas']:
        if mat in (V.M['FARMLAND'], V.M['PITCH_TURF'], V.M['WATER'], V.M['GREENHOUSE'], V.M['GRASS'] if False else -1, V.M['TARTAN'], V.M['COURT']):
            d.polygon(P(rings[0]), fill=255)
    exm = np.asarray(ex) > 0
    LID = load_lidar()
    meas_h = None
    if LID is not None:
        log('trees: lidar canopy height model')
        bimg = Image.new('L', (LID.W, LID.H), 0); bd = ImageDraw.Draw(bimg)
        # footprints widened 1.5 m: balconies, eaves and awnings stick out that far over the sidewalk and, rough and
        # often with plants, read as a crown as tall as the block (a 17.7 m "tree" on the balcony line of the
        # avinguda de l'Eramprunyà, where the street trees are 4 m)
        for poly, roof, style, height, ni in recs:
            bd.polygon([((x - LID.X0) / LID.res, (z - LID.Z0) / LID.res) for x, z in poly.buffer(1.5, join_style=2).exterior.coords], fill=255)
        bmask = np.asarray(bimg) > 0
        del bimg
        tl = lidar_mod.detect_trees(LID, lambda j0, i0, h, w: bmask[j0:j0 + h, i0:i0 + w], ort, log=log)
        log('lidar trees', len(tl))
        det = tl[:, :3].copy()
        meas_h = tl[:, 3].copy(); meas_g = tl[:, 4].copy()
    else:
        log('trees: detect')
        det = TR.detect(ort.fine, ort.fx0, ort.fz0, ort.fres, exm)
    log('detected crowns', len(det))
    if meas_h is not None:
        # narrow streets: small 'crowns' over the street are balconies with plants, awnings or signs, not trees
        import vectors as V
        nroads = [(ln, w) for ln, cls, w, fl in G['roads'] if (cls in V.MOTOR or cls == 8) and w <= 7.5 and not (fl & 6)]
        ntree = STRtree([r[0] for r in nroads])
        drop = np.zeros(len(det), bool)
        for k in range(len(det)):
            x, z, r = det[k]
            if r >= 1.8 or meas_h[k] >= 8.0:
                continue
            p = Point(x, z)
            for j in ntree.query(p.buffer(6.5)):
                ln, w = nroads[j]
                if ln.distance(p) < w / 2 + 2.2:
                    drop[k] = True; break
        log('narrow-street clutter removed', int(drop.sum()))
        det, meas_h, meas_g = det[~drop], meas_h[~drop], meas_g[~drop]
    # AMB 1:1000 surveyed trunks (VEG_03 arbre aïllat): exact positions; the LiDAR crown gives size and height
    from shapely import contains_xy
    surveyed = np.zeros(len(det), bool)
    CT = get_ct1m() if meas_h is not None else None
    if CT:
        import ct1m as ct1m_mod
        from scipy.spatial import cKDTree
        cov = ct1m_mod.coverage(RAW)
        tp = np.array([(x, z) for x, y, z, a, cas in ct1m_mod.points(CT, ('VEG_03',))], np.float64).reshape(-1, 2)
        street = G['asphalt'].union(G['sidewalk'])
        incov = contains_xy(cov, det[:, 0], det[:, 1])
        kd = cKDTree(det[:, :2])
        cand = []
        for i, js in enumerate(kd.query_ball_point(tp, 3.5)):
            for j in js:
                cand.append((float(np.hypot(*(det[j, :2] - tp[i]))), i, j))
        cand.sort()
        t_of = np.full(len(tp), -1); c_used = np.zeros(len(det), bool)
        for dd, i, j in cand:
            if t_of[i] < 0 and not c_used[j]:
                t_of[i] = j; c_used[j] = True
        nd, nh, ng, nsv = [], [], [], []
        from scipy import ndimage
        n_fb = [0, 0]
        # spacing between surveyed trunks: in a park or an avenue of old plane trees the crowns touch, and the detection
        # finds one crown for several trunks; the others take their radius from their height and that spacing
        nn_d = cKDTree(tp).query(tp, k=2)[0][:, 1] if len(tp) > 1 else np.full(len(tp), 10.0)
        for i, (x, z) in enumerate(tp):
            j = t_of[i]
            if j >= 0:
                nd.append((x, z, det[j, 2])); nh.append(meas_h[j]); ng.append(meas_g[j])
            else:
                # young or small tree under the crown detection threshold: height from the canopy model
                ii, jj = int((x - LID.X0) / LID.res), int((z - LID.Z0) / LID.res)
                # (not over a building: next to a facade the highest point within a metre is a balcony, an awning or
                # the roof, and the tree came out as tall as the block, stretched into a bare pole. The footprints
                # are widened 1 m more here, on top of the 1.5 m of the detection mask)
                hh = 0.0
                if 4 <= ii < LID.W - 4 and 4 <= jj < LID.H - 4:
                    w_ = (LID.dsm[jj - 2:jj + 3, ii - 2:ii + 3] - LID.dtm[jj - 2:jj + 3, ii - 2:ii + 3])
                    bm_ = ndimage.binary_dilation(bmask[jj - 4:jj + 5, ii - 4:ii + 5], iterations=2)[2:7, 2:7]
                    w_ = np.where(bm_, np.nan, w_)
                    hh = float(np.nanmax(w_)) if np.isfinite(w_).any() else 0.0
                    n_fb[0] += 1; n_fb[1] += int(bm_.any())
                hh = hh if 2.5 <= hh <= 25 else 4.0
                # crown radius ~0.28 x height, up to 2.6 m; past that, as far as 0.8 x the gap to the next trunk allows
                # (crowns in a row overlap a little), up to 4.5 m. (Until 2026-12-20 always capped at 2.6 m: a 15 m
                # plane tree in a park came out as a pole with a small crown on top)
                r_ = float(np.clip(hh * 0.28, 1.0, 2.6))
                r_ = max(r_, min(hh * 0.28, 0.8 * float(nn_d[i]), 4.5))
                nd.append((x, z, r_)); nh.append(hh); ng.append(0.0)
            nsv.append(True)
        # crowns inside the surveyed area that match no trunk: keep them off the street (gardens, parks)
        on_street = contains_xy(street, det[:, 0], det[:, 1])
        keepc = ~c_used & ~(incov & on_street)
        log('ct1m trees', len(tp), 'matched crowns', int(c_used.sum()), 'crowns dropped on surveyed streets', int((~c_used & incov & on_street).sum()),
            'height from the canopy model', n_fb[0], 'next to a building', n_fb[1])
        det = np.concatenate([np.array(nd, np.float32).reshape(-1, 3), det[keepc]])
        meas_h = np.concatenate([np.array(nh, np.float32), meas_h[keepc]])
        meas_g = np.concatenate([np.array(ng, np.float32), meas_g[keepc]])
        surveyed = np.concatenate([np.ones(len(nd), bool), np.zeros(int(keepc.sum()), bool)])
    if meas_h is not None:
        del bmask
    # move crowns that sit on the carriageway to the nearest sidewalk edge (street trees)
    asphalt = G['asphalt']
    on_road = contains_xy(asphalt, det[:, 0], det[:, 1])
    log('crowns over asphalt', int(on_road.sum()))
    keep = []
    keep_h = []
    from shapely.ops import nearest_points
    sidewalk = G['sidewalk']
    sw_tree = STRtree(osmmod.polys_of(sidewalk))
    sw_list = osmmod.polys_of(sidewalk)
    moved = 0
    snap = 2.5 if meas_h is not None else 4.5
    for k in range(len(det)):
        x, z, r = det[k]
        hk = float(meas_h[k]) if meas_h is not None else -1.0
        if surveyed[k]:
            keep.append((x, z, r, 1)); keep_h.append(hk)            # surveyed trunk: exact
        elif on_road[k]:
            p = Point(x, z)
            j = sw_tree.nearest(p)
            q = nearest_points(sw_list[j], p)[0] if j is not None else None
            if q is None or q.distance(p) > snap:
                if meas_h is not None:
                    keep.append((x, z, r, 1)); keep_h.append(hk)   # median / boulevard tree, trust the lidar
                continue
            # place trunk 0.6 m inside the sidewalk from the curb
            dx, dz = q.x - x, q.y - z; L = max(np.hypot(dx, dz), 1e-3)
            keep.append((q.x + dx / L * 0.6, q.y + dz / L * 0.6, r, 1)); keep_h.append(hk); moved += 1
        else:
            keep.append((x, z, r, 0)); keep_h.append(hk)
    det = np.array(keep, np.float32)
    det_h = np.array(keep_h, np.float32)
    log('street trees moved to sidewalks', moved)
    # OSM trees
    o = get_osm()
    osm_t = []
    for nid, x, z, t in o.points(lambda t: t.get('natural') == 'tree'):
        palm = t.get('leaf_type') == 'palmleaf' or any(k in (t.get('genus', '') + t.get('species', '') + t.get('taxon', '')) for k in ('Phoenix', 'Washingtonia', 'palm', 'Palm', 'Chamaerops'))
        osm_t.append((x, z, 3.0, 3 if palm else 2))
    osm_t = np.array(osm_t, np.float32).reshape(-1, 4)
    # merge: drop detections within 3 m of an OSM tree
    from scipy.spatial import cKDTree
    osm_h = np.full(len(osm_t), -1.0, np.float32)
    if len(osm_t) and len(det):
        # an OSM tree next to a lidar crown: keep the lidar position/size, take the OSM species hint
        kd = cKDTree(det[:, :2])
        dd, nn = kd.query(osm_t[:, :2])
        for k in range(len(osm_t)):
            if dd[k] < 3.0:
                if osm_t[k, 3] == 3:
                    det[nn[k], 3] = 3
                osm_t[k, 3] = -1
        osm_t = osm_t[osm_t[:, 3] >= 0]; osm_h = osm_h[:len(osm_t)]
    allt = np.concatenate([osm_t, det]) if len(osm_t) else det
    all_h = np.concatenate([osm_h, det_h]) if len(osm_t) else det_h
    # species by context
    areas_by = {}
    for mat, prio, rings, ni in G['areas']:
        areas_by.setdefault(mat, []).append(rings[0])
    from shapely.geometry import Polygon
    def union_of(mats):
        ps = []
        for m in mats:
            for r in areas_by.get(m, []):
                try:
                    ps.append(Polygon(r).buffer(0))
                except Exception:
                    pass
        from shapely.ops import unary_union
        return unary_union(ps) if ps else Polygon()
    forest = union_of([V.M['FOREST']])
    park = union_of([V.M['PARK'], V.M['GRASS']])
    cem = union_of([V.M['CEMETERY']])
    orch = union_of([V.M['ORCHARD'], V.M['FARMLAND']])
    beach = union_of([V.M['BEACH']])
    sp = np.zeros(len(allt), np.int32)
    rng = np.random.default_rng(7)
    xs, zs = allt[:, 0], allt[:, 1]
    in_forest = contains_xy(forest, xs, zs); in_park = contains_xy(park, xs, zs); in_cem = contains_xy(cem, xs, zs)
    in_orch = contains_xy(orch, xs, zs); near_beach = contains_xy(beach.buffer(120), xs, zs)
    terr, T = terrain_sampler()
    hh = terr(xs, zs)
    # street alignment trees: one species per street (rows are homogeneous in Gavà)
    import zlib
    from shapely.geometry import LineString
    VP = pack.load(os.path.join(OUT, 'vectors.bin.gz'))
    vnames = VP['meta']['names']; VR = VP['arrays']['roads'].reshape(-1, 10); VPts = VP['arrays']['pts'].reshape(-1, 2)
    rlines, rname = [], []
    for s_, n_, cls_, *_r, ni_ in VR:
        if ni_ >= 0 and n_ >= 2 and cls_ <= 10:
            rlines.append(LineString(VPts[s_:s_ + n_])); rname.append(vnames[ni_])
    rtree = STRtree(rlines)
    # species seen on Street View, street by street (tools/mapbuild/review/street_trees.json: {street name: species});
    # elsewhere a guess: plane trees and other broadleaves (lledoner, melia, tipuana, orange) line almost every street
    # in Gavà; palm rows only on the seafront
    SPN = {'stone_pine': 0, 'aleppo_pine': 1, 'plane': 2, 'palm': 3, 'broadleaf': 4, 'cypress': 5, 'olive': 6, 'shrub': 7, 'washingtonia': 8}
    st_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'review', 'street_trees.json')
    st_seen = {}
    if os.path.exists(st_file):
        with open(st_file, encoding='utf-8') as fh:
            st_seen = {k: SPN[v] for k, v in json.load(fh).items() if not k.startswith('_') and v in SPN}
        log('street tree species from Street View', len(st_seen))
    def street_species(nm):
        if nm in st_seen:
            return st_seen[nm]
        low = nm.lower()
        if 'rambla' in low:
            return 2
        if 'marítim' in low or 'maritim' in low:
            return 3
        hsh = zlib.crc32(nm.encode()) % 100
        return 2 if hsh < 40 else 4 if hsh < 92 else 0
    # trees inside Catastro blocks stand in yards and gardens, not in the street's row
    blocks_t = cached('catastro_blocks', load_blocks)
    in_block = contains_xy(blocks_t, xs, zs) if blocks_t is not None else np.zeros(len(allt), bool)
    near_street = np.full(len(allt), -1, np.int32)
    for k in range(len(allt)):
        if in_forest[k] or in_park[k] or hh[k] > 40 or in_block[k]:
            continue
        p_ = Point(xs[k], zs[k])
        j_ = rtree.nearest(p_)
        if j_ is not None and rlines[j_].distance(p_) < 9.0:
            near_street[k] = street_species(rname[j_])
    log('street-aligned trees', int((near_street >= 0).sum()))
    for k in range(len(allt)):
        src = allt[k, 3]
        hk, rk = all_h[k], allt[k, 2]
        if hk > 0 and hk < 3.2:
            sp[k] = 7; continue                      # bush / hedge-sized
        if hk > 6 and rk < 0.12 * hk and rk < 1.7:
            # tall and narrow: cypress / poplar, or a washingtonia palm in gardens and the seafront
            sp[k] = 8 if (not in_cem[k] and (near_beach[k] or in_park[k]) and rng.random() < 0.35) else 5; continue
        if src == 3:
            sp[k] = 3 if rng.random() < 0.6 else 8; continue
        if near_street[k] >= 0 and (hk < 0 or hk >= 3.2):
            sp[k] = near_street[k]; continue
        if src == 1 or (src == 2 and not in_park[k] and not in_forest[k]):
            sp[k] = 2 if rng.random() < 0.75 else 4; continue
        z = zs[k]
        if in_cem[k]:
            sp[k] = 5 if rng.random() < 0.8 else 4
        elif in_orch[k]:
            sp[k] = 6 if rng.random() < 0.5 else 4
        elif hh[k] > 40:
            sp[k] = 1 if rng.random() < 0.75 else (7 if rng.random() < 0.6 else 4)
        elif z > 1500 or in_forest[k]:
            # Gavà Mar / Delta pinewoods: stone pines dominate
            sp[k] = 0 if rng.random() < 0.85 else (3 if near_beach[k] and rng.random() < 0.5 else 4)
        elif in_park[k]:
            r = rng.random()
            sp[k] = 2 if r < 0.35 else 0 if r < 0.55 else 3 if r < 0.65 else 4
        else:
            # gardens and yards: mostly broadleaves, some pines, few palms
            r = rng.random()
            sp[k] = 4 if r < 0.6 else 0 if r < 0.78 else 2 if r < 0.9 else 3
    radius = allt[:, 2]
    # tree heights: measured by the lidar, else from the crown radius by species
    hfac = np.array([2.6, 3.0, 3.0, 2.8, 2.0, 5.0, 1.4, 0.9, 4.0], np.float32)
    seeds = rng.random(len(allt)).astype(np.float32)
    heights = np.where(all_h > 0, all_h, np.clip(radius * hfac[sp] * (0.8 + 0.4 * seeds), 2.0, 22.0)).astype(np.float32)
    heights = np.clip(heights, 1.0, 30.0)
    # hedges and bushes (LiDAR low vegetation): bush instances on a jittered grid, sparser in natural areas
    LV = get_lowveg()
    if LV is not None:
        from scipy import ndimage
        LIDv = load_lidar()
        bx, bz, bh = [], [], []
        T_ = 500
        for tj in range(0, LIDv.H, T_):
            for ti in range(0, LIDv.W, T_):
                m = LV[tj:tj + T_, ti:ti + T_]
                if not m.any():
                    continue
                nd = np.nan_to_num(np.asarray(LIDv.dsm[tj:tj + T_, ti:ti + T_], np.float32) - np.asarray(LIDv.dtm[tj:tj + T_, ti:ti + T_], np.float32))
                ndm = ndimage.maximum_filter(np.where(m, nd, 0), 3)
                h_, w_ = m.shape
                x0_, z0_ = LIDv.X0 + ti * LIDv.res, LIDv.Z0 + tj * LIDv.res
                for sp_m in (1.4,):
                    gx = np.arange(x0_ + sp_m / 2, x0_ + w_ * LIDv.res, sp_m); gz = np.arange(z0_ + sp_m / 2, z0_ + h_ * LIDv.res, sp_m)
                    GX, GZ = np.meshgrid(gx, gz)
                    GX = GX + rng.uniform(-0.45, 0.45, GX.shape) * sp_m; GZ = GZ + rng.uniform(-0.45, 0.45, GZ.shape) * sp_m
                    ii = np.clip(((GX - x0_) / LIDv.res).astype(int), 0, w_ - 1); jj = np.clip(((GZ - z0_) / LIDv.res).astype(int), 0, h_ - 1)
                    ok = m[jj, ii]
                    bx.append(GX[ok]); bz.append(GZ[ok]); bh.append(ndm[jj[ok], ii[ok]])
        bx = np.concatenate(bx) if bx else np.zeros(0); bz = np.concatenate(bz) if bz else np.zeros(0); bh = np.concatenate(bh) if bh else np.zeros(0)
        # no shrub grows on the carriageway (medians and islands are already cut out of it), and a row of waste
        # containers is ~1.3 m tall and boxy like a hedge to the LiDAR: drop what falls on them
        if len(bx):
            onroad = contains_xy(G['asphalt'], bx, bz)
            ppath = os.path.join(OUT, 'props.bin.gz')
            oncont = np.zeros(len(bx), bool)
            if os.path.exists(ppath):
                import pack as _pk
                from scipy.spatial import cKDTree as _KD
                PR = _pk.load(ppath)['arrays']['props'].reshape(-1, 6)
                C_ = PR[PR[:, 3] == 3][:, :2]
                if len(C_):
                    d_, _ = _KD(C_).query(np.c_[bx, bz], distance_upper_bound=1.8)
                    oncont = np.isfinite(d_)
            drop_ = onroad | oncont
            log('lidar bushes dropped: on the carriageway', int(onroad.sum()), 'on container rows', int((oncont & ~onroad).sum()))
            bx, bz, bh = bx[~drop_], bz[~drop_], bh[~drop_]
        # surveyed planted medians: the clipped hedge itself is a solid in the walls step; a few shrubs every
        # ~2.2 m stand a little above it so its top is not a ruler-straight box
        meds = G.get('medians', [])
        if meds:
            from shapely.ops import unary_union as _uu
            MP = _uu([cl.buffer(w / 2) for cl, w in meds])
            inm = contains_xy(MP, bx, bz)
            bx, bz, bh = bx[~inm], bz[~inm], bh[~inm]
            mx, mz, mh = [], [], []
            for cl, w in meds:
                for s_ in np.arange(0.8, cl.length - 0.5, 2.2):
                    p_ = cl.interpolate(s_ + rng.uniform(-0.5, 0.5))
                    mx.append(p_.x); mz.append(p_.y)
            mx, mz = np.array(mx), np.array(mz)
            if len(mx):
                j_, i_ = LIDv.ij(mx, mz)
                okk = (j_ >= 0) & (j_ < LIDv.H) & (i_ >= 0) & (i_ < LIDv.W)
                hh_ = np.full(len(mx), 1.0)
                ndv = np.asarray(LIDv.dsm[j_[okk], i_[okk]], np.float32) - np.asarray(LIDv.dtm[j_[okk], i_[okk]], np.float32)
                hh_[okk] = np.where((ndv > 0.5) & (ndv < 2.2), ndv, 1.0)
                hh_ = hh_ + rng.uniform(0.08, 0.25, len(hh_))
                bx = np.concatenate([bx, mx]); bz = np.concatenate([bz, mz]); bh = np.concatenate([bh, hh_])
            log('median hedge bushes', len(mx))
        # natural areas already carry scattered scrub: thin the LiDAR bushes there
        nat = contains_xy(forest, bx, bz)
        keepb = ~nat | (rng.random(len(bx)) < 0.25)
        bx, bz, bh = bx[keepb], bz[keepb], np.clip(bh[keepb], 0.5, 2.5)
        nb = len(bx)
        log('lidar bushes', nb, 'in natural areas', int((nat & keepb).sum()))
        xs = np.concatenate([xs, bx.astype(np.float32)]); zs = np.concatenate([zs, bz.astype(np.float32)])
        radius = np.concatenate([radius, (0.75 + 0.25 * rng.random(nb)).astype(np.float32) * np.clip(bh / 1.4, 0.7, 1.3)])
        heights = np.concatenate([heights, bh.astype(np.float32)])
        sp = np.concatenate([sp, np.full(nb, 7, sp.dtype)])
        seeds = np.concatenate([seeds, rng.random(nb).astype(np.float32)])
        allt = np.concatenate([allt, np.zeros((nb, allt.shape[1]), allt.dtype)])
    log('trees total', len(allt), 'species', np.bincount(sp, minlength=9).tolist())
    CH = 256.0
    ncx = int((geo.DET_X1 - geo.DET_X0) / CH); ncz = int((geo.DET_Z1 - geo.DET_Z0) / CH)
    ch = (np.clip(((zs - geo.DET_Z0) // CH).astype(int), 0, ncz - 1) * ncx + np.clip(((xs - geo.DET_X0) // CH).astype(int), 0, ncx - 1))
    order = np.argsort(ch, kind='stable')
    rec = np.stack([xs, zs, radius, heights, sp.astype(np.float32), seeds], 1)[order].astype(np.float32)
    ch = ch[order]
    first = np.searchsorted(ch, np.arange(ncx * ncz)).astype(np.uint32)
    count = np.bincount(ch, minlength=ncx * ncz).astype(np.uint32)
    sz = pack.write(os.path.join(OUT, 'trees.bin.gz'), {'trees': rec.ravel(), 'chunkFirst': first, 'chunkCount': count},
                    {'stride': 6, 'chunk': {'size': CH, 'x0': geo.DET_X0, 'z0': geo.DET_Z0, 'nx': ncx, 'nz': ncz},
                     'species': ['stone_pine', 'aleppo_pine', 'plane', 'palm', 'broadleaf', 'cypress', 'olive', 'shrub', 'washingtonia']})
    log('trees written', sz, os.path.getsize(os.path.join(OUT, 'trees.bin.gz')))
    # debug overlay
    small = Image.fromarray(ort.fine[1200:2000, 1200:2400].copy())
    dd = ImageDraw.Draw(small)
    cols = [(255, 0, 0), (255, 128, 0), (0, 255, 255), (255, 0, 255), (255, 255, 0), (0, 0, 255), (0, 255, 0), (128, 128, 128), (255, 255, 255)]
    for x, z, r, h, s, sd in rec:
        i, j = x - ort.fx0 - 1200, z - ort.fz0 - 1200
        if 0 <= i < 1200 and 0 <= j < 800:
            dd.ellipse((i - r, j - r, i + r, j + r), outline=cols[int(s)])
    small.save(os.path.join(DEBUG, 'trees_town.jpg'), quality=85)
    small = Image.fromarray(ort.fine[5000:5600, 1800:2800].copy())
    dd = ImageDraw.Draw(small)
    for x, z, r, h, s, sd in rec:
        i, j = x - ort.fx0 - 1800, z - ort.fz0 - 5000
        if 0 <= i < 1000 and 0 <= j < 600:
            dd.ellipse((i - r, j - r, i + r, j + r), outline=cols[int(s)])
    small.save(os.path.join(DEBUG, 'trees_mar.jpg'), quality=85)


if want('trees'):
    step_trees()


def step_cars():
    """Parked cars where the 2022 LiDAR saw them (generic models; type from size, colour random)."""
    import vectors as V, pack
    from PIL import Image, ImageDraw
    from shapely.geometry import Point
    from shapely.strtree import STRtree
    LID = load_lidar()
    if LID is None:
        log('cars: no lidar'); return
    with open(os.path.join(CACHE, 'vectors_geo.pkl'), 'rb') as fh:
        G = pickle.load(fh)
    o = get_osm()
    park_polys = [g for k, t, g in o.areas(lambda t: t.get('amenity') == 'parking')]
    ptree = STRtree(park_polys) if park_polys else None
    roads = [(ln, cls, w, fl) for ln, cls, w, fl in G['roads'] if (cls in V.MOTOR or cls == 8) and not (fl & 6)]
    rtree = STRtree([r[0] for r in roads])
    rng = np.random.default_rng(11)
    # the detections (LiDAR + ortho) are cached: CARS_REUSE=1 re-runs only the placement rules below
    vfile = os.path.join(CACHE, 'cars_vlist.pkl')
    if os.environ.get('CARS_REUSE') and os.path.exists(vfile):
        with open(vfile, 'rb') as fh:
            vlist, rstate = pickle.load(fh)
        rng.bit_generator.state = rstate
        log('cars: reusing', len(vlist), 'detections from', vfile)
    else:
        img = Image.new('L', (LID.W, LID.H), 0); d = ImageDraw.Draw(img)
        def P(c):
            return [((x - LID.X0) / LID.res, (z - LID.Z0) / LID.res) for x, z in c]
        for p in osmmod.polys_of(G['asphalt']):
            d.polygon(P(p.exterior.coords), fill=255)
            for r in p.interiors:
                d.polygon(P(r.coords), fill=0)
        npark = 0
        for k, t, g in o.areas(lambda t: t.get('amenity') == 'parking' and t.get('parking') not in ('underground', 'multi-storey')):
            for p in osmmod.polys_of(g):
                d.polygon(P(p.exterior.coords), fill=255); npark += 1
        log('cars: drive mask (parking areas %d)' % npark)
        dm = np.asarray(img) > 0
        del img
        blobs = lidar_mod.detect_vehicles(LID, lambda j0, i0, h, w: dm[j0:j0 + h, i0:i0 + w], log=log)
        del dm
        veh, cont = lidar_mod.split_blobs(blobs)
        log('vehicles', len(veh), 'container rows', len(cont), 'units', int(cont[:, 3].sum()) if len(cont) else 0)
        # (x, z, long-axis angle, length, height, source 0 lidar / 1 ortho, colour 0xRRGGBB or 0)
        vlist = [(float(a), float(b), float(c), float(d), float(e), 0, 0) for a, b, c, d, e in veh]
        with open(os.path.join(CACHE, 'containers.pkl'), 'wb') as fh:
            pickle.dump(cont, fh)
        # placement rules: parked cars sit against the game's curb, aligned parallel / battery / 45°;
        # LiDAR returns in the middle of a carriageway are moving traffic and are dropped
        # vehicles of the 10 cm ortho (2020, marks step): they complete the rows the 2022 LiDAR missed. Only where cars
        # park: beside a pavement (curb) or in a car park, off motorways and trunk roads (verges, guard rails and
        # medians there make car-like strips), and not over a LiDAR car
        ofile = os.path.join(CACHE, 'ortho_cars.npy')
        if os.path.exists(ofile):
            OC = np.load(ofile)
            sw = G['sidewalk']
            swtree = STRtree(list(osmmod.polys_of(sw)))
            swl = list(osmmod.polys_of(sw))
            from scipy.spatial import cKDTree as _KD
            lk = _KD(np.array([(v[0], v[1]) for v in vlist])) if vlist else None
            nadd, why = 0, collections.Counter()
            for x, z, ang, Lc, Wc, r, g, b in OC:
                p = Point(x, z)
                in_lot = ptree is not None and any(park_polys[j].contains(p) for j in ptree.query(p))
                j = rtree.nearest(p)
                if j is not None and roads[j][1] in (1, 2) and not in_lot:
                    why['motorway'] += 1; continue
                if not in_lot:
                    reach = 2.9 if Wc <= 2.8 and Lc > Wc else 5.6
                    near_sw = any(swl[k].distance(p) < reach for k in swtree.query(p.buffer(reach)))
                    if not near_sw:
                        why['no curb'] += 1; continue
                if lk is not None and lk.query_ball_point((x, z), 3.2):
                    why['lidar car'] += 1; continue
                h = 2.2 if Lc > 5.4 else (1.7 if rng.random() < 0.22 else 1.45)
                vlist.append((float(x), float(z), float(ang), float(Lc) + 0.3, h, 1, (int(r) << 16) | (int(g) << 8) | int(b)))
                nadd += 1
            log('ortho cars', len(OC), 'added', nadd, dict(why))
        with open(vfile, 'wb') as fh:
            pickle.dump((vlist, rng.bit_generator.state), fh)
    import shapely
    from shapely.prepared import prep as _prep
    from shapely.geometry import LineString as _LS, Polygon as _Poly
    from scipy.spatial import cKDTree as _KD2
    out, meta = [], []
    par_runs = collections.defaultdict(list)       # (road, side) -> along-positions of parallel-parked cars
    stats = collections.Counter()
    # Cars park against the game's own curb: the edge of the asphalt (sidewalks, medians, islands). Each detection is
    # referred to its nearest curb: parallel ones sit 1.05 m off it nose along the traffic, battery / angled ones
    # touch it with the angle shared by their row (painted bays run at 45-90°; a row of detections reads as one
    # angle, the single ones snap to 45 / 60 / 90). Where nobody parks (Reglamento General de Circulación, art. 94):
    # in junctions and within 5 m of them, on a zebra crossing, in the travel lanes. The detections include cars that
    # were driving or waiting when the LiDAR and the ortho were flown: whatever stands off the curb goes, unless it
    # sits side by side with others (an informal car park on a paved lot)
    VPk = pack.load(os.path.join(OUT, 'vectors.bin.gz'))
    # junctions: where three or more carriageway arms meet. A node where one OSM way merely continues into the next
    # is no junction (the old rule took every shared node and cleared the parking around it)
    deg = collections.Counter()
    for ln, cls, w, fl in roads:
        cs = list(ln.coords)
        for k_, c_ in enumerate(cs):
            deg[(round(c_[0], 2), round(c_[1], 2))] += 1 if k_ in (0, len(cs) - 1) else 2
    jn = np.array([k_ for k_, n_ in deg.items() if n_ >= 3], np.float64).reshape(-1, 2)
    log('junctions (3+ arms)', len(jn), 'shared way nodes', len(VPk['arrays']['junctions']) // 2)
    jtree = _KD2(jn)

    def obox(x, z, hd, L, W):
        c, s = math.cos(hd), math.sin(hd)
        return _Poly([(x + c * a - s * b, z + s * a + c * b) for a, b in ((-L / 2, -W / 2), (L / 2, -W / 2), (L / 2, W / 2), (-L / 2, W / 2))])
    # painted crossings as rectangles: 4 m of stripes along the road (+0.5 m clear each side), across all of it
    CRr = VPk['arrays']['crossings'].reshape(-1, 6)
    crp = [obox(c[0], c[1], c[2], c[5] + 1.0, c[3] + 2.0) for c in CRr]
    crtree = STRtree(crp)
    with open(os.path.join(CACHE, 'catastro.pkl'), 'rb') as fh:
        bpolys = [p_['poly'] for p_ in pickle.load(fh)[0]]
    btree = STRtree(bpolys)

    def hits(f, polys, tree, amin):
        return any(polys[q].intersection(f).area > amin for q in tree.query(f))
    asph_p, sw_p = _prep(G['asphalt']), _prep(G['sidewalk'])
    shapely.prepare(G['asphalt'])
    kpieces = []
    for poly in osmmod.polys_of(G['asphalt']):
        for r_ in [poly.exterior, *poly.interiors]:
            cs = list(r_.coords)
            for i0 in range(0, len(cs) - 1, 48):
                if len(cs[i0:i0 + 49]) >= 2:
                    kpieces.append(_LS(cs[i0:i0 + 49]))
    ktree = STRtree(kpieces)
    wrap = lambda a: ((a + math.pi / 2) % math.pi) - math.pi / 2      # axis angle in [-pi/2, pi/2)

    def curb_at(x, z):
        """Nearest curb: the point below (x, z) on it, normal into the road, tangent (road on its left), lateral
        distance of (x, z) into the road."""
        p = Point(x, z)
        pc = kpieces[ktree.nearest(p)]
        sk = pc.project(p); kp = pc.interpolate(sk)
        a_ = pc.interpolate(max(0.0, sk - 2.0)); b_ = pc.interpolate(min(pc.length, sk + 2.0))
        tx, tz = b_.x - a_.x, b_.y - a_.y; tl = math.hypot(tx, tz) or 1.0
        ux, uz = -tz / tl, tx / tl                                     # curb normal, into the road
        if not asph_p.contains(Point(kp.x + ux * 0.6, kp.y + uz * 0.6)):
            ux, uz = -ux, -uz
        tx, tz = uz, -ux
        lat, along = (x - kp.x) * ux + (z - kp.y) * uz, (x - kp.x) * tx + (z - kp.y) * tz
        return kp.x + tx * along, kp.y + tz * along, ux, uz, tx, tz, lat

    def across(qx, qz, ux, uz, maxd=40.0):
        """Asphalt straight across the road from a curb point (to the far curb, median or island)."""
        d_ = np.arange(0.3, maxd, 0.25)
        o_ = np.nonzero(~shapely.contains_xy(G['asphalt'], qx + ux * d_, qz + uz * d_))[0]
        return float(d_[o_[0]]) if len(o_) else maxd

    def nd_under(x, z, hd, Lc):
        c, s = math.cos(hd), math.sin(hd)
        a, b = np.meshgrid(np.linspace(-Lc / 2 + 0.3, Lc / 2 - 0.3, 9), np.linspace(-0.7, 0.7, 4))
        j, i = LID.ij((x + c * a - s * b).ravel(), (z + s * a + c * b).ravel())
        j = np.clip(j, 0, LID.H - 1); i = np.clip(i, 0, LID.W - 1)
        return np.nan_to_num(np.asarray(LID.dsm[j, i], np.float32) - np.asarray(LID.dtm[j, i], np.float32))
    dropped = []                                  # (x, z, heading, length, reason) for tools/review QA sheets
    import marks as _mk
    _OTc = _mk.Tiles(RAW) if os.path.isdir(os.path.join(RAW, 'orto10')) else None

    def photo_stats(x, z, hd, Lc):
        """10 cm ortho (2020) over a car footprint: share of foliage-green pixels, luminance std (texture)."""
        if _OTc is None:
            return 0.0, 40.0
        c, s = math.cos(hd), math.sin(hd)
        a, b = np.meshgrid(np.linspace(-Lc / 2 + 0.2, Lc / 2 - 0.2, 16), np.linspace(-0.75, 0.75, 8))
        X = (x + c * a - s * b).ravel(); Z = (z + s * a + c * b).ravel()
        px = []
        for X_, Z_ in zip(X, Z):
            i, j = int(math.floor(X_ / 100)), int(math.floor(Z_ / 100))
            t = _OTc.get(i, j)
            if t is not None:
                px.append(t[min(999, int((Z_ - j * 100) / 0.1)), min(999, int((X_ - i * 100) / 0.1))])
        if not px:
            return 0.0, 40.0
        px = np.array(px, np.float32)
        return float(((px[:, 1] > px[:, 0] + 8) & (px[:, 1] > px[:, 2] + 5)).mean()), float(px.mean(1).std())
    # --- "battery rows" of the photo that are a parallel row merged with a tree crown or its shadow. The ortho
    # splits a 3.6-5.6 m wide vehicle blob into cars across it at a 2.5 m pitch (marks.tile_cars); in Gavà's
    # tree-lined streets that blob is mostly the parked cars plus the crown beside them. A row whose cars would not
    # leave a 3 m lane, or whose footprint lies under 2022 crowns, is rebuilt as parallel cars (one per 5 m) on the
    # long edge of the blob the LiDAR sees clear of crowns; the rest of the photo's cars are then filtered below.
    oi = [k for k, v in enumerate(vlist) if v[5] == 1]
    gpar = {k: k for k in oi}
    def gfind(k):
        while gpar[k] != k:
            gpar[k] = gpar[gpar[k]]; k = gpar[k]
        return k
    if oi:
        okd_ = _KD2(np.array([vlist[k][:2] for k in oi]))
        for a_, b_ in okd_.query_pairs(3.0):
            A, B = vlist[oi[a_]], vlist[oi[b_]]
            if abs(A[2] - B[2]) < 0.01 and abs(A[3] - B[3]) < 0.01:
                dx, dz = B[0] - A[0], B[1] - A[1]
                if 2.0 < abs(-dx * math.sin(A[2]) + dz * math.cos(A[2])) < 3.0 and abs(dx * math.cos(A[2]) + dz * math.sin(A[2])) < 0.3:
                    gpar[gfind(oi[a_])] = gfind(oi[b_])
    groups = collections.defaultdict(list)
    for k in oi:
        groups[gfind(k)].append(k)
    rstat, gone, added = collections.Counter(), set(), []
    for mem in groups.values():
        if len(mem) < 2:
            continue
        P_ = np.array([vlist[k][:2] for k in mem]); a0 = vlist[mem[0]][2]; L0 = vlist[mem[0]][3]
        cx_, cz_ = P_.mean(0)
        rx, rz = -math.sin(a0), math.cos(a0)                     # along the row
        sv = (P_[:, 0] - cx_) * rx + (P_[:, 1] - cz_) * rz
        crown = float(np.mean([(nd_under(vlist[k][0], vlist[k][1], a0, L0) > 3.0).mean() for k in mem]))
        kx, kz, ux, uz, tx, tz, lat = curb_at(cx_, cz_)
        if crown < 0.3 and across(kx, kz, ux, uz) - (L0 + 0.2) >= 3.0:
            rstat['battery row kept'] += 1; continue
        gone.update(mem)
        s0, s1 = float(sv.min()) - 1.25, float(sv.max()) + 1.25
        n_ = max(1, int(round((s1 - s0) / 5.0)))
        cols = [vlist[k][6] for k in mem if not (((vlist[k][6] >> 8) & 255) > ((vlist[k][6] >> 16) & 255) + 6)]
        made = 0
        # the cars lie along one long edge of the blob, in a parking lane (within 2.6 m of a curb): the edge where
        # the photo shows the texture of car bodies (glass, tyres, glints: luminance std 30+) rather than foliage or
        # the flat shade of a crown over asphalt (crowns may overhang parked cars, so the 2022 crown does not decide)
        ar = math.atan2(rz, rx)
        best = None
        for sg in (1.0, -1.0):
            off = sg * max(0.0, (L0 - 0.3) / 2 - 0.95)               # 0.95 m inside the blob's long edge
            ex, ez = cx_ + math.cos(a0) * off, cz_ + math.sin(a0) * off
            spots = [(ex + rx * (s0 + (q + 0.5) * (s1 - s0) / n_), ez + rz * (s0 + (q + 0.5) * (s1 - s0) / n_)) for q in range(n_)]
            lat_s = curb_at(ex, ez)[6]
            st_ = [photo_stats(x_, z_, ar, 4.2) for x_, z_ in spots]
            gf = float(np.mean([q[0] for q in st_])); tx_ = float(np.mean([q[1] for q in st_]))
            if -0.5 < lat_s < 2.6 and gf < 0.35 and tx_ >= 30 and (best is None or tx_ > best[0]):
                best = (tx_, spots)
        for spots in ([best[1]] if best else []):
            for q, (x_, z_) in enumerate(spots):
                added.append((x_, z_, ar, float(rng.uniform(3.9, 4.6)), 1.7 if rng.random() < 0.22 else 1.45, 1, int(cols[q % len(cols)]) if cols else 0))
                made += 1
        rstat['merged row rebuilt as parallel' if made else 'merged row: crowns on both edges, dropped'] += 1
    vlist = [v for k, v in enumerate(vlist) if k not in gone] + added
    log('photo battery rows', dict(rstat), 'cars from rebuilt rows', len(added))
    # --- detections the 2022 LiDAR contradicts. The 2020 ortho reads tree crowns, clipped hedges and their shadows
    # beside a row of parked cars as more cars (often as a "battery row" 4-5 m deep). Where a crown covers the
    # footprint in 2022 no car could show on the photo either (the "car" is the crown); tall mixed returns
    # (std > 1.4 m) are a tree or a hedge, never a car body; and no Gavà car is foliage green.
    vstat, vkeep = collections.Counter(), []
    for v in vlist:
        if v[5] == 1:
            nd = nd_under(v[0], v[1], v[2], v[3])
            r_, g_, b_ = (int(v[6]) >> 16) & 255, (int(v[6]) >> 8) & 255, int(v[6]) & 255
            # under a 2022 crown the LiDAR only sees leaves (high, mixed returns). A light or vivid car body lying in
            # the parking lane along the curb is a car seen through the edge of the crown (Gavà's plane-tree streets);
            # anything else there is the crown, its shadow or a hedge
            kx_, kz_, ux_, uz_, tx_, tz_, lat_ = curb_at(v[0], v[1])
            lane_ = 0.2 < lat_ < 2.6 and abs(wrap(v[2] - math.atan2(tz_, tx_))) < math.radians(20) and \
                ((r_ + g_ + b_) / 3 >= 150 or max(r_, g_, b_) - min(r_, g_, b_) >= 60)     # white / silver, or a strong paint colour
            why_ = 'foliage green' if g_ > r_ + 6 and g_ > b_ + 2 else None if lane_ else \
                'under a crown in 2022' if (nd > 3.0).mean() > 0.4 else 'tree / hedge returns' if float(np.std(nd)) > 1.4 else None
            if why_:
                vstat[why_] += 1; dropped.append((v[0], v[1], v[2], v[3], why_)); continue
        vkeep.append(v)
    log('ortho detections dropped', dict(vstat), 'kept', len(vkeep), 'of', len(vlist))
    vlist = vkeep

    # --- waste containers (2022 LiDAR rows with a flat 1.4-2.0 m top). In Gavà they stand in the parking lane
    # against the curb, long side along it, the user's side (pedal, lid) towards the pavement and the plain back
    # to the traffic (Street View 2022-26). A "row" in a traffic lane, on a motorway or crosswise to the curb is a
    # vehicle the flat-top test took for bins.
    with open(os.path.join(CACHE, 'containers.pkl'), 'rb') as fh:
        cont = pickle.load(fh)
    cstat, CU = collections.Counter(), []
    for row, (x, z, ang, units) in enumerate(cont):
        units = int(min(units, 7)); p = Point(x, z)
        j = rtree.nearest(p); ln, cls, w, fl = roads[j]
        if cls in (1, 2) and ln.distance(p) < w / 2 + 4.0:
            cstat['row on a motorway (vehicle)'] += 1; continue
        in_lot = ptree is not None and any(park_polys[q].contains(p) for q in ptree.query(p))
        kx, kz, ux, uz, tx, tz, lat = curb_at(x, z)
        if not in_lot and lat > 2.6:
            cstat['row in a lane (vehicle)'] += 1; continue
        if units >= 2 and not in_lot and abs(wrap(ang - math.atan2(tz, tx))) > math.radians(30):
            cstat['row across the curb (vehicle)'] += 1; continue
        # the whole row shares the curb line at its centre (a unit reaching past a corner would turn with it)
        road_side = not in_lot and lat > -0.4
        if in_lot:
            ax_, az_, bx_, bz_, hd_ = math.cos(ang), math.sin(ang), x, z, ang - math.pi / 2
        else:
            ax_, az_, hd_ = tx, tz, math.atan2(-uz, -ux)
            bx_, bz_ = (kx + ux * 0.88, kz + uz * 0.88) if road_side else (x, z)     # 0.2 m off the curb
        for k in range(units):
            off = (k + 0.5) * 1.95 - units * 1.95 / 2
            px, pz = bx_ + ax_ * off, bz_ + az_ * off
            if road_side:
                lat2 = curb_at(px, pz)[6]
                if not (0.62 < lat2 < 1.6):                      # its body (1.32 m deep) clear of the curb
                    cstat['unit past the end of the curb'] += 1; continue
                ln2, cls2, w2, fl2 = roads[rtree.nearest(Point(px, pz))]
                if len(jn) and jtree.query_ball_point((px, pz), w2 / 2 + 1.0):
                    cstat['unit in a junction'] += 1; continue
            f = obox(px, pz, hd_, 1.32, 1.80)
            if hits(f, crp, crtree, 0.1):
                cstat['unit on a crossing'] += 1; continue
            if hits(f, bpolys, btree, 0.2):
                cstat['unit in a building'] += 1; continue
            CU.append([px, pz, hd_, row, k, units])
    if CU:
        ck = np.ones(len(CU), bool)
        for a_, b_ in sorted(_KD2(np.array([c[:2] for c in CU])).query_pairs(1.6)):
            if ck[a_] and ck[b_]:
                ck[b_] = False
        cstat['unit doubled'] += int((~ck).sum())
        CU = [c for c, k_ in zip(CU, ck) if k_]
    log('containers placed', len(CU), 'of', int(sum(min(int(u), 7) for u in cont[:, 3])) if len(cont) else 0, dict(cstat))
    with open(os.path.join(CACHE, 'containers_placed.pkl'), 'wb') as fh:
        pickle.dump(CU, fh)
    cfeet = [obox(c[0], c[1], c[2], 1.32, 1.80) for c in CU]
    cftree = STRtree(cfeet) if cfeet else None

    D = []
    for x, z, ang, Lc, h, src, rgb in vlist:
        p = Point(x, z)
        d = dict(x=x, z=z, ang=ang, L=Lc, h=h, src=src, rgb=rgb)
        D.append(d)
        if ptree is not None and any(park_polys[j].contains(p) for j in ptree.query(p)):
            d['kind'] = 'lot'; continue
        kx, kz, ux, uz, tx, tz, lat = curb_at(x, z)
        rel = wrap(ang - math.atan2(tz, tx))
        d.update(kx=kx, kz=kz, ux=ux, uz=uz, tx=tx, tz=tz, lat=lat, rel=rel)
        if lat < -1.4:
            d['kind'] = 'sidewalk' if sw_p.contains(p) else 'free'
        else:
            d['kind'] = 'parallel' if abs(rel) < math.radians(30) else 'angled'
            d['W'] = across(kx, kz, ux, uz)
    # every vehicle the 2020 ortho saw (before any filter): how each curb was parked, for lone angled detections
    ofile_ = os.path.join(CACHE, 'ortho_cars.npy')
    OCa = np.load(ofile_).astype(np.float64) if os.path.exists(ofile_) else np.zeros((0, 8))
    okd = _KD2(OCa[:, :2]) if len(OCa) else None
    # rows of angled cars: neighbours within 4 m on the same curb share one angle
    idx = [i for i, d in enumerate(D) if d['kind'] == 'angled']
    par = list(range(len(D)))
    def find(i):
        while par[i] != i:
            par[i] = par[par[i]]; i = par[i]
        return i
    if idx:
        kd = _KD2(np.array([(D[i]['x'], D[i]['z']) for i in idx]))
        for a_, b_ in kd.query_pairs(4.0):
            A, B = D[idx[a_]], D[idx[b_]]
            if A['ux'] * B['ux'] + A['uz'] * B['uz'] > 0.8:
                par[find(idx[a_])] = find(idx[b_])
    rows = collections.defaultdict(list)
    for i in idx:
        rows[find(i)].append(i)
    for mem in rows.values():
        if len(mem) >= 2:
            sg = 1.0 if sum(1 if D[i]['rel'] > 0 else -1 for i in mem) >= 0 else -1.0
            med = math.degrees(float(np.median([abs(D[i]['rel']) for i in mem])))
            # painted bays run at 45, 60 or 90°; a row reading under 40° is a parallel row seen askew
            if med < 40:
                for i in mem:
                    D[i]['kind'] = 'parallel'
                stats['row at <40° made parallel'] += 1
                continue
            med = 90.0 if med >= 70 else 60.0 if med >= 52 else 45.0
            stats['angled rows'] += 1
        else:
            r_ = math.degrees(abs(D[mem[0]]['rel']))
            if r_ < 40:
                D[mem[0]]['kind'] = 'parallel'; stats['single at <40° made parallel'] += 1; continue
            # bays come in rows. A lone angled detection (no angled car 4-8 m along the same curb) is checked against
            # how the 2020 photo saw that curb within 12 m: any car there at 40° or more → bays, it keeps its angle;
            # only parallel ones (2+) → a parallel car whose blob ran into a bin, a bush or the next car. With no
            # evidence, near-perpendicular (55°+) reads as a battery bay and the rest as parallel.
            A = D[mem[0]]
            if not any(D[idx[q]]['ux'] * A['ux'] + D[idx[q]]['uz'] * A['uz'] > 0.8 and idx[q] != mem[0]
                       for q in kd.query_ball_point((A['x'], A['z']), 8.0)):
                th_ = math.atan2(A['tz'], A['tx']); n_ang = n_par = 0
                for q in (okd.query_ball_point((A['x'], A['z']), 12.0) if okd is not None else ()):
                    lat_o = (OCa[q, 0] - A['kx']) * A['ux'] + (OCa[q, 1] - A['kz']) * A['uz']
                    if lat_o < -1.0 or lat_o > 6.0 or math.hypot(OCa[q, 0] - A['x'], OCa[q, 1] - A['z']) < 2.0:
                        continue
                    r_o = abs(wrap(float(OCa[q, 2]) - th_))
                    n_ang += r_o >= math.radians(40); n_par += r_o < math.radians(25)
                if n_ang == 0 and (n_par >= 2 or r_ < 55):
                    A['kind'] = 'parallel'; stats['lone angled car made parallel'] += 1
                    dropped.append((A['x'], A['z'], A['ang'], A['L'], 'kept: lone angled made parallel')); continue
                stats['lone angled car kept (bays on the photo)' if n_ang else 'lone angled car kept (55°+)'] += 1
            sg = math.copysign(1.0, D[mem[0]]['rel'])
            med = 90 if r_ >= 70 else 60 if r_ >= 52 else 45
        ra = math.radians(sg * med)
        # battery / angled bays need their depth plus a 3 m lane: a "row" that would fill the street is a parallel
        # row merged with a crown or a hedge on the photo, or the cars on both curbs of a narrow street
        Lm = float(np.median([D[i]['L'] for i in mem]))
        reach = Lm * abs(math.sin(ra)) + 1.85 * abs(math.cos(ra)) + 0.2
        if float(np.median([D[i]['W'] for i in mem])) - reach < 3.0:
            for i in mem:
                D[i]['kind'] = 'parallel'; D[i]['conv'] = True
            stats['angled rows too deep for the street, made parallel'] += 1
            continue
        for i in mem:
            D[i]['ra'] = ra
    # cars standing side by side with two others (rows in a paved, untagged lot) keep their pose, unless they stand in
    # a mapped carriageway (a queue at the lights)
    allp = _KD2(np.array([(d['x'], d['z']) for d in D])) if D else None
    def lotlike(i):
        d = D[i]; ca, sa = math.cos(d['ang']), math.sin(d['ang']); n = 0
        p = Point(d['x'], d['z']); ln, cls, w, fl = roads[rtree.nearest(p)]
        if ln.distance(p) < w / 2 + 0.5:
            return False
        for k in allp.query_ball_point((d['x'], d['z']), 2.9):
            e = D[k]
            if k != i and abs((e['x'] - d['x']) * ca + (e['z'] - d['z']) * sa) < 1.2 and abs(wrap(e['ang'] - d['ang'])) < 0.35:
                n += 1
        return n >= 2
    for i, d in enumerate(D):
        x, z, ang, Lc, h, src, rgb = d['x'], d['z'], d['ang'], d['L'], d['h'], d['src'], d['rgb']
        heading = ang if rng.random() < 0.5 else ang + math.pi
        kind = d['kind']
        reach = None
        if kind == 'sidewalk':
            stats['on the sidewalk'] += 1; continue
        if kind in ('parallel', 'angled'):
            ux, uz, tx, tz, lat = d['ux'], d['uz'], d['tx'], d['tz'], d['lat']
            th = math.atan2(tz, tx)
            if kind == 'parallel':
                off, maxlat = 1.05, 2.9
                if d.get('conv'):
                    Lc = float(rng.uniform(3.9, 4.6)); maxlat = 99.0     # its photo blob ran into the crown
            else:
                ra = d['ra']
                off = Lc / 2 * abs(math.sin(ra)) + 0.92 * abs(math.cos(ra)) + 0.2
                maxlat = off + 1.6
            if lat > maxlat:
                if lotlike(i):
                    stats['side by side (paved lot)'] += 1; kind = 'free'
                else:
                    stats['traffic (in a lane)' if kind == 'parallel' else 'traffic (across the lanes)'] += 1; continue
            else:
                x, z = d['kx'] + ux * off, d['kz'] + uz * off
                p = Point(x, z)
                j = rtree.nearest(p)
                ln, cls, w, fl = roads[j]
                if kind == 'parallel':
                    reach = off + 0.92
                    heading = th if math.cos(ang - th) > 0 else th + math.pi
                    if ln.distance(p) < w / 2 + 6.0:
                        s_ = ln.project(p)
                        a_ = ln.interpolate(max(0, s_ - 1.5)); b_ = ln.interpolate(min(ln.length, s_ + 1.5))
                        dx, dz = b_.x - a_.x, b_.y - a_.y
                        c = ln.interpolate(s_)
                        side = 1.0 if dx * (z - c.y) - dz * (x - c.x) > 0 else -1.0
                        fwd = 1.0 if (fl & 8) or side > 0 else -1.0                 # park in the direction of the traffic
                        heading = th if (tx * dx + tz * dz) * fwd > 0 else th + math.pi
                        par_runs[(j, side)].append(s_)
                else:
                    reach = off + Lc / 2 * abs(math.sin(ra)) + 0.92 * abs(math.cos(ra))
                    ax, az = math.cos(th + ra), math.sin(th + ra)
                    if ax * ux + az * uz > 0:                                         # nose towards the curb
                        ax, az = -ax, -az
                    heading = math.atan2(az, ax) + (0.0 if rng.random() < (0.75 if abs(ra) > 1.3 else 0.9) else math.pi)
                # no parking in a junction or within 5 m of it
                if len(jn) and jtree.query_ball_point((x, z), w / 2 + 4.5):
                    stats['at a junction'] += 1; continue
                stats['parallel (from a too-deep row)' if d.get('conv') else 'parallel' if kind == 'parallel' else 'battery' if abs(ra) > 1.3 else 'angled'] += 1
        elif kind == 'lot':
            stats['lot'] += 1
        else:
            stats['free (yards, drives)'] += 1
        # body type from measured height and length
        if h > 2.05:
            ty = 4                                  # van
        elif h > 1.62:
            ty = 3                                  # suv / crossover
        elif Lc < 3.45:
            ty = 0                                  # city car (LiDAR blobs read ~0.3 m short)
        elif Lc < 4.25:
            ty = 1                                  # hatchback
        else:
            ty = 2                                  # sedan / estate
        out.append((x, z, heading, ty, rng.random(), Lc, h, rgb, src))
        meta.append((d.get('ux', 0.0), d.get('uz', 0.0), d.get('W', 0.0), reach if reach is not None else -1.0, d.get('kx', 0.0), d.get('kz', 0.0)))
    log('placement', dict(stats))
    # painted lines: parking-lane line along runs of parallel-parked cars on streets wide enough for a lane
    # plus parking, and edge lines along planted medians (continuous, 0.45 m off the median curb)
    from shapely.ops import substring
    mk_lines = []
    for (j, side), ss in par_runs.items():
        ln, cls, w, fl = roads[j]
        if w < 6.8 or cls > 6:
            continue
        ss = sorted(ss)
        run = [ss[0]]
        for v in ss[1:] + [None]:
            if v is not None and v - run[-1] < 10.0:
                run.append(v); continue
            if len(run) >= 3:
                a_, b_ = max(0.0, run[0] - 3.0), min(ln.length, run[-1] + 3.0)
                part = substring(ln, a_, b_)
                if part.geom_type == 'LineString' and part.length > 8:
                    off = part.offset_curve(-side * (w / 2 - 2.2))
                    if not off.is_empty and off.geom_type == 'LineString':
                        mk_lines.append((np.asarray(off.coords, np.float32), 1))
            run = [v] if v is not None else []
    n_park = len(mk_lines)
    asph = G['asphalt']
    for cl, w in G.get('medians', []):
        for sgn in (1, -1):
            e = cl.offset_curve(sgn * (w / 2 + 0.45))
            if e.is_empty:
                continue
            for part in osmmod.lines_of(e.intersection(asph)):
                if part.length > 3:
                    mk_lines.append((np.asarray(part.coords, np.float32), 0))
    MP, ML = [], []
    for c_, t_ in mk_lines:
        ML.append((sum(len(q) for q in MP), len(c_), t_)); MP.append(c_)
    pack.write(os.path.join(OUT, 'marks.bin.gz'), {'pts': (np.concatenate(MP) if MP else np.zeros((0, 2), np.float32)).ravel(), 'lines': np.array(ML, np.int32).ravel()},
               {'strides': {'pts': 2, 'lines': 3}, 'types': ['edge', 'parking'], 'source': 'derived from LiDAR parked cars and AMB planted medians'})
    log('painted lines: parking', n_park, 'median edges', len(mk_lines) - n_park)
    out = np.array(out, np.float64).reshape(-1, 9)
    meta = np.array(meta, np.float64).reshape(-1, 6)          # curb normal x, z, carriageway width there, reach into it, curb point x, z
    # snapping can stack two detections of the same car: keep one per 2.4 m; a car whose body overlaps another
    # once both are placed goes too (an ortho one before a LiDAR one)
    from scipy.spatial import cKDTree
    keep = np.ones(len(out), bool)
    for a_, b_ in sorted(cKDTree(out[:, :2]).query_pairs(2.4)):
        if keep[a_] and keep[b_]:
            keep[b_] = False
    nov = 0
    for a_, b_ in sorted(cKDTree(out[:, :2]).query_pairs(6.0)):
        if not (keep[a_] and keep[b_]):
            continue
        dx, dz = out[b_, 0] - out[a_, 0], out[b_, 1] - out[a_, 1]
        ca, sa = math.cos(out[a_, 2]), math.sin(out[a_, 2])
        along, across_ = abs(dx * ca + dz * sa), abs(-dx * sa + dz * ca)
        rel = abs(((out[b_, 2] - out[a_, 2] + math.pi / 2) % math.pi) - math.pi / 2)
        lb = out[b_, 5] if rel < 0.6 else 1.85            # b's extent along a's axis
        wb = 1.85 if rel < 0.6 else out[b_, 5]
        if along < (out[a_, 5] + lb) / 2 - 0.1 and across_ < (1.85 + wb) / 2 - 0.1:
            drop = b_ if out[b_, 8] == 1 else a_
            keep[drop] = False; nov += 1
    log('dedup removed', int((~keep).sum()), 'of which overlapping ortho cars', nov)
    # --- obstacles and lanes, on the final positions: no car stands on a bin, a zebra crossing or in a building, and
    # the cars of a street leave a lane (2.6 m) between them and the far curb, or the cars and bins across it
    ostat = collections.Counter()
    feet = [obox(r[0], r[1], r[2], r[5], 1.85) for r in out]
    pre, why = keep.copy(), {}

    def drop_(k, r):
        keep[k] = False; ostat[r] += 1; why[k] = r
    # street furniture standing at the curb (lamps, signals, signs, bus stops, bollards, benches) from the props pack
    # of the previous build: none of it depends on the cars (the bins come from CU above)
    sfeet = []
    ppath = os.path.join(OUT, 'props.bin.gz')
    if os.path.exists(ppath):
        PRk = pack.load(ppath)
        PTk = PRk['meta']['types']
        rad = {'lamp_pole': 0.15, 'lamp_rambla': 0.15, 'tl_veh': 0.12, 'tl_arm': 0.15, 'tl_ped': 0.1, 'sign': 0.06,
               'bus_pole': 0.06, 'bus_totem': 0.25, 'name_post': 0.06, 'bollard': 0.1, 'bin': 0.25}
        box_ = {'bench': (0.6, 1.8), 'bus_shelter': (1.5, 3.6), 'bus_shelter_ad': (1.5, 3.6), 'bus_shelter_grey': (1.5, 3.6),
                'bus_shelter_grey_ad': (1.5, 3.6), 'tl_box': (0.4, 0.6)}
        for x, z, hd, ty, prm, dy in PRk['arrays']['props'].reshape(-1, 6):
            t = PTk[int(ty)]
            if t in rad:
                sfeet.append(Point(float(x), float(z)).buffer(rad[t], 6))
            elif t in box_:
                sfeet.append(obox(float(x), float(z), float(hd), *box_[t]))
    sftree = STRtree(sfeet) if sfeet else None
    # raised sidewalk, planters, tree pits and curb build-outs (drawn 14 cm high): cut in 48 m tiles for area tests
    swt = []
    for poly in osmmod.polys_of(G['sidewalk']):
        x0_, z0_, x1_, z1_ = poly.bounds
        for i_ in range(int(x0_ // 48), int(x1_ // 48) + 1):
            for j_ in range(int(z0_ // 48), int(z1_ // 48) + 1):
                swt.extend(q for q in osmmod.polys_of(poly.intersection(shapely.box(i_ * 48, j_ * 48, i_ * 48 + 48, j_ * 48 + 48))) if q.area > 0.01)
    swtree = STRtree(swt)
    for k in np.nonzero(keep)[0]:
        f = feet[k]
        if cftree is not None and hits(f, cfeet, cftree, 0.05):
            drop_(k, 'on a container')
        elif sftree is not None and hits(f, sfeet, sftree, 0.0):
            drop_(k, 'against a lamp, signal or stop')
        elif hits(f, crp, crtree, 0.2):
            drop_(k, 'on a zebra crossing')
        elif sum(swt[q].intersection(f).area for q in swtree.query(f)) > 0.8:
            drop_(k, 'over a raised sidewalk or planter')
        elif hits(f, bpolys, btree, 0.3):
            drop_(k, 'in a building')
    road_k = [k for k in np.nonzero(keep)[0] if meta[k, 3] > 0]
    for k in road_k:
        if meta[k, 2] - meta[k, 3] < 2.6:
            drop_(k, 'street too narrow to park')
    road_k = [k for k in road_k if keep[k]]
    CUa = np.array([c[:3] for c in CU], np.float64).reshape(-1, 3)
    ctr = cKDTree(CUa[:, :2]) if len(CUa) else None
    if road_k:
        P_ = out[road_k, :2]
        kd = cKDTree(P_)
        for a_i, a in enumerate(road_k):
            if not keep[a]:
                continue
            ux, uz, W, ra_, kxa, kza = meta[a]
            # bins across the street (their front faces the pavement: -normal)
            if ctr is not None:
                for q in ctr.query_ball_point(P_[a_i], W + 1.0):
                    cux, cuz = -math.cos(CUa[q, 2]), -math.sin(CUa[q, 2])
                    dx, dz = CUa[q, 0] - out[a, 0], CUa[q, 1] - out[a, 1]
                    if ux * cux + uz * cuz < -0.7 and abs(dx * uz - dz * ux) < 3.0 and W - ra_ - 1.54 < 2.6:
                        drop_(a, 'no lane left by the bins across'); break
                if not keep[a]:
                    continue
            for b_i in kd.query_ball_point(P_[a_i], W + 1.0):
                b = road_k[b_i]
                if b == a or not keep[b] or ux * meta[b, 0] + uz * meta[b, 1] > -0.7:
                    continue
                dx, dz = out[b, 0] - out[a, 0], out[b, 1] - out[a, 1]
                if abs(dx * uz - dz * ux) > 4.0 or W - ra_ - meta[b, 3] >= 2.6:
                    continue
                # b must stand on the far curb of the same carriageway (not across an aisle of a paved lot)
                if abs((meta[b, 4] - kxa) * ux + (meta[b, 5] - kza) * uz - W) > 1.0:
                    continue
                # the photo (2020) one goes first, then the deeper one (battery before parallel)
                drop = b if (out[b, 8], meta[b, 3]) >= (out[a, 8], ra_) else a
                drop_(drop, 'no lane left between both curbs')
                if drop == a:
                    break
    log('obstacles and lanes', dict(ostat))
    for k in np.nonzero(pre & ~keep)[0]:
        dropped.append((out[k, 0], out[k, 1], out[k, 2], out[k, 5], why.get(k, '?')))
    with open(os.path.join(CACHE, 'cars_dropped.pkl'), 'wb') as fh:
        pickle.dump(dropped, fh)
    log('sources lidar / ortho', int((out[keep, 8] == 0).sum()), int((out[keep, 8] == 1).sum()))
    out = out[keep][:, :8].astype(np.float32)
    log('types', np.bincount(out[:, 3].astype(int), minlength=5).tolist())
    CH = 256.0
    ncx = int((geo.DET_X1 - geo.DET_X0) / CH); ncz = int((geo.DET_Z1 - geo.DET_Z0) / CH)
    ch = (np.clip(((out[:, 1] - geo.DET_Z0) // CH).astype(int), 0, ncz - 1) * ncx + np.clip(((out[:, 0] - geo.DET_X0) // CH).astype(int), 0, ncx - 1))
    order = np.argsort(ch, kind='stable'); out = out[order]; ch = ch[order]
    first = np.searchsorted(ch, np.arange(ncx * ncz)).astype(np.uint32)
    count = np.bincount(ch, minlength=ncx * ncz).astype(np.uint32)
    pack.write(os.path.join(OUT, 'cars.bin.gz'), {'cars': out.ravel(), 'chunkFirst': first, 'chunkCount': count},
               {'stride': 8, 'fields': ['x', 'z', 'heading', 'type', 'rand', 'length', 'height', 'rgb (0xRRGGBB seen on the ortho, 0 = none)'],
                'types': ['city', 'hatch', 'sedan', 'suv', 'van'],
                'chunk': {'size': CH, 'x0': geo.DET_X0, 'z0': geo.DET_Z0, 'nx': ncx, 'nz': ncz},
                'source': 'positions from ICGC LiDAR AMB 2022 and the ICGC 10 cm orthophoto 2020 (CC BY 4.0); generic models'})
    log('cars written', len(out), os.path.getsize(os.path.join(OUT, 'cars.bin.gz')))


WALL_TYPES = ['wall', 'tapia', 'retaining', 'fence', 'railing', 'guardrail', 'hedge', 'jersey']


def step_walls():
    """Walls, fences, railings and guard rails. Inside the AMB 1:1000 map: its surveyed lines (CON_15 mur,
    CON_16 tàpia, CON_14 mur de contenció, CON_17 tanca, CON_20 barana, COM_16 tanca de protecció vial) whose 3D
    vertices sit on the top of the element; heights against the LiDAR ground on both sides. Outside: OSM barriers."""
    import ct1m as ct1m_mod, vectors as V, pack
    from shapely.geometry import Point, LineString
    from shapely.strtree import STRtree
    from shapely.prepared import prep
    from scipy.ndimage import median_filter
    LID = load_lidar()
    CT = get_ct1m()
    with open(os.path.join(CACHE, 'buildings_recs.pkl'), 'rb') as fh:
        recs = pickle.load(fh)
    inner = [r[0].buffer(-0.4) for r in recs]
    inner = [g for g in inner if not g.is_empty]
    btree = STRtree(inner)
    KIND = (('CON_15', 0), ('CON_16', 1), ('CON_14', 2), ('CON_17', 3), ('CON_20', 4), ('COM_16', 5))
    DEF_H = {0: 1.6, 1: 1.8, 2: 1.5, 3: 1.8, 4: 1.05, 5: 0.75}
    stat = collections.Counter()
    out = []                                  # (kind, flags, [(x, z, h, aux)])

    def dtm(x, z):
        return LID.terrain(x, z)

    def dsm_max(x, z):
        j, i = LID.ij(x, z)
        ok = (j >= 0) & (j < LID.H) & (i >= 0) & (i < LID.W)
        o = np.full(np.shape(x), np.nan, np.float32)
        o[ok] = LID.dsm[j[ok], i[ok]]
        return o

    def emit(kind, flags, P):
        # split where vertices were rejected (NaN h); drop runs shorter than 0.8 m
        run = []
        for v in P + [None]:
            if v is not None and np.isfinite(v[2]):
                run.append(v); continue
            if len(run) >= 2 and sum(math.hypot(run[k + 1][0] - run[k][0], run[k + 1][1] - run[k][1]) for k in range(len(run) - 1)) >= 0.8:
                out.append((kind, flags, run)); stat[WALL_TYPES[kind]] += 1
            run = []

    if CT and LID is not None:
        for cas, items in CT.items():
            kind0 = next((k for pre, k in KIND if cas.startswith(pre)), None)
            if kind0 is None:
                continue
            field = cas.endswith('_C')
            for it in items:
                if it[0] == 'pt' or len(it[1]) < 2:
                    continue
                kind = kind0
                W = np.asarray(it[1], np.float64)
                # subdivide to <= 3 m so heights can follow the ground
                pts = [W[0]]
                for a, b in zip(W[:-1], W[1:]):
                    L = math.hypot(b[0] - a[0], b[2] - a[2])
                    n = max(1, int(math.ceil(L / 3.0)))
                    for q in range(1, n + 1):
                        pts.append(a + (b - a) * q / n)
                Q = np.array(pts)
                Q = Q[np.r_[True, np.hypot(np.diff(Q[:, 0]), np.diff(Q[:, 2])) > 0.05]]
                if len(Q) < 2:
                    continue
                x, y, z = Q[:, 0], Q[:, 1], Q[:, 2]
                t = np.zeros((len(Q), 2))
                d = np.diff(Q[:, [0, 2]], axis=0); d /= np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-6)[:, None]
                t[:-1] += d; t[1:] += d
                t /= np.maximum(np.hypot(t[:, 0], t[:, 1]), 1e-6)[:, None]
                nx, nz = -t[:, 1], t[:, 0]
                off = 1.2 if kind == 2 else 0.7
                dl = dtm(x + nx * off, z + nz * off); dr = dtm(x - nx * off, z - nz * off)
                low = np.fmin(dl, dr); high = np.fmax(dl, dr)
                if not np.isfinite(low).any():
                    stat['no lidar'] += 1
                    emit(0 if kind == 2 else kind, 0, [(float(a), float(c), DEF_H[kind], 0.0) for a, c in zip(x, z)])
                    continue
                low = np.where(np.isfinite(low), low, np.nanmedian(low)); high = np.where(np.isfinite(high), high, np.nanmedian(high))
                ds = np.fmax(np.fmax(dsm_max(x, z), dsm_max(x + nx * 0.3, z + nz * 0.3)), dsm_max(x - nx * 0.3, z - nz * 0.3))
                h_ct = (y - low) if not field else np.full(len(Q), np.nan)
                h_ld = ds - low
                aux = np.zeros(len(Q))
                flags = 0
                def fill(meas, dflt):
                    # vertices without a measured height take it from their measured neighbours along the run (a lone
                    # default at the end of a measured 0.5 m wall drew a 1.6 m wedge); the default only when none is measured
                    ok = np.isfinite(meas)
                    if not ok.any():
                        return np.full(len(meas), dflt)
                    sd = np.r_[0.0, np.cumsum(np.hypot(np.diff(x), np.diff(z)))]
                    return np.interp(sd, sd[ok], meas[ok])
                if kind in (0, 1):
                    h = fill(np.where((h_ct > 0.25) & (h_ct < 5.0), h_ct, np.where((h_ld > 0.3) & (h_ld < 4.0), h_ld, np.nan)), DEF_H[kind])
                    roof = (h_ct > 6.0) if not field else np.zeros(len(Q), bool)
                    h = np.where(roof, np.nan, h)
                elif kind == 2:
                    # the LiDAR ground model is interpolated across a vertical face: 1.2 m behind a 5 m wall it still
                    # reads half way up (Carrer de l'Atom, C-32 embankment: 6.2 m vs 9.3 m). Upper ground = the highest
                    # ground within 4 m behind the wall, never above the surveyed top of the wall; street level = the
                    # lower of 1.2 m and 2 m in front
                    sg = np.where(dl >= dr, 1.0, -1.0)
                    far = np.fmax.reduce([dtm(x + sg * nx * o, z + sg * nz * o) for o in (1.2, 2.0, 3.0, 4.0)])
                    hi2 = np.fmax(high, np.where(np.isfinite(far), far, high))
                    if not field:
                        hi2 = np.where(np.isfinite(y) & (y > high), np.fmin(hi2, y), hi2)
                    lo2 = dtm(x - sg * nx * 2.0, z - sg * nz * 2.0)
                    low = np.fmin(low, np.where(np.isfinite(lo2), lo2, low))
                    high = hi2
                    step = high - low
                    h = np.clip(step, 0.4, 9.0)
                    aux = np.clip((y - high) if not field else 0.25, 0.0, 1.2)      # parapet over the upper ground
                    flags = 1 if np.nanmean(dl - dr) > 0 else 0                     # high side on the left
                    if np.nanmax(step) < 0.25 and not field:
                        h = np.clip(np.where(np.isfinite(h_ct), h_ct, 1.0), 0.4, 3.0)   # really a free-standing wall
                        kind, aux, flags = 0, np.zeros(len(Q)), 0
                        stat['flat retaining → wall'] += 1
                elif kind == 3:
                    h = fill(np.where((h_ct > 0.6) & (h_ct < 3.5), h_ct, np.nan), DEF_H[3])
                    h = np.where((h_ct > 6.0) if not field else False, np.nan, h)
                else:
                    h = np.full(len(Q), DEF_H[kind])
                    if kind == 4:
                        # railing on top of a wall or a stair: stand on the upper side
                        flags = 1 if np.nanmean(dl - dr) > 0 else 0
                        aux = np.clip(np.where(np.isfinite(h_ct), y - high, 1.0), 0.0, 2.0)
                hm = h.copy(); fin = np.isfinite(hm)
                if fin.sum() >= 3:
                    hm[fin] = median_filter(hm[fin], size=5, mode='nearest')
                # inside a building (roof terraces, interior walls drawn by the map): skip
                mids = [Point((x[k] + x[k + 1]) / 2, (z[k] + z[k + 1]) / 2) for k in range(len(Q) - 1)]
                seg_in = np.zeros(len(Q) - 1, bool)
                for k, mp in enumerate(mids):
                    seg_in[k] = any(inner[j].contains(mp) for j in btree.query(mp))
                # a vertex goes when every segment touching it is inside
                inb = np.r_[seg_in, True] & np.r_[True, seg_in]
                hm = np.where(inb, np.nan, hm)
                stat['inside buildings'] += int(inb.sum())
                emit(kind, flags, [(float(x[k]), float(z[k]), float(hm[k]), float(aux[k] if np.ndim(aux) else aux)) for k in range(len(Q))])
    # OSM outside the map coverage
    o = get_osm()
    cov = ct1m_mod.coverage(RAW) if CT else None
    covp = prep(cov) if cov is not None else None
    from shapely.geometry import box as _box
    det_box = _box(geo.DET_X0, geo.DET_Z0, geo.DET_X1, geo.DET_Z1)
    OK = {'wall': 0, 'city_wall': 0, 'retaining_wall': 2, 'fence': 3, 'hedge': 6, 'guard_rail': 5, 'jersey_barrier': 7}
    for wid, t, ls in o.lines(lambda t: t.get('barrier') in OK):
        kind = OK[t['barrier']]
        hgt = V._f(t.get('height')) or {0: 1.8, 2: 1.5, 3: 1.8, 5: 0.75, 6: 1.6, 7: 0.9}[kind]
        for ln in osmmod.lines_of(ls.intersection(det_box)):
            if ln.length < 1 or (covp is not None and covp.contains(ln.interpolate(0.5, normalized=True))):
                continue
            emit(kind, 0, [(float(a), float(b), float(hgt), 0.0) for a, b in ln.coords])
            stat['osm'] += 1
    # planted medians (vectors step): one continuous clipped hedge as wide as the planter less a soil margin
    # (aux = thickness), as tall as the LiDAR sees it on the centreline, 1.0 m where tree crowns hide it
    vg = os.path.join(CACHE, 'vectors_geo.pkl')
    if os.path.exists(vg):
        with open(vg, 'rb') as fh:
            meds = pickle.load(fh).get('medians', [])
        for cl, w in meds:
            if cl.length < 3:
                continue
            nq = max(2, int(math.ceil(cl.length / 2.0)) + 1)
            Q = np.array([cl.interpolate(f, normalized=True).coords[0] for f in np.linspace(0, 1, nq)])
            nd = dsm_max(Q[:, 0], Q[:, 1]) - dtm(Q[:, 0], Q[:, 1])
            ok_ = (nd > 0.45) & (nd < 2.2)
            hm = np.where(ok_, nd, np.nan)
            base = float(np.nanmedian(hm)) if ok_.mean() > 0.3 else 1.0
            # follow the measured height where it is reliable, smoothed; elsewhere the median's typical height
            hm = np.where(ok_, hm, base)
            hm = np.convolve(np.r_[hm[:1], hm, hm[-1:]], np.ones(3) / 3, 'valid')
            th_ = float(np.clip(w - 0.3, 0.6, 2.6))
            emit(6, 0, [(float(x), float(z), float(np.clip(h, 0.6, 1.8)), th_) for (x, z), h in zip(Q, hm)])
            stat['median hedges'] += 1
    # front-yard walls and fences described by the facade sheets (tools/mapbuild/FACADES.md): per vertex, the
    # material / colour / fence of the parcel whose boundary the wall follows (0 = no sheet: the renderer picks one)
    import facade_sheets as FS
    SHEETS = FS.load_sheets(RAW)
    YMAT = {'render': 1, 'stone': 2, 'brick': 3, 'block': 4, 'concrete': 5}
    YFEN = {'iron': 1, 'mesh': 2, 'panel': 3}
    yard = {}
    for ref, sh in SHEETS.items():
        if sh.get('ok') is False:
            continue
        m_, f_ = YMAT.get(sh.get('yard_wall'), 0), YFEN.get(sh.get('fence'), 0)
        if m_ or f_:
            col = FS.hexrgb(sh.get('yard_wall_col')) if sh.get('yard_wall_col') else None
            if col:
                yard[ref] = (col[0] | col[1] << 8 | col[2] << 16) | ((m_ | f_ << 3 | 64) << 24)
            else:
                yard[ref] = (m_ | f_ << 3) << 24
    PM = []
    if yard:
        parcels = [(r_, g_) for r_, g_ in cached('catastro_parcels', load_parcels) if r_ in yard]
        ytree = STRtree([g_ for _, g_ in parcels])
        for kind, flags, run in out:
            pm = [0] * len(run)
            if kind in (0, 1, 3):
                for k in range(len(run) - 1):
                    mp = Point((run[k][0] + run[k + 1][0]) / 2, (run[k][1] + run[k + 1][1]) / 2)
                    best, bd = None, 1.5
                    for j in ytree.query(mp.buffer(1.5)):
                        d_ = parcels[j][1].exterior.distance(mp) if parcels[j][1].geom_type == 'Polygon' else parcels[j][1].distance(mp)
                        if d_ < bd:
                            best, bd = j, d_
                    if best is not None:
                        pm[k] = yard[parcels[best][0]]
                        stat['yard wall segments'] += 1
                pm[-1] = pm[-2]
            PM.append(pm)
        log('yard sheets', len(yard), 'parcels found', len(parcels))
    # retaining walls holding up a motorway / expressway / numbered road / main railway (C-32, C-31, C-234, the R2):
    # precast
    # concrete panel walls in Street View, not village masonry (renderer yard material 6)
    if not PM:
        PM = [[0] * len(run) for _, _, run in out]
    def _big(t):
        hw = t.get('highway')
        if hw in ('motorway', 'motorway_link', 'trunk', 'trunk_link') or t.get('railway') == 'rail':
            return True
        # numbered regional roads (C-234 over Carrer de l'Àtom is 'secondary' in OSM but walled like the C-32)
        return hw in ('primary', 'primary_link', 'secondary', 'secondary_link') and str(t.get('ref', '')).split('-')[0] in ('C', 'B', 'BV', 'N', 'A', 'AP')
    big = [ls for _, t, ls in get_osm().lines(_big)]
    if big:
        btree = STRtree(big)
        for (kind, flags, run), pm in zip(out, PM):
            if kind != 2 or len(run) < 2:
                continue
            near = [big[j] for j in btree.query(LineString([(q[0], q[1]) for q in run]).buffer(16.0))]
            if not near:
                continue
            hit = 0
            for k in range(len(run)):
                pt = Point(run[k][0], run[k][1])
                if ((pm[k] >> 24) & 7) == 0 and min(g_.distance(pt) for g_ in near) < 16.0:
                    pm[k] |= 6 << 24; hit += 1
            stat['precast retaining walls (motorway / rail)'] += hit > 0
    log('walls', dict(stat))
    P, R = [], []
    for kind, flags, run in out:
        R.append((len(P), len(run), kind, flags | ((int(abs(run[0][0] * 73.13 + run[0][1] * 19.71) * 10) & 255) << 8)))
        P.extend(run)
    PMv = np.array([v for pm in PM for v in pm], np.uint32) if PM else np.zeros(len(P), np.uint32)
    P = np.array(P, np.float32).reshape(-1, 4); R = np.array(R, np.int32).reshape(-1, 4)
    assert len(PMv) == len(P)
    tot = sum(math.hypot(P[s + k + 1, 0] - P[s + k, 0], P[s + k + 1, 1] - P[s + k, 1]) for s, n, _, _ in R for k in range(n - 1))
    pack.write(os.path.join(OUT, 'walls.bin.gz'), {'pts': P.ravel(), 'walls': R.ravel(), 'pm': PMv},
               {'strides': {'pts': 4, 'walls': 4, 'pm': 1}, 'fields': {'pts': ['x', 'z', 'height', 'aux'], 'walls': ['start', 'count', 'kind', 'flags | variant << 8'],
                'pm': ['per point, for the segment starting there: rgb (bytes 0-2) | (yard material 1 render 2 stone 3 brick 4 block 5 concrete 6 precast panels | fence 1 iron 2 mesh 3 panel << 3 | 64 colour given) << 24']},
                'types': WALL_TYPES, 'flags': {'1': 'retaining/railing: high side on the left of travel'},
                'source': 'AMB Mapa topogràfic metropolità 1:1000 (CC BY 4.0) with ICGC LiDAR AMB 2022 heights; OpenStreetMap (ODbL) outside it'})
    log('walls written', len(R), 'records, %.1f km' % (tot / 1000), os.path.getsize(os.path.join(OUT, 'walls.bin.gz')))


if want('omarks') and not os.path.isdir(os.path.join(RAW, 'orto10')):
    log('omarks: no 10 cm ortho tiles (run tools/mapbuild/orto10.py first); the renderer keeps rule-based markings')
elif want('omarks'):
    # road markings measured on the ICGC 10 cm orthophoto (tools/mapbuild/orto10.py downloads the tiles)
    import marks as marks_mod, ct1m as ct1m_mod, pack
    with open(os.path.join(CACHE, 'vectors_geo.pkl'), 'rb') as fh:
        G = pickle.load(fh)
    CTm = get_ct1m()
    curb_lines = ct1m_mod.lines2d(CTm, ('COM_17',)) if CTm else None
    VP = pack.load(os.path.join(OUT, 'vectors.bin.gz'))
    only = None
    if os.environ.get('GAVA_OMARKS_ONLY'):       # i0,i1,j0,j1 tile window, for quick checks
        i0, i1, j0, j1 = map(int, os.environ['GAVA_OMARKS_ONLY'].split(','))
        only = {(i, j) for i in range(i0, i1 + 1) for j in range(j0, j1 + 1)}
    marks_mod.run(RAW, OUT, G['asphalt'], curb_lines, VP['arrays']['crossings'], log=log, only=only)
    if os.path.exists(os.path.join(OUT, 'omarks.det.bin.gz')):
        os.remove(os.path.join(OUT, 'omarks.det.bin.gz'))      # fresh detection: markfill keeps it aside again

if want('omarks') or want('markfill'):
    # paint the photo cannot show: parking-lane lines under parked cars, yellow kerbs (tools/mapbuild/markfill.py)
    if os.path.exists(os.path.join(OUT, 'omarks.bin.gz')):
        import markfill, pack
        with open(os.path.join(CACHE, 'vectors_geo.pkl'), 'rb') as fh:
            G = pickle.load(fh)
        markfill.fill(OUT, G, get_osm(), pack.load(os.path.join(OUT, 'vectors.bin.gz'))['arrays']['crossings'], log=log)

if want('walls'):
    step_walls()


if want('cars'):
    step_cars()


PROP_TYPES = ['lamp_pole', 'lamp_rambla', 'lamp_wall', 'container', 'bench', 'bollard', 'bin',
              'tl_veh', 'tl_arm', 'tl_ped', 'tl_box', 'sign', 'sign_wall',    # tools/mapbuild/signals.py
              'bus_pole', 'bus_shelter', 'bus_shelter_ad',                   # tools/mapbuild/busstops.py
              'bus_totem', 'bus_shelter_grey', 'bus_shelter_grey_ad',
              'street_name', 'street_name_v', 'street_name_c', 'name_post']   # tools/mapbuild/streetnames.py


def step_props():
    """Street furniture: lamps by street type (rules), bin rows from the LiDAR, benches/bollards/baskets from OSM."""
    import vectors as V, pack
    from shapely.geometry import Point
    from shapely.strtree import STRtree
    from shapely.prepared import prep
    with open(os.path.join(CACHE, 'vectors_geo.pkl'), 'rb') as fh:
        G = pickle.load(fh)
    with open(os.path.join(CACHE, 'catastro.pkl'), 'rb') as fh:
        pieces, _ = pickle.load(fh)
    o = get_osm()
    bpolys = [p['poly'] for p in pieces]
    btree = STRtree(bpolys)
    sw = prep(G['sidewalk'])
    asph = prep(G['asphalt'])
    rng = np.random.default_rng(5)
    out = []                                   # x, z, heading, type, param
    grid = {}

    def free(x, z, r, kinds):
        k = (int(x // 16), int(z // 16))
        for dx in (-1, 0, 1):
            for dz in (-1, 0, 1):
                for (px, pz, t) in grid.get((k[0] + dx, k[1] + dz), ()):
                    if t in kinds and (px - x) ** 2 + (pz - z) ** 2 < r * r:
                        return False
        return True

    def put(x, z, hd, t, prm=0.0):
        out.append((x, z, hd, t, prm))
        grid.setdefault((int(x // 16), int(z // 16)), []).append((x, z, t))

    def facade_dist(px, pz, nx, nz, start, reach):
        """Distance along (nx, nz) from (px, pz) to the first building wall, or None."""
        for d in np.arange(start, reach, 0.4):
            q = Point(px + nx * d, pz + nz * d)
            for j in btree.query(q):
                if bpolys[j].contains(q):
                    return d
        return None

    LAMPS = (0, 1, 2)
    nwall = npole = nramb = 0
    # street lamps surveyed in the AMB 1:1000 map (ENE_06 fanal): exact positions inside its coverage
    import ct1m as ct1m_mod
    CT = get_ct1m()
    cov = None
    if CT:
        cov = ct1m_mod.coverage(RAW)
        cov = prep(cov) if cov is not None else None
        ped = [(ln, w) for ln, cls, w, fl in G['roads'] if cls in (8, 9) and w >= 5]
        pedtree = STRtree([r[0] for r in ped]) if ped else None
        asph_g = G['asphalt']
        nct = collections.Counter()
        for x, y, z, ang, cas in ct1m_mod.points(CT, ('ENE_06',)):
            p = Point(x, z)
            # on a facade: wall arm
            bj = btree.query(p.buffer(0.8))
            best = None
            for j in bj:
                d = bpolys[j].exterior.distance(p)
                if d < 0.8 and (best is None or d < best[0]):
                    best = (d, j)
            if best is not None:
                q = bpolys[best[1]].exterior.interpolate(bpolys[best[1]].exterior.project(p))
                vx, vz = x - q.x, z - q.y
                if bpolys[best[1]].contains(p) or math.hypot(vx, vz) < 0.05:
                    c = bpolys[best[1]].centroid; vx, vz = q.x - c.x, q.y - c.y
                put(q.x, q.y, math.atan2(vz, vx), 2); nct['wall'] += 1
                continue
            da = asph_g.distance(p)
            in_ped = pedtree is not None and any(ped[j][0].distance(p) < ped[j][1] / 2 + 1.0 for j in pedtree.query(p.buffer(12)))
            if in_ped or da > 7.0:
                put(x, z, float(rng.uniform(0, 2 * math.pi)), 1); nct['column'] += 1
                continue
            from shapely.ops import nearest_points
            q = nearest_points(asph_g, p)[0] if da > 0.01 else p
            hd = math.atan2(q.y - z, q.x - x) if da > 0.05 else float(rng.uniform(0, 2 * math.pi))
            put(x, z, hd, 0); nct['pole'] += 1
        log('ct1m street lamps', dict(nct))
    roads = sorted(G['roads'], key=lambda r: r[1])          # main roads first: they claim the corners
    for ln, cls, w, fl in roads:
        if fl & 6 or not (fl & 1) or ln.length < 12:
            continue
        rambla = cls in (8, 9) and w >= 5
        if not (cls in V.MOTOR or rambla):
            continue
        spacing = 22.0 if rambla else 26.0 if cls >= 4 else 30.0
        s0 = rng.uniform(4, spacing)
        side = 1.0
        for s_ in np.arange(s0, ln.length - 3, spacing):
            a = ln.interpolate(max(0, s_ - 1)); b = ln.interpolate(min(ln.length, s_ + 1)); c = ln.interpolate(s_)
            dx, dz = b.x - a.x, b.y - a.y; L_ = math.hypot(dx, dz) or 1
            dx, dz = dx / L_, dz / L_
            nx, nz = -dz, dx                     # left normal
            placed = False
            for sd in ((side, -side) if w >= 12 and cls <= 3 else (side,)):
                ox, oz = nx * sd, nz * sd
                if cov is not None and cov.contains(c):
                    continue                          # surveyed lamps already placed
                if rambla:
                    x, z = c.x + ox * 2.2, c.y + oz * 2.2
                    if free(x, z, 14, LAMPS):
                        put(x, z, math.atan2(-oz, -ox), 1); nramb += 1; placed = True
                    continue
                fdist = facade_dist(c.x, c.y, ox, oz, w / 2, w / 2 + 7.0)
                x, z = c.x + ox * (w / 2 + 0.5), c.y + oz * (w / 2 + 0.5)
                other = facade_dist(c.x, c.y, -ox, -oz, w / 2, w / 2 + 7.0)
                narrow = w <= 7.0 and fdist is not None and other is not None and fdist - w / 2 < 3.2
                if narrow:
                    # wall arm on the facade, reaching over the street
                    fx, fz = c.x + ox * (fdist - 0.05), c.y + oz * (fdist - 0.05)
                    if free(fx, fz, 15, LAMPS):
                        put(fx, fz, math.atan2(-oz, -ox), 2); nwall += 1; placed = True
                elif sw.contains(Point(x, z)) and not asph.contains(Point(x, z)):
                    if free(x, z, 18, LAMPS):
                        put(x, z, math.atan2(-oz, -ox), 0); npole += 1; placed = True
            side = -side if placed or True else side
    log('lamps: pole', npole, 'wall', nwall, 'rambla', nramb)
    # waste containers: the LiDAR 2022 rows as the cars step placed them (in the parking lane against the curb, the
    # user's side towards the pavement; vehicles taken for bins left out): x, z, heading, row, unit, units in the row
    with open(os.path.join(CACHE, 'containers_placed.pkl'), 'rb') as fh:
        cunits = pickle.load(fh)
    LIDS = [0, 0, 1, 2, 3, 4]                     # grey (rest), brown (organic), yellow (packaging), blue (paper), green (glass)
    # the lid colour of each unit is read from the 10 cm orthophoto where it is clear (yellow, brown, blue and green
    # lids are unmistakable from above); grey where no colour shows (rest waste, or no container in 2020)
    lid_of = None
    if os.path.isdir(os.path.join(RAW, 'orto10')):
        import marks as _mk
        _OT = _mk.Tiles(RAW)

        def lid_of(x, z, rad=4, frac=0.25):
            i, j = int(math.floor(x / 100)), int(math.floor(z / 100))
            t = _OT.get(i, j)
            if t is None:
                return None
            cy, cx = int((z - j * 100) / 0.1), int((x - i * 100) / 0.1)
            if not (rad <= cy < 1000 - rad and rad <= cx < 1000 - rad):
                return None
            q = t[cy - rad:cy + rad + 1, cx - rad:cx + rad + 1].reshape(-1, 3).astype(np.float32)
            R, G_, B = q[:, 0], q[:, 1], q[:, 2]
            sat = (q.max(1) - q.min(1)) / np.maximum(q.max(1), 1)
            cnt = np.array([((R > 140) & (G_ > 120) & (B < 0.78 * G_) & (np.abs(R - G_) < 60)).sum(),
                            ((R > G_ + 22) & (R > B + 35) & (R < 210) & (sat > 0.25)).sum(),
                            ((B > R + 20) & (B >= G_) & (sat > 0.2)).sum(),
                            ((G_ > R + 12) & (G_ > B + 4) & (sat > 0.18)).sum()])
            k = int(np.argmax(cnt))
            if cnt[k] >= frac * len(q):
                return [2, 1, 3, 4][k]
            # the 2022 LiDAR rows and the 2020 photo differ by a few decimetres: look 0.8 m around
            return lid_of(x, z, 8, 0.15) if rad == 4 else 0
    # the furniture placed below (signals, bus stops, name plates) draws from rng: burn exactly what the former
    # per-LiDAR-row loop drew, so moving the bins does not reshuffle anything else; the bins use their own stream
    with open(os.path.join(CACHE, 'containers.pkl'), 'rb') as fh:
        for x, z, ang, units in pickle.load(fh):
            units = int(min(units, 7))
            rng.integers(0, 2)
            for k in range(units):
                off = (k + 0.5) * 1.95 - units * 1.95 / 2
                if units < 3 and (lid_of(x + math.cos(ang) * off, z + math.sin(ang) * off) if lid_of else None) is None:
                    rng.choice([0, 1, 2, 3])
    crng = np.random.default_rng(55)
    lstat = collections.Counter()
    nunits = 0
    starts = {}
    for x, z, hd, row, k, units in cunits:
        if row not in starts:
            starts[row] = int(crng.integers(0, 2))
        lid = lid_of(x, z) if lid_of else None
        lstat[lid] += 1
        if lid is None:
            lid = LIDS[(starts[row] + k) % len(LIDS)] if units >= 3 else int(crng.choice([0, 1, 2, 3]))
        put(x, z, hd, 3, float(lid))
        nunits += 1
    log('containers', nunits, 'lid colours from the ortho (None: no tile)', dict(lstat))
    # OSM point furniture
    paths = [r[0] for r in G['roads']]
    ptree = STRtree(paths)
    n_osm = collections.Counter()
    for nid, x, z, t in o.points(lambda t: t.get('amenity') in ('bench', 'waste_basket') or t.get('barrier') == 'bollard'):
        kind = 4 if t.get('amenity') == 'bench' else 6 if t.get('amenity') == 'waste_basket' else 5
        p = Point(x, z)
        j = ptree.nearest(p)
        hd = rng.uniform(0, 2 * math.pi)
        if j is not None:
            q = paths[j].interpolate(paths[j].project(p))
            if q.distance(p) > 0.2:
                hd = math.atan2(q.y - z, q.x - x)       # face the path / road
        put(x, z, hd, kind)
        n_osm[PROP_TYPES[kind]] += 1
    log('osm furniture', dict(n_osm))
    # traffic lights and signs (OSM, snapped to the painted crossings; tools/mapbuild/signals.py)
    import signals as sig_mod
    VP = pack.load(os.path.join(OUT, 'vectors.bin.gz'))

    def building_at(x, z):
        q = Point(x, z)
        return any(bpolys[j].contains(q) for j in btree.query(q))

    def fdist(px, pz, nx, nz, start, reach):
        for d in np.arange(start, reach, 0.1):
            q = Point(px + nx * d, pz + nz * d)
            if any(bpolys[j].contains(q) for j in btree.query(q)):
                return float(d)
        return None
    sigs = sig_mod.place(o, G, VP['arrays']['crossings'], sw, asph, fdist, building_at, rng, log=log)
    # standing on a raised sidewalk (curb height 0.14 m, src/world/streets.worker.js) or on the ground
    out = [(x, z, hd, t, prm, 0.14 if t != 2 and sw.contains(Point(x, z)) else 0.0) for x, z, hd, t, prm in out]
    import busstops as bus_mod
    sigs += bus_mod.place(o, G, sw, asph, fdist, building_at, rng, log=log)
    import streetnames as sn_mod
    wp = os.path.join(OUT, 'walls.bin.gz')
    tsample_, _ = terrain_sampler()
    plates, street_names = sn_mod.place(o, bpolys, btree, sw, asph, pack.load(wp) if os.path.exists(wp) else None, tsample_, rng, log=log)
    sigs += plates
    for x, z, hd, tn, prm, dy in sigs:
        out.append((x, z, hd, PROP_TYPES.index(tn), prm, dy if dy is not None else (0.14 if sw.contains(Point(x, z)) else 0.0)))
    out = np.array(out, np.float32).reshape(-1, 6)
    CH = 256.0
    ncx = int((geo.DET_X1 - geo.DET_X0) / CH); ncz = int((geo.DET_Z1 - geo.DET_Z0) / CH)
    ch = (np.clip(((out[:, 1] - geo.DET_Z0) // CH).astype(int), 0, ncz - 1) * ncx + np.clip(((out[:, 0] - geo.DET_X0) // CH).astype(int), 0, ncx - 1))
    order = np.argsort(ch, kind='stable'); out = out[order]; ch = ch[order]
    first = np.searchsorted(ch, np.arange(ncx * ncz)).astype(np.uint32)
    count = np.bincount(ch, minlength=ncx * ncz).astype(np.uint32)
    pack.write(os.path.join(OUT, 'props.bin.gz'), {'props': out.ravel(), 'chunkFirst': first, 'chunkCount': count},
               {'stride': 6, 'fields': ['x', 'z', 'heading', 'type', 'param', 'dy'], 'types': PROP_TYPES,
                'chunk': {'size': CH, 'x0': geo.DET_X0, 'z0': geo.DET_Z0, 'nx': ncx, 'nz': ncz},
                'source': 'street lamps from the AMB 1:1000 topographic map (CC BY 4.0) or street-type rules outside it; bin rows from ICGC LiDAR AMB 2022 (CC BY 4.0); benches, bollards, baskets, traffic signals, traffic signs and bus stops from OpenStreetMap (ODbL); street-name plates at the corners from OpenStreetMap names (ODbL) on Catastro facades and AMB 1:1000 walls', 'signFaces': sig_mod.FACES,
                'streetNames': street_names})
    log('props written', len(out), os.path.getsize(os.path.join(OUT, 'props.bin.gz')))


if want('props'):
    step_props()
