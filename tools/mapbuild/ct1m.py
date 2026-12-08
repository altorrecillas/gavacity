"""Mapa topogràfic metropolità 1:1.000 (AMB, distributed by the ICGC; CC BY 4.0).

Photogrammetric 3D lines and points at 20 cm accuracy: curbs (COM_17 vorera), street axes (COM_18),
facades (CON_01), walls, stairs, railings, isolated trees (VEG_03), tree pits (VEG_10), street
lamps (ENE_06 fanal), pedestrian crossings (COM_51), painted lines (COM_50), planters (VEG_07)...

    python3 ct1m.py fetch <raw>      download every sheet over the play area into <raw>/ct1m/<code>/

Downloads go through the public ICGC download service (the same requests its download viewer
makes), one sheet at a time, with a generic User-Agent.
"""
import hashlib
import json
import os
import re
import sys
import time
import urllib.request
import zipfile

ORIGIN_E, ORIGIN_N = 417700.0, 4571600.0
INDEX_URL = 'https://datacloud.icgc.cat/datacloud/ct1m_ETRS89/json_tall_EPSG25831/ct1m_id_appdownload.json'
NODE = 'https://descarregues.icgc.cat'
UA = {'User-Agent': 'GavaNite-mapbuild/0.1'}
# play area (x ±2500, z ±3000) plus a margin
AREA = (-2700.0, -3200.0, 2700.0, 3200.0)


def _get(url, timeout=300):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def sheets_over_area(raw):
    sys.path.insert(0, os.environ.get('GAVA_PYLIBS', ''))
    from shapely.geometry import shape, box
    d = os.path.join(raw, 'ct1m')
    os.makedirs(d, exist_ok=True)
    ip = os.path.join(d, 'ct1m_index.json')
    if not os.path.exists(ip):
        with open(ip, 'wb') as f:
            f.write(_get(INDEX_URL))
    idx = json.load(open(ip))
    x0, z0, x1, z1 = AREA
    area = box(ORIGIN_E + x0, ORIGIN_N - z1, ORIGIN_E + x1, ORIGIN_N - z0)
    out = []
    for f in idx['features']:
        p = f['properties']
        g = shape(f['geometry'])
        if g.intersects(area) and int(p.get('DISTRIBUIBLE', 0)) == 1:
            c = g.centroid
            out.append((p['CODIPROJECTE'], c.x - ORIGIN_E, ORIGIN_N - c.y))
    # nearest to the town centre first
    out.sort(key=lambda s: (s[1] + 1300) ** 2 + (s[2] + 1650) ** 2)
    return [s[0] for s in out]


def fetch(raw):
    d = os.path.join(raw, 'ct1m')
    codes = sheets_over_area(raw)
    print('sheets', len(codes), flush=True)
    done = err = 0
    for k, code in enumerate(codes):
        sd = os.path.join(d, code)
        if os.path.exists(os.path.join(sd, '.ok')):
            done += 1
            continue
        try:
            size = json.loads(_get(f'{NODE}/checkZipSize/{code}&/30/shp', 120)).get('zipsize', 0)
            if not size:
                print(code, 'empty', flush=True)
                os.makedirs(sd, exist_ok=True)
                open(os.path.join(sd, '.ok'), 'w').write('empty')
                continue
            time.sleep(1.0)
            rid = hashlib.md5(str(time.time()).encode()).hexdigest()
            page = _get(f'{NODE}/generateZip/{rid}/{code}&/30/shp', 600).decode('utf-8', 'replace')
            m = re.search(r'href="(https://descarregues\.icgc\.cat/zips/[^"]+\.zip)"', page)
            if not m:
                raise RuntimeError('no zip link')
            time.sleep(1.0)
            data = _get(m.group(1), 600)
            os.makedirs(sd, exist_ok=True)
            zp = os.path.join(sd, 'outer.zip')
            with open(zp, 'wb') as f:
                f.write(data)
            with zipfile.ZipFile(zp) as z:
                for name in z.namelist():
                    if name.endswith('.zip'):
                        with z.open(name) as inner, open(os.path.join(sd, 'inner.zip'), 'wb') as f:
                            f.write(inner.read())
            with zipfile.ZipFile(os.path.join(sd, 'inner.zip')) as z:
                for name in z.namelist():
                    base = os.path.basename(name)
                    if base and not base.startswith('.') and '/' not in base and re.match(r'^[\w.\-]+$', base):
                        with z.open(name) as src, open(os.path.join(sd, base), 'wb') as f:
                            f.write(src.read())
            os.remove(zp)
            open(os.path.join(sd, '.ok'), 'w').write(str(size))
            done += 1
        except Exception as e:  # keep going, the next run retries
            err += 1
            print(code, 'error', e, flush=True)
        if (k + 1) % 5 == 0:
            print(f'{k + 1}/{len(codes)} ok {done} err {err}', flush=True)
        time.sleep(1.0)
    print(f'done ok {done} err {err}', flush=True)


# ---------------------------------------------------------------------------------------------
# loading (world frame: x = E - 417700, z = 4571600 - N, y = orthometric height)

