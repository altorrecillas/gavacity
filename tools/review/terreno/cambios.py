"""Qué cambia entre dos terrenos: carpeta A y carpeta B, cada una con terrain.json y height_near.bin.gz (assets/map o
la salida del paso «terrain» de build_map.py). Reparte los nodos por zona (lidar / borde / mdt) y por tamaño del
cambio, y lista los sitios donde más cambia (agrupados en manchas), para mirarlos uno a uno.

  PYTHONPATH=tools/pylibs python3 tools/review/terreno/cambios.py <carpeta A> <carpeta B> [--umbral 1.5] [--lista 30]
"""
import sys, os, json, gzip, argparse
import numpy as np
from scipy import ndimage
ap = argparse.ArgumentParser(); ap.add_argument('a'); ap.add_argument('b')
ap.add_argument('--umbral', type=float, default=1.5); ap.add_argument('--lista', type=int, default=30)
A = ap.parse_args()


def carga(d):
    m = json.load(open(os.path.join(d, 'terrain.json'))); n = m['near']
    h = np.frombuffer(gzip.open(os.path.join(d, 'height_near.bin.gz')).read(), '<u2').reshape(n['nz'], n['nx']).astype(np.float32) / m['scale'] - m['offset']
    return h, n


ha, n = carga(A.a); hb, _ = carga(A.b); d = hb - ha
xs = n['x0'] + np.arange(n['nx']) * n['step']; zs = n['z0'] + np.arange(n['nz']) * n['step']
X, Z = np.meshgrid(xs, zs)
dist = np.minimum(np.minimum(X + 2500, 2500 - X), np.minimum(Z + 3000, 3000 - Z))
print('zona     nodos    sin cambio (< 5 cm)   5-25 cm   25 cm-1 m   1-2 m   > 2 m    media del cambio   máx')
for zn, m in (('lidar', dist >= 60), ('borde', (dist >= 0) & (dist < 60)), ('mdt', dist < 0)):
    v = np.abs(d[m]); t = v.size
    print('%-6s %8d %15.1f %% %11.1f %% %8.1f %% %6.2f %% %6.2f %% %14.3f m %7.2f' % (zn, t, 100 * (v < 0.05).mean(), 100 * ((v >= 0.05) & (v < 0.25)).mean(), 100 * ((v >= 0.25) & (v < 1)).mean(), 100 * ((v >= 1) & (v < 2)).mean(), 100 * (v >= 2).mean(), float(d[m].mean()), float(v.max())))
lab, k = ndimage.label(np.abs(d) > A.umbral)
# celdas retorcidas: |h00 − h10 − h01 + h11|, lo que le falta a la celda para ser plana. Un talud más estrecho que
# la malla (una explanada de carretera cortada en una ladera) da celdas así, y de lejos se ven como un damero de luz
tor = lambda H: np.abs(H[:-1, :-1] - H[1:, :-1] - H[:-1, 1:] + H[1:, 1:])
ta, tb = tor(ha), tor(hb); dc = dist[:-1, :-1]
print('\nceldas retorcidas (A → B):   más de 0,5 m        más de 1 m        más de 2 m')
for zn, m in (('lidar', dc >= 60), ('borde', (dc >= 0) & (dc < 60)), ('mdt', dc < 0)):
    print('%-6s %27s %17s %17s' % (zn, *('%d → %d' % (int((ta[m] > u).sum()), int((tb[m] > u).sum())) for u in (0.5, 1, 2))))
print('\nmanchas con más de %.1f m de cambio: %d · las mayores (centro x, z · nodos · cambio extremo · zona):' % (A.umbral, k))
if k:
    idx = np.arange(1, k + 1)
    tam = ndimage.sum(np.ones_like(d), lab, idx); mx = ndimage.maximum(d, lab, idx); mn = ndimage.minimum(d, lab, idx)
    cz, cx = np.array(ndimage.center_of_mass(np.abs(d), lab, idx)).T
    orden = np.argsort(-np.maximum(np.abs(mx), np.abs(mn)) * np.sqrt(tam))
    for i in orden[:A.lista]:
        x = n['x0'] + cx[i] * n['step']; z = n['z0'] + cz[i] * n['step']
        dd = min(x + 2500, 2500 - x, z + 3000, 3000 - z)
        print('  %8.0f %8.0f  %4d nodos  %+6.2f m  %s' % (x, z, tam[i], mx[i] if abs(mx[i]) > abs(mn[i]) else mn[i], 'mdt' if dd < 0 else ('borde' if dd < 60 else 'lidar')))
