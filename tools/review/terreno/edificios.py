"""Qué cambia en los edificios entre dos construcciones del mapa: carpeta A y carpeta B con buildings.bin.gz.
Los edificios guardan la altura del terreno a su pie (base y cota de referencia); al cambiar el terreno deben moverse
con él y nada más: mismo número, misma planta, misma altura de fachada.

  PYTHONPATH=tools/pylibs python3 tools/review/terreno/edificios.py <carpeta A> <carpeta B> [--lista 20]
"""
import sys, os, argparse
RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
sys.path.insert(0, os.path.join(RAIZ, 'tools', 'mapbuild'))
import numpy as np
import pack
ap = argparse.ArgumentParser(); ap.add_argument('a'); ap.add_argument('b'); ap.add_argument('--lista', type=int, default=20)
A = ap.parse_args()
a = pack.load(os.path.join(A.a, 'buildings.bin.gz')); b = pack.load(os.path.join(A.b, 'buildings.bin.gz'))
fa = a['arrays']['pf'].reshape(-1, 10); fb = b['arrays']['pf'].reshape(-1, 10)        # ax, az, base, top, ang, L, W, ridge, gref, height
print('edificios: %d → %d' % (len(fa), len(fb)))
if len(fa) != len(fb):
    sys.exit('distinto número de edificios: no se pueden comparar uno a uno')
print('misma posición: %s · misma altura de fachada (±1 cm): %.2f %% · mismos vértices: %s' % (
    bool(np.allclose(fa[:, :2], fb[:, :2], atol=0.01)), 100 * (np.abs(fa[:, 9] - fb[:, 9]) < 0.01).mean(),
    a['arrays']['verts'].shape == b['arrays']['verts'].shape and bool(np.allclose(a['arrays']['verts'], b['arrays']['verts'], atol=0.01))))
d = fb[:, 8] - fa[:, 8]; x, z = fa[:, 0], fa[:, 1]
dist = np.minimum(np.minimum(x + 2500, 2500 - x), np.minimum(z + 3000, 3000 - z))
print('cota del terreno al pie (B − A):')
print('zona     edificios   sin cambio (< 5 cm)   5-25 cm   25-50 cm   0,5-1 m   > 1 m    media     máx')
for zn, m in (('lidar', dist >= 60), ('borde', (dist >= 0) & (dist < 60)), ('mdt', dist < 0)):
    v = np.abs(d[m])
    if not v.size: continue
    print('%-6s %10d %15.1f %% %10.1f %% %8.1f %% %8.2f %% %6.2f %% %+7.3f %7.2f' % (zn, v.size, 100 * (v < 0.05).mean(), 100 * ((v >= 0.05) & (v < 0.25)).mean(), 100 * ((v >= 0.25) & (v < 0.5)).mean(), 100 * ((v >= 0.5) & (v < 1)).mean(), 100 * (v >= 1).mean(), float(d[m].mean()), float(v.max())))
print('\nlos que más cambian (x, z · antes → ahora):')
for i in np.argsort(-np.abs(d))[:A.lista]:
    print('  %8.1f %8.1f  %7.2f → %7.2f  (%+.2f m)  %s' % (x[i], z[i], fa[i, 8], fb[i, 8], d[i], 'mdt' if dist[i] < 0 else ('borde' if dist[i] < 60 else 'lidar')))
