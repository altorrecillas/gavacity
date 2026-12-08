"""nDSM of a landmark in its own frame: python3 lm_frame.py NAME X Z RADIUS [ANGLE_DEG]
Prints the Catastro pieces near (X, Z), the OBB of their union and a coarse height table; saves NAME_frame.npy/.png"""
import sys, pickle, math; sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np, lidar, buildings as B
from shapely.geometry import Point
from shapely.ops import unary_union
from PIL import Image, ImageDraw
name, x0, z0, R = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4])
OUT = '/media/alejandro/WDBLACK4T/GavaNite/tools/review/landmarks/'
recs = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/buildings_recs.pkl', 'rb'))
ps = [r for r in recs if r[0].distance(Point(x0, z0)) < R]
for r in ps:
    print('piece', r[1:], round(r[0].area), [(round(x, 1), round(z, 1)) for x, z in r[0].exterior.coords][:-1])
U_ = unary_union([r[0] for r in ps])
cx, cz, ang, L, W, _ = B.obb(U_.convex_hull)
if len(sys.argv) > 5: ang = math.radians(float(sys.argv[5]))
print('obb', round(cx, 1), round(cz, 1), round(math.degrees(ang), 1), round(L, 1), round(W, 1))
Ld = lidar.Lidar('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
ux, uz = math.cos(ang), math.sin(ang); vx, vz = -uz, ux
us = np.arange(-L / 2 - 6, L / 2 + 6, 0.5); vs = np.arange(-W / 2 - 6, W / 2 + 6, 0.5)
U, V = np.meshgrid(us, vs)
X = cx + U * ux + V * vx; Z = cz + U * uz + V * vz
j, i = Ld.ij(X, Z)
nd = np.asarray(Ld.dsm)[j, i] - np.asarray(Ld.dtm)[j, i]
np.save(OUT + name + '_frame.npy', nd)
print('grid', nd.shape, 'u from', us[0], 'v from', vs[0], '(rows v every 1.5 m below, cols... table: u rows every 2 m, v cols every 1.5 m)')
print('   v:  ' + ''.join('%3d' % round(vs[b]) for b in range(0, len(vs), 3)))
for a in range(0, len(us), 4):
    print('%6.1f ' % us[a] + ''.join('%3d' % round(nd[b, a]) for b in range(0, len(vs), 3)))
k = 6
img = Image.fromarray(np.clip(nd / max(8, nd.max()) * 255, 0, 255).astype(np.uint8)).resize((nd.shape[1] * k, nd.shape[0] * k), Image.NEAREST).convert('RGB')
d = ImageDraw.Draw(img)
def px(x, z):
    du, dv = (x - cx) * ux + (z - cz) * uz, (x - cx) * vx + (z - cz) * vz
    return ((du - us[0]) / 0.5 * k, (dv - vs[0]) / 0.5 * k)
for r in ps:
    d.line([px(x, z) for x, z in r[0].exterior.coords], fill=(255, 60, 60), width=2)
img.save(OUT + name + '_frame.png')
