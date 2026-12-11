"""Ortho-detected parked cars (cars.bin.gz rgb != 0) against the 2022 LiDAR height above ground under their
footprint and their colour: hedges, tree crowns and their shadows read as cars on the 2020 photo.
usage (from the project root): PYTHONPATH=tools/pylibs python3 tools/review/scripts/ortho_cars_veg.py"""
import sys, math, json
sys.path[:0] = ['tools/mapbuild']
import numpy as np
import pack, lidar
L = lidar.Lidar('cache/raw')
C = pack.load('assets/map/cars.bin.gz')['arrays']['cars'].reshape(-1, 8).astype(np.float64)
o = C[:, 7] != 0
print('cars', len(C), 'ortho', int(o.sum()))
rows = []
for k in np.nonzero(o)[0]:
    x, z, hd, ty, rn, Lc, h, rgb = C[k]
    c, s = math.cos(hd), math.sin(hd)
    a, b = np.meshgrid(np.linspace(-Lc / 2 + 0.3, Lc / 2 - 0.3, 9), np.linspace(-0.7, 0.7, 4))
    X = x + c * a - s * b; Z = z + s * a + c * b
    j, i = L.ij(X.ravel(), Z.ravel())
    nd = np.nan_to_num(np.asarray(L.dsm[j, i], np.float32) - np.asarray(L.dtm[j, i], np.float32))
    r, g, bl = (int(rgb) >> 16) & 255, (int(rgb) >> 8) & 255, int(rgb) & 255
    rows.append((k, x, z, float(np.median(nd)), float((nd > 3.0).mean()), float(np.std(nd)), float(((nd > 0.9) & (nd < 2.9)).mean()), r, g, bl))
R = np.array(rows)
med, can, sd, carh = R[:, 3], R[:, 4], R[:, 5], R[:, 6]
r, g, b = R[:, 7], R[:, 8], R[:, 9]
green = (g > r + 6) & (g > b + 2)
print('median nd pct', np.percentile(med, [10, 50, 90]).round(2))
print('canopy>50%', int((can > 0.5).sum()), 'green', int(green.sum()), 'green&canopy', int((green & (can > 0.3)).sum()))
print('empty in 2022 (med<0.3)', int((med < 0.3).sum()), 'car-height in 2022 (>50%)', int((carh > 0.5).sum()))
json.dump([dict(k=int(q[0]), x=q[1], z=q[2], med=q[3], can=q[4], sd=q[5], carh=q[6], rgb=[int(q[7]), int(q[8]), int(q[9])]) for q in rows],
          open('tools/review/tour/ortho_cars_veg.json', 'w'))
