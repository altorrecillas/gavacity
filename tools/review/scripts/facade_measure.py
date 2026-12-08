"""Street View pixel -> point on a facade plane (measuring shopfronts, signs, awnings from SV captures).

usage: python3 scripts/facade_measure.py <sv dir> <pose id> <Ax,Az> <Bx,Bz> <inset> <u,v> [<u,v> ...]
  A-B: the facade line (e.g. a Catastro edge), inset: metres the measured plane sits behind it (recessed ground
  floors), u,v: pixels of the 1280x800 capture. Prints, per pixel: distance along A->B (m), height over the game's
  ground at that point (m). The SV camera is taken 2.5 m over the game's ground under the pano.
"""
import sys, json, re, math, pickle
sys.path[:0] = ['/media/alejandro/WDBLACK4T/GavaNite/tools/pylibs', '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild']
import numpy as np, geo, terrain
svdir, pid = sys.argv[1], sys.argv[2]
A = np.array(list(map(float, sys.argv[3].split(',')))); B = np.array(list(map(float, sys.argv[4].split(','))))
inset = float(sys.argv[5])
W, H = 1280, 800
e = [json.loads(l) for l in open(f'{svdir}/index.jsonl') if json.loads(l)['id'] == pid][-1]
m = re.search(r'@(-?[\d.]+),(-?[\d.]+),[\d.]+a,([\d.]+)y,([\d.]+)h(?:,([\d.]+)t)?', e['url'])
lat, lon, fov, hd, t = float(m[1]), float(m[2]), float(m[3]), float(m[4]), float(m[5] or 90)
px, pz = map(float, geo.ll_to_world(np.array(lon), np.array(lat)))
T = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/terrain_arrays.pkl', 'rb'))
from scipy import ndimage
def ground(x, z):
    return float(ndimage.map_coordinates(T['h'], [[(z - T['zs'][0]) / terrain.NEAR_STEP], [(x - T['xs'][0]) / terrain.NEAR_STEP]], order=1, mode='nearest')[0])
cy = ground(px, pz) + 2.5
d = (B - A) / np.linalg.norm(B - A); n = np.array([-d[1], d[0]])
if np.dot(n, np.array([px, pz]) - A) < 0: n = -n                 # n: out of the facade, toward the camera
A2 = A - n * inset
f = (H / 2) / math.tan(math.radians(fov) / 2)
yaw, pitch = math.radians(hd), math.radians(t - 90)
fwd = np.array([math.sin(yaw) * math.cos(pitch), math.sin(pitch), -math.cos(yaw) * math.cos(pitch)])
rgt = np.array([math.cos(yaw), 0.0, math.sin(yaw)])
up = np.cross(rgt, fwd)
print(f'pano {pid} at ({px:.2f}, {pz:.2f}) h {hd} t {t} fov {fov}  camera y {cy:.2f}')
for a in sys.argv[6:]:
    u, v = map(float, a.split(','))
    r = fwd * f + rgt * (u - W / 2) + up * (H / 2 - v)
    r /= np.linalg.norm(r)
    # ray (px, cy, pz) + s r  hits the vertical plane through A2 with normal n (in x-z)
    den = r[0] * n[0] + r[2] * n[1]
    s = np.dot(A2 - np.array([px, pz]), n) / den
    X, Y, Z = px + s * r[0], cy + s * r[1], pz + s * r[2]
    along = np.dot(np.array([X, Z]) - A2, d)
    print(f'  ({u:.0f},{v:.0f}) -> along {along:.2f} m  height {Y - ground(X, Z):.2f} m  ({X:.2f}, {Z:.2f})  range {s:.1f} m')
