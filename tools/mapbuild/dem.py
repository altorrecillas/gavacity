"""Elevation sampling from IGN MDT GeoTIFFs (EPSG:4258/4326 grids).

© Instituto Geográfico Nacional (IGN) — MDT05 / MDT25, CC BY 4.0 (scne.es).
"""
import glob
import numpy as np
import tifffile
from scipy import ndimage
import geo


class DemTile:
    def __init__(self, path):
        with tifffile.TiffFile(path) as t:
            p = t.pages[0]
            self.data = p.asarray().astype(np.float32)
            sx, sy = p.tags['ModelPixelScaleTag'].value[:2]
            tp = p.tags['ModelTiepointTag'].value
        self.lon0, self.lat0 = tp[3], tp[4]
        self.dlon, self.dlat = sx, sy
        h, w = self.data.shape
        self.lon1 = self.lon0 + w * sx
        self.lat1 = self.lat0 - h * sy

    def contains(self, lon, lat):
        return (lon >= self.lon0) & (lon < self.lon1) & (lat <= self.lat0) & (lat > self.lat1)

    def sample(self, lon, lat):
        # pixel-is-area: centre of pixel i at lon0 + (i + .5) * dlon
        c = (lon - self.lon0) / self.dlon - 0.5
        r = (self.lat0 - lat) / self.dlat - 0.5
        return ndimage.map_coordinates(self.data, [r, c], order=1, mode='nearest')


class Dem:
    """Mosaic of fine tiles with a coarse fallback."""

    def __init__(self, fine_paths, coarse_path=None):
        self.fine = [DemTile(p) for p in fine_paths]
        self.coarse = DemTile(coarse_path) if coarse_path else None

    def sample_ll(self, lon, lat):
        lon = np.asarray(lon, np.float64)
        lat = np.asarray(lat, np.float64)
        out = np.full(lon.shape, np.nan, np.float32)
        if self.coarse is not None:
            m = self.coarse.contains(lon, lat)
            out[m] = self.coarse.sample(lon[m], lat[m])
        for t in self.fine:
            m = t.contains(lon, lat)
            if m.any():
                out[m] = t.sample(lon[m], lat[m])
        return np.nan_to_num(out, nan=0.0)

    def grid(self, x0, x1, z0, z1, step):
        """Sample a world-space grid. Returns array [nz, nx] (row = z)."""
        xs = np.arange(x0, x1 + step * 0.5, step)
        zs = np.arange(z0, z1 + step * 0.5, step)
        X, Z = np.meshgrid(xs, zs)
        lon, lat = geo.world_to_ll(X.ravel(), Z.ravel())
        h = self.sample_ll(lon, lat).reshape(X.shape)
        return xs, zs, h