def load(raw, cas_prefixes=None):
    """Return {CAS code: [(kind, coords Nx3 array in world frame), ...]} over all downloaded sheets.
    kind is 'pt', 'ln' or 'pl'. `cas_prefixes` filters codes (e.g. ('COM_17', 'VEG_03'))."""
    import numpy as np
    import shapefile
    out = {}
    d = os.path.join(raw, 'ct1m')
    if not os.path.isdir(d):
        return out
    for code in sorted(os.listdir(d)):
        sd = os.path.join(d, code)
        if not os.path.isdir(sd):
            continue
        for fn in sorted(os.listdir(sd)):
            m = re.match(r'.*(cl1|cn1|cp1)_\d+_\d+\.shp$', fn)
            if not m:
                continue
            kind = {'cl1': 'ln', 'cn1': 'pt', 'cp1': 'pl'}[m.group(1)]
            r = shapefile.Reader(os.path.join(sd, fn[:-4]))
            fields = [f[0] for f in r.fields[1:]]
            ci = fields.index('CAS')
            ai = fields.index('ANGLE') if 'ANGLE' in fields else -1
            for sr in r.iterShapeRecords():
                cas = sr.record[ci]
                if cas_prefixes and not cas.startswith(tuple(cas_prefixes)):
                    continue
                shp = sr.shape
                pts = np.asarray(shp.points, np.float64)
                if not len(pts):
                    continue
                zs = np.asarray(getattr(shp, 'z', None) or np.zeros(len(pts)), np.float64)
                W = np.column_stack([pts[:, 0] - ORIGIN_E, zs, ORIGIN_N - pts[:, 1]])
                parts = (list(getattr(shp, 'parts', None) or [0])) + [len(pts)]
                for a, b in zip(parts[:-1], parts[1:]):
                    item = (kind, W[a:b])
                    if ai >= 0:
                        item = (kind, W[a:b], float(sr.record[ai] or 0.0))
                    out.setdefault(cas, []).append(item)
    return out


if __name__ == '__main__':
    if len(sys.argv) >= 3 and sys.argv[1] == 'fetch':
        fetch(sys.argv[2])
    else:
        print(__doc__)


# prefixes the map build uses (relief lines ORO/MED are skipped: they are large and the LiDAR is better)
USED = ('COM_', 'CON_', 'VEG_', 'ENE_05', 'ENE_06', 'HID_13', 'HID_14', 'REG_01')


def lines2d(F, prefixes, min_pts=2):
    """LineStrings (x, z) for every line/polygon item whose CAS starts with one of `prefixes`."""
    from shapely.geometry import LineString
    out = []
    for cas, items in F.items():
        if not cas.startswith(tuple(prefixes)):
            continue
        for it in items:
            W = it[1]
            if it[0] != 'pt' and len(W) >= min_pts:
                out.append(LineString(W[:, [0, 2]]))
    return out


def points(F, prefixes):
    """[(x, y, z, angle, cas)] for point items."""
    out = []
    for cas, items in F.items():
        if not cas.startswith(tuple(prefixes)):
            continue
        for it in items:
            if it[0] == 'pt':
                W = it[1]
                out.append((float(W[0, 0]), float(W[0, 1]), float(W[0, 2]), it[2] if len(it) > 2 else 0.0, cas))
    return out


def coverage(raw):
    """Union of the downloaded sheets (world x, z)."""
    from shapely.geometry import shape
    from shapely.ops import unary_union
    from shapely import affinity
    d = os.path.join(raw, 'ct1m')
    ip = os.path.join(d, 'ct1m_index.json')
    if not os.path.exists(ip):
        return None
    have = {c for c in os.listdir(d) if os.path.exists(os.path.join(d, c, '.ok'))}
    gs = [shape(f['geometry']) for f in json.load(open(ip))['features'] if f['properties']['CODIPROJECTE'] in have]
    if not gs:
        return None
    u = unary_union(gs)
    # E, N → x = E - E0, z = N0 - N
    return affinity.affine_transform(u, [1, 0, 0, -1, -ORIGIN_E, ORIGIN_N])


def profile_curbs(line, s, tree, geoms, maxd, stop_tree=None, stop_geoms=None, mind=0.3):
    """Distances from the stations `s` of `line` to the first curb line crossed on each side
    (left normal first), NaN where none is crossed before `maxd` or before a stop geometry (block)."""
    import numpy as np
    import shapely
    P = np.array([line.interpolate(v).coords[0] for v in s])
    A = np.array([line.interpolate(max(0.0, v - 1.0)).coords[0] for v in s])
    B = np.array([line.interpolate(min(line.length, v + 1.0)).coords[0] for v in s])
    t = B - A
    t /= np.maximum(np.hypot(t[:, 0], t[:, 1]), 1e-6)[:, None]
    nrm = np.stack([-t[:, 1], t[:, 0]], 1)
    n = len(s)
    res = []
    Pp = shapely.points(P)
    for sgn in (1.0, -1.0):
        p0 = P + sgn * nrm * mind
        p1 = P + sgn * nrm * maxd
        rays = shapely.linestrings(np.stack([p0, p1], 1))
        best = np.full(n, np.inf)
        ri, gi = tree.query(rays, predicate='intersects')
        if len(ri):
            dd = shapely.distance(Pp[ri], shapely.intersection(rays[ri], geoms[gi]))
            np.minimum.at(best, ri, dd)
        if stop_tree is not None:
            si, sg = stop_tree.query(rays, predicate='intersects')
            if len(si):
                stop = np.full(n, np.inf)
                dd = shapely.distance(Pp[si], shapely.intersection(rays[si], stop_geoms[sg]))
                np.minimum.at(stop, si, dd)
                best[best > stop + 0.3] = np.inf
        best[~np.isfinite(best)] = np.nan
        res.append(best)
    return res[0], res[1]
