"""Tree detection from the ICGC orthophoto (1 m) + OSM trees + density scatter in natural areas.

Species ids: 0 stone pine (Pinus pinea), 1 aleppo pine, 2 plane tree (street), 3 palm (Phoenix),
4 broadleaf (holm oak/carob/generic), 5 cypress, 6 olive, 7 shrub/bush, 8 washingtonia palm
"""
import numpy as np
from scipy import ndimage
from shapely import contains_xy


def detect(ortho_fine, x0, z0, res, exclude_mask):
    """Return array [n, 3] (x, z, crown radius) of tree crowns detected in the 1 m RGB mosaic."""
    img = ortho_fine.astype(np.float32)
    r, g, b = img[..., 0], img[..., 1], img[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    exg = 2 * g - r - b
    # local texture (tree crowns are rough), computed on luminance
    m1 = ndimage.uniform_filter(lum, 3); m2 = ndimage.uniform_filter(lum * lum, 3)
    std = np.sqrt(np.maximum(m2 - m1 * m1, 0))
    veg = (exg > 14) & (lum < 125) & (g > r * 0.95)
    dark_green = (exg > 4) & (lum < 80) & (g >= r) & (std > 6)   # shaded pine canopy
    mask = (veg & (std > 4)) | dark_green
    mask &= ~exclude_mask
    mask = ndimage.binary_opening(mask, iterations=1)
    score = ndimage.gaussian_filter(mask.astype(np.float32), 1.6)
    peaks = (score == ndimage.maximum_filter(score, size=7)) & (score > 0.42)
    lab, n = ndimage.label(mask)
    sizes = ndimage.sum(np.ones_like(lab), lab, index=np.arange(1, n + 1)) if n else np.array([])
    pj, pi = np.nonzero(peaks)
    out = []
    # crown radius from local canopy density around the peak
    dens = ndimage.uniform_filter(mask.astype(np.float32), 9)
    for j, i in zip(pj, pi):
        rad = 1.6 + 3.2 * float(dens[j, i])
        out.append((x0 + (i + 0.5) * res, z0 + (j + 0.5) * res, rad))
    return np.array(out, np.float32)


def thin(points, min_dist):
    """Poisson-style thinning (keep larger crowns first)."""
    from scipy.spatial import cKDTree
    if len(points) == 0:
        return points
    order = np.argsort(-points[:, 2])
    pts = points[order]
    tree = cKDTree(pts[:, :2])
    keep = np.ones(len(pts), bool)
    for k in range(len(pts)):
        if not keep[k]:
            continue
        for j in tree.query_ball_point(pts[k, :2], min_dist):
            if j > k:
                keep[j] = False
    return pts[keep]
