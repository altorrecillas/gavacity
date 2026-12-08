"""Terrain height fields (near 4 m grid + far 32 m grid) with coastline-aware bathymetry."""
import numpy as np
from scipy import ndimage
from shapely.geometry import Polygon, LineString, box
from shapely.ops import linemerge, split, unary_union
from shapely import contains_xy
import geo
import osm as osmmod

NEAR_STEP = 4.0
FAR_STEP = 32.0
H_OFFSET = 50.0     # stored = (h + H_OFFSET) * H_SCALE as uint16
H_SCALE = 50.0


def sea_polygon(o, rect):
    """Build the sea polygon inside rect from OSM coastline (land on the left of the way direction)."""
    lines = []
    for wid, t, ls in o.lines(lambda t: t.get('natural') == 'coastline', clip=False):
        lines.append(ls)
    merged = linemerge(unary_union(lines))
    region = box(*rect)
    pieces = split(region, merged)
    sea = []
    for p in pieces.geoms:
        # decide side: sample point inside piece, find nearest coastline segment and check orientation
        pt = p.representative_point()
        best = None
        for ln in osmmod.lines_of(merged):
            d = ln.distance(pt)
            if best is None or d < best[0]:
                best = (d, ln)
        ln = best[1]
        s = ln.project(pt)
        a = ln.interpolate(max(0, s - 1.0)); b = ln.interpolate(min(ln.length, s + 1.0))
        q = ln.interpolate(s)
        dx, dz = b.x - a.x, b.y - a.y
        # world z is south (flipped vs north), so "left of travel" in map terms is right in x/z coords
        cross = dx * (pt.y - q.y) - dz * (pt.x - q.x)
        # In OSM land is on the LEFT in lon/lat (north-up). With z = -north the handedness flips,
        # so the sea (right of travel in lon/lat) has a positive cross product here.
        if cross > 0:
            sea.append(p)
    return unary_union(sea) if sea else Polygon()


def raster_mask(geom, xs, zs):
    X, Z = np.meshgrid(xs, zs)
    m = contains_xy(geom, X.ravel(), Z.ravel()).reshape(X.shape)
    return m


def lidar_grid(lid, xs, zs, step, log=print):
    """Box-mean of the 0.5 m LiDAR DTM around each grid node (NaN where not fully covered)."""
    k = int(round(step / lid.res))
    dtm = np.asarray(lid.dtm, np.float32)
    valid = np.isfinite(dtm)
    mean = ndimage.uniform_filter(np.where(valid, dtm, 0).astype(np.float32), k)
    cov = ndimage.uniform_filter(valid.astype(np.float32), k)
    del dtm, valid
    jj = np.round((zs - lid.Z0) / lid.res - 0.5).astype(int)
    ii = np.round((xs - lid.X0) / lid.res - 0.5).astype(int)
    okj = (jj >= 0) & (jj < lid.H); oki = (ii >= 0) & (ii < lid.W)
    out = np.full((len(zs), len(xs)), np.nan, np.float32)
    sub_m = mean[np.clip(jj, 0, lid.H - 1)[:, None], np.clip(ii, 0, lid.W - 1)[None, :]]
    sub_c = cov[np.clip(jj, 0, lid.H - 1)[:, None], np.clip(ii, 0, lid.W - 1)[None, :]]
    good = okj[:, None] & oki[None, :] & (sub_c > 0.98)
    out[good] = sub_m[good] / sub_c[good]
    log(f'lidar dtm nodes {int(good.sum())} / {good.size}')
    return out


def build_near(dem, o, lid=None, log=print):
    x0, x1, z0, z1 = geo.DET_X0, geo.DET_X1, geo.DET_Z0, geo.DET_Z1
    xs, zs, h = dem.grid(x0, x1, z0, z1, NEAR_STEP)
    raw = h.copy()
    # adaptive smoothing: the MDT is stored in integer metres → terraces on flat land
    gy, gx = np.gradient(ndimage.gaussian_filter(h, 1.0), NEAR_STEP)
    slope = np.hypot(gx, gy)
    hs = ndimage.gaussian_filter(h, 2.2)
    hm = ndimage.gaussian_filter(h, 0.8)
    w = np.clip((slope - 0.04) / 0.20, 0, 1)
    h = hs * (1 - w) + hm * w
    if lid is not None:
        # centimetric LiDAR terrain (ICGC AMB 2022) wherever it exists, faded into the MDT over 60 m
        lh = lidar_grid(lid, xs, zs, NEAR_STEP, log)
        ok = np.isfinite(lh)
        if ok.any():
            dz = float(np.median(lh[ok] - h[ok]))
            log(f'lidar - mdt median offset {dz:.2f} m, p05 {float(np.percentile(lh[ok] - h[ok], 5)):.2f}, p95 {float(np.percentile(lh[ok] - h[ok], 95)):.2f}')
            wl = np.clip(ndimage.distance_transform_edt(ok) * NEAR_STEP / 60.0, 0, 1)
            h = np.where(ok, wl * np.nan_to_num(lh) + (1 - wl) * (h + dz * wl), h)
    # coastline & sea
    sea = sea_polygon(o, (x0, z0, x1, z1))
    seam = raster_mask(sea, xs, zs) if not sea.is_empty else np.zeros_like(h, bool)
    dist_sea = ndimage.distance_transform_edt(~seam) * NEAR_STEP   # land: distance to sea
    dist_land = ndimage.distance_transform_edt(seam) * NEAR_STEP   # sea: distance to land
    land = ~seam
    # gentle beach: guarantee land rises from 0.25 m at the shoreline
    beach_min = 0.25 + np.minimum(dist_sea, 80.0) * 0.022
    h = np.where(land, np.maximum(h, np.minimum(beach_min, h + 2.0)), h)
    h = np.where(land & (dist_sea < 60), np.maximum(h, beach_min), h)
    # bathymetry: shelf slope ~1.6 % then steeper, capped
    depth = -(0.35 + dist_land * 0.016 + np.maximum(dist_land - 300, 0) * 0.01)
    depth = np.maximum(depth, -22.0)
    h = np.where(seam, depth, h)
    # tiny smoothing across shoreline transition
    h = np.where(np.abs(dist_sea) < 12, ndimage.gaussian_filter(h, 0.7), h)
    return xs, zs, h.astype(np.float32), seam, sea, raw


def build_far(dem):
    xs, zs, h = dem.grid(geo.FAR_X0, geo.FAR_X1, geo.FAR_Z0, geo.FAR_Z1, FAR_STEP)
    h = ndimage.gaussian_filter(h, 0.6)
    # sea: DEM ~0 south of the coast → push down (no OSM coastline out here)
    sea = h <= 0.6
    lab, n = ndimage.label(sea)
    # keep components touching the south border (Mediterranean)
    keep = set(np.unique(lab[-1, :])) - {0}
    seam = np.isin(lab, list(keep))
    d = ndimage.distance_transform_edt(seam) * FAR_STEP
    h = np.where(seam, -np.minimum(0.5 + d * 0.02, 40.0), h)
    return xs, zs, h.astype(np.float32)


def encode_u16(h):
    v = np.clip(np.round((h + H_OFFSET) * H_SCALE), 0, 65535).astype('<u2')
    return v
