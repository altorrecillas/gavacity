"""Escalones del terreno bajo las calzadas.

Recorre el eje de cada calle con tráfico rodado (cache/raw/_cache/vectors_geo.pkl, sin puentes ni túneles), lee la
altura de la malla de 4 m del terreno como la ve el juego (bilineal) y lista los cambios bruscos de pendiente: la
pendiente de los 5 m de antes frente a la de los 5 m de después, la misma medida que el «salto» de
tools/circuitos/revisa.mjs de Gava Circuit (más de 7 puntos hace despegar o golpear a un coche).

Separa tres zonas, porque el terreno sale de dos fuentes (tools/mapbuild/terrain.py):
  lidar  dentro del LiDAR del ICGC (la zona de juego, ±2500 × ±3000 m), a más de 60 m de su borde
  borde  los 60 m de dentro del borde, donde el LiDAR se funde con el MDT
  mdt    fuera: MDT05 del IGN, que está guardado en metros enteros

  PYTHONPATH=tools/pylibs python3 tools/review/terreno/pendientes.py [--alturas <terrain_arrays.pkl | carpeta con
      height_near.bin.gz y terrain.json>] [--umbral 7] [--lista 30] [--json salida.json] [--antes otra.json]
Con --antes compara con una salida anterior (hallazgos que desaparecen, que siguen y que aparecen).
"""
import sys, os, json, gzip, pickle, argparse
RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
sys.path.insert(0, os.path.join(RAIZ, 'tools', 'mapbuild'))
import numpy as np
from scipy import ndimage
import geo

ap = argparse.ArgumentParser()
ap.add_argument('--alturas', default=os.path.join(RAIZ, 'cache/raw/_cache/terrain_arrays.pkl'))
ap.add_argument('--geo', default=os.path.join(RAIZ, 'cache/raw/_cache/vectors_geo.pkl'))
ap.add_argument('--umbral', type=float, default=7.0)
ap.add_argument('--lista', type=int, default=30)
ap.add_argument('--json'); ap.add_argument('--antes')
A = ap.parse_args()

if os.path.isdir(A.alturas):
    m = json.load(open(os.path.join(A.alturas, 'terrain.json')))
    n = m['near']; raw = np.frombuffer(gzip.open(os.path.join(A.alturas, 'height_near.bin.gz')).read(), '<u2')
    H = raw.reshape(n['nz'], n['nx']).astype(np.float32) / m['scale'] - m['offset']; X0, Z0, STEP = n['x0'], n['z0'], n['step']
else:
    T = pickle.load(open(A.alturas, 'rb')); H = T['h']; X0, Z0 = float(T['xs'][0]), float(T['zs'][0]); STEP = float(T['xs'][1] - T['xs'][0])


def alto(x, z):
    return ndimage.map_coordinates(H, [(np.asarray(z) - Z0) / STEP, (np.asarray(x) - X0) / STEP], order=1, mode='nearest')


def zona(x, z):
    d = min(x - geo.PLAY_X0, geo.PLAY_X1 - x, z - geo.PLAY_Z0, geo.PLAY_Z1 - z)
    return 'mdt' if d < 0 else ('borde' if d < 60 else 'lidar')


DS = 2.5
G = pickle.load(open(A.geo, 'rb'))
MOTOR = {1, 2, 3, 4, 5, 6, 7}
km = {'lidar': 0.0, 'borde': 0.0, 'mdt': 0.0}; todo = {'lidar': [], 'borde': [], 'mdt': []}; hall = []
for ln, cls, w, fl in G['roads']:
    if cls not in MOTOR or fl & 6 or ln.length < 4 * DS:
        continue
    n = int(ln.length / DS) + 1
    P = np.array([ln.interpolate(i * DS).coords[0] for i in range(n)])
    h = alto(P[:, 0], P[:, 1])
    k = np.zeros(n)
    k[2:-2] = ((h[4:] - h[2:-2]) - (h[2:-2] - h[:-4])) / (2 * DS) * 100          # puntos de pendiente en 10 m
    zs = [zona(x, z) for x, z in P]
    for i in range(n):
        km[zs[i]] += DS / 1000
        if 2 <= i < n - 2: todo[zs[i]].append(abs(k[i]))
    i = 2
    while i < n - 2:
        if abs(k[i]) <= A.umbral: i += 1; continue
        j = i
        while j < n - 2 and abs(k[j]) > A.umbral: j += 1
        q = i + int(np.argmax(np.abs(k[i:j])))
        hall.append({'x': round(float(P[q, 0]), 1), 'z': round(float(P[q, 1]), 1), 'cambio': round(float(k[q]), 1), 'zona': zs[q], 'cls': int(cls), 'ancho': float(w)})
        i = j

print('terreno:', A.alturas)
print('zona     km de calle   saltos > %g   por km    cambio de pendiente en 10 m: mediana   p95    p99    máx' % A.umbral)
res = {}
for zn in ('lidar', 'borde', 'mdt'):
    v = np.array(todo[zn]) if todo[zn] else np.zeros(1); nh = sum(1 for f in hall if f['zona'] == zn)
    res[zn] = {'km': round(km[zn], 2), 'saltos': nh, 'p50': round(float(np.percentile(v, 50)), 2), 'p95': round(float(np.percentile(v, 95)), 2), 'p99': round(float(np.percentile(v, 99)), 2), 'max': round(float(v.max()), 1)}
    print('%-6s %10.1f %12d %10.1f %38.1f %6.1f %6.1f %6.1f' % (zn, km[zn], nh, nh / max(km[zn], 1e-9), res[zn]['p50'], res[zn]['p95'], res[zn]['p99'], res[zn]['max']))
hall.sort(key=lambda f: -abs(f['cambio']))
print('\nlos %d peores (x, z · puntos de pendiente en 10 m; + badén, − cambio de rasante):' % min(A.lista, len(hall)))
for f in hall[:A.lista]:
    print('  %8.1f %8.1f  %+6.1f  %-5s  clase %d, %.1f m de ancho' % (f['x'], f['z'], f['cambio'], f['zona'], f['cls'], f['ancho']))
if A.json:
    json.dump({'alturas': A.alturas, 'umbral': A.umbral, 'zonas': res, 'hallazgos': hall}, open(A.json, 'w'), indent=0)
    print('\nescrito', A.json)
if A.antes:
    B = json.load(open(A.antes))['hallazgos']
    cerca = lambda f, L: any(abs(f['x'] - g['x']) < 12 and abs(f['z'] - g['z']) < 12 for g in L)
    fuera = [f for f in B if not cerca(f, hall)]; nuevos = [f for f in hall if not cerca(f, B)]
    print('\nfrente a %s: había %d, hay %d · desaparecen %d · aparecen %d' % (A.antes, len(B), len(hall), len(fuera), len(nuevos)))
    for f in sorted(nuevos, key=lambda f: -abs(f['cambio']))[:A.lista]:
        print('  NUEVO %8.1f %8.1f  %+6.1f  %s' % (f['x'], f['z'], f['cambio'], f['zona']))
