"""¿Cuánto se parece el suelo del juego a la calzada medida? Sobre el eje y los dos bordes de cada calle con tráfico
rodado dentro del LiDAR (sin puentes ni túneles), compara la altura de la malla de 4 m (bilineal, como la ve el juego)
con el LiDAR de 0,5 m en ese mismo punto. Vale para comprobar que un cambio del terreno acerca la calzada del juego a
la real en vez de alejarla. (Sin el llano del delta, por debajo de 2,1 m: allí el terreno del juego es un plano.)

  PYTHONPATH=tools/pylibs python3 tools/review/terreno/fidelidad.py <carpeta con terrain.json y height_near.bin.gz> [otra ...]
"""
import sys, os, json, gzip, pickle
RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
sys.path.insert(0, os.path.join(RAIZ, 'tools', 'mapbuild'))
import numpy as np
from scipy import ndimage
import geo, lidar

L = lidar.Lidar(os.path.join(RAIZ, 'cache/raw'))
G = pickle.load(open(os.path.join(RAIZ, 'cache/raw/_cache/vectors_geo.pkl'), 'rb'))
PX, PZ, QX, QZ = [], [], [], []
for ln, cls, w, fl in G['roads']:
    if cls not in (1, 2, 3, 4, 5, 6, 7) or fl & 6 or ln.length < 12:
        continue
    for s in np.arange(6, ln.length - 6, 5.0):
        a = ln.interpolate(s - 1).coords[0]; b = ln.interpolate(s + 1).coords[0]; p = ln.interpolate(s).coords[0]
        if not (geo.PLAY_X0 + 60 < p[0] < geo.PLAY_X1 - 60 and geo.PLAY_Z0 + 60 < p[1] < geo.PLAY_Z1 - 60):
            continue
        tx, tz = (b[0] - a[0]) / 2, (b[1] - a[1]) / 2
        PX.append(p[0]); PZ.append(p[1])
        for sg in (1, -1):
            QX.append(p[0] + sg * tz * w / 2 * 0.8); QZ.append(p[1] - sg * tx * w / 2 * 0.8)
PX, PZ, QX, QZ = map(np.array, (PX, PZ, QX, QZ))


def fino(x, z):
    v = np.array([L.terrain(x + a, z + b) for a, b in ((0, 0), (0.5, 0), (-0.5, 0), (0, 0.5), (0, -0.5))])
    return np.median(v, 0)


la, lb = fino(PX, PZ), fino(QX, QZ)
# el llano del delta queda fuera: tools/mapbuild/terrain.py sube toda la tierra a 2 m como mínimo (la playa y el mar)
# y allí la malla es un plano a 2,00 m sobre un terreno que mide de 1,2 a 1,9 m
ka, kb = la > 2.1, lb > 2.1
PX, PZ, la = PX[ka], PZ[ka], la[ka]; QX, QZ, lb = QX[kb], QZ[kb], lb[kb]
print('puntos: %d en el eje, %d en los bordes (al 80 %% del semiancho)' % (len(PX), len(QX)))
print('%-40s  eje: media |dif|   p95    p99   > 25 cm     bordes: media |dif|   p95    p99   > 25 cm' % 'terreno')
for d in sys.argv[1:]:
    m = json.load(open(os.path.join(d, 'terrain.json'))); n = m['near']
    H = np.frombuffer(gzip.open(os.path.join(d, 'height_near.bin.gz')).read(), '<u2').reshape(n['nz'], n['nx']).astype(np.float32) / m['scale'] - m['offset']
    g = lambda x, z: ndimage.map_coordinates(H, [(z - n['z0']) / n['step'], (x - n['x0']) / n['step']], order=1, mode='nearest')
    ea = np.abs(g(PX, PZ) - la); eb = np.abs(g(QX, QZ) - lb); ea = ea[np.isfinite(ea)]; eb = eb[np.isfinite(eb)]
    print('%-40s %14.3f m %6.2f %6.2f %7.1f %% %20.3f m %6.2f %6.2f %7.1f %%' % (d[-40:], ea.mean(), np.percentile(ea, 95), np.percentile(ea, 99), 100 * (ea > 0.25).mean(), eb.mean(), np.percentile(eb, 95), np.percentile(eb, 99), 100 * (eb > 0.25).mean()))
