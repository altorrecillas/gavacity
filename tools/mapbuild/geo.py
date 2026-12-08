"""World frame for GavaNite.

Game world units are metres. Origin = UTM31N (EPSG:25831) E 417700, N 4571600
(roughly the middle of the Delta fields between Gavà town and Gavà Mar).
World axes (three.js): +X = east, +Y = up (metres above sea level), +Z = south.
"""
import numpy as np
from pyproj import Transformer

ORIGIN_E = 417700.0
ORIGIN_N = 4571600.0

# Playable rectangle (world coords)
PLAY_X0, PLAY_X1 = -2500.0, 2500.0
PLAY_Z0, PLAY_Z1 = -3000.0, 3000.0

# Detailed scenery region (play area + margin), used for terrain/buildings/vectors
DET_X0, DET_X1 = -3500.0, 3500.0
DET_Z0, DET_Z1 = -4000.0, 4000.0

# Far horizon region (coarse terrain only)
FAR_X0, FAR_X1 = -12000.0, 12000.0
FAR_Z0, FAR_Z1 = -12000.0, 12000.0

_to_utm = Transformer.from_crs(4326, 25831, always_xy=True)
_to_ll = Transformer.from_crs(25831, 4326, always_xy=True)


def ll_to_world(lon, lat):
    e, n = _to_utm.transform(lon, lat)
    return np.asarray(e) - ORIGIN_E, -(np.asarray(n) - ORIGIN_N)


def utm_to_world(e, n):
    return np.asarray(e) - ORIGIN_E, -(np.asarray(n) - ORIGIN_N)


def world_to_ll(x, z):
    e = np.asarray(x) + ORIGIN_E
    n = ORIGIN_N - np.asarray(z)
    return _to_ll.transform(e, n)


def world_to_utm(x, z):
    return np.asarray(x) + ORIGIN_E, ORIGIN_N - np.asarray(z)


def in_rect(x, z, x0, x1, z0, z1, margin=0.0):
    return (x >= x0 - margin) & (x <= x1 + margin) & (z >= z0 - margin) & (z <= z1 + margin)
