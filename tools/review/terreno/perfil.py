"""Perfil del suelo a lo largo de una línea, en uno o varios terrenos: altura y pendiente cada 5 m, y cuánto cambia la
pendiente de un tramo al siguiente. Para mirar un sitio concreto (un badén, un cambio de rasante) antes y después.

  PYTHONPATH=tools/pylibs python3 tools/review/terreno/perfil.py x0,z0 x1,z1 [x2,z2 ...] --alturas <carpeta> [<carpeta> ...] [--paso 5]
  PYTHONPATH=tools/pylibs python3 tools/review/terreno/perfil.py --pista <pista.json de Gava Circuit> --de 560 --a 620 --alturas ...

La línea es una polilínea por los puntos dados, o el eje de una pista de Gava Circuit entre dos índices.
"""
import sys, os, json, gzip, argparse
import numpy as np
from scipy import ndimage
ap = argparse.ArgumentParser(); ap.add_argument('puntos', nargs='*'); ap.add_argument('--alturas', nargs='+', required=True)
ap.add_argument('--paso', type=float, default=5.0); ap.add_argument('--pista'); ap.add_argument('--de', type=int, default=0); ap.add_argument('--a', type=int, default=-1)
ap.add_argument('--resumen', action='store_true', help='solo el resumen, sin la tabla')
A = ap.parse_args()
if A.pista:
    d = json.load(open(A.pista)); eje = d.get('eje') or d.get('linea') or d.get('puntos')
    if eje is None:
        sys.exit('no encuentro el eje en la pista: claves ' + ', '.join(d.keys()))
    if isinstance(eje[0], (int, float)):            # lista plana: x, z, semiancho a la izquierda, semiancho a la derecha
        eje = np.array(eje, float).reshape(-1, 4)[:, :2]
    P = np.array([(p[0], p[1]) if not isinstance(p, dict) else (p['x'], p['z']) for p in eje], float)[A.de:(A.a if A.a > 0 else None)]
else:
    P = np.array([[float(v) for v in s.split(',')] for s in A.puntos])
seg = np.hypot(*np.diff(P, axis=0).T); acc = np.concatenate([[0], np.cumsum(seg)])
s = np.arange(0, acc[-1] + 1e-6, A.paso); x = np.interp(s, acc, P[:, 0]); z = np.interp(s, acc, P[:, 1])
H = []
for d in A.alturas:
    m = json.load(open(os.path.join(d, 'terrain.json'))); n = m['near']
    g = np.frombuffer(gzip.open(os.path.join(d, 'height_near.bin.gz')).read(), '<u2').reshape(n['nz'], n['nx']).astype(np.float32) / m['scale'] - m['offset']
    H.append(ndimage.map_coordinates(g, [(z - n['z0']) / n['step'], (x - n['x0']) / n['step']], order=1, mode='nearest'))
P_ = [np.diff(h) / A.paso * 100 for h in H]
if not A.resumen:
    print('   m        x        z   ' + '   '.join('altura  pend %' for _ in H))
    for i in range(len(s)):
        print('%4.0f %8.1f %8.1f   ' % (s[i], x[i], z[i]) + '   '.join('%6.2f %6s' % (h[i], ('%+.1f' % p[i]) if i < len(p) else '') for h, p in zip(H, P_)))
print('\n%-44s pendiente: mín   máx   · cambio entre tramos seguidos: medio   máx   · tramos con cambio > 4 puntos' % 'terreno')
for d, p in zip(A.alturas, P_):
    c = np.abs(np.diff(p))
    print('%-44s %14.1f %5.1f %38.1f %5.1f %22d de %d' % (d[-44:], p.min(), p.max(), c.mean(), c.max(), int((c > 4).sum()), len(c)))
