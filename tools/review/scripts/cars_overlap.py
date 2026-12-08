# Parked cars whose bodies overlap (L x 1.85 m boxes) in assets/map/cars.bin.gz
import sys, math, numpy as np
sys.path[:0] = ['tools/mapbuild']
import pack
from shapely.geometry import Polygon
from scipy.spatial import cKDTree
C = pack.load('assets/map/cars.bin.gz')['arrays']['cars'].reshape(-1, 8)
def box(r):
    x, z, h, L = r[0], r[1], r[2], r[5]; c, s = math.cos(h), math.sin(h)
    return Polygon([(x + c * a - s * b, z + s * a + c * b) for a, b in ((-L/2, -0.92), (L/2, -0.92), (L/2, 0.92), (-L/2, 0.92))])
B = [box(r) for r in C]
bad = [(i, j, B[i].intersection(B[j]).area) for i, j in cKDTree(C[:, :2]).query_pairs(6.0) if B[i].intersection(B[j]).area > 0.3]
print(len(C), 'overlapping pairs', len(bad))
for i, j, a in bad[:10]: print('%.1f %.1f  %.2f m2' % (C[i, 0], C[i, 1], a))
