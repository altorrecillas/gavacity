# Compara las fotos de dos salidas de mide.mjs:  python3 compara.py <antes> <despues> [ruido]  [--hoja hoja.png]
# Por pose: diferencia media y máxima (0-255), píxeles que cambian más de 8 y más de 32, y la diferencia de tono medio
# con signo. Con una tercera carpeta (otra pasada de la versión de antes) da al lado el ruido de la propia medida.
# --hoja junta antes | después | diferencia ×8 de cada pose.
import sys, os
import numpy as np
from PIL import Image
args = [a for a in sys.argv[1:] if not a.startswith('--')]
hoja = sys.argv[sys.argv.index('--hoja') + 1] if '--hoja' in sys.argv else None
if hoja: args.remove(hoja)
A, B = args[0], args[1]; R = args[2] if len(args) > 2 else None
def lee(d, f): return np.asarray(Image.open(os.path.join(d, f)).convert('RGB')).astype(np.int16)
def mide(a, b):
    d = np.abs(a - b).max(axis=2)
    return d.mean(), d.max(), (d > 8).mean() * 100, (d > 32).mean() * 100, (b - a).mean()
filas = []; tiras = []
for f in sorted(os.listdir(A)):
    if not f.endswith('.png') or not os.path.exists(os.path.join(B, f)): continue
    a, b = lee(A, f), lee(B, f)
    if a.shape != b.shape: print(f, 'tamaños distintos', a.shape, b.shape); continue
    m = mide(a, b); filas.append(m)
    s = f'{f[:-4]:20s} media {m[0]:6.3f}  máx {m[1]:3d}  >8: {m[2]:6.3f} %  >32: {m[3]:6.3f} %  tono {m[4]:+.3f}'
    if R and os.path.exists(os.path.join(R, f)):
        r = mide(a, lee(R, f)); s += f'   | ruido media {r[0]:.3f} >8: {r[2]:.3f} % >32: {r[3]:.3f} %'
    print(s)
    if hoja:
        d = np.clip(np.abs(a - b) * 8, 0, 255)
        t = np.concatenate([a, b, d], axis=1).astype(np.uint8)
        im = Image.fromarray(t); tiras.append(im.resize((1920, round(1920 * im.height / im.width)), Image.LANCZOS))
if filas:
    m = np.mean(np.array(filas, dtype=float), axis=0); print(f'MEDIA media {m[0]:.3f}  >8: {m[2]:.3f} %  >32: {m[3]:.3f} %  tono {m[4]:+.3f}')
if hoja and tiras:
    H = sum(t.height for t in tiras); o = Image.new('RGB', (1920, H)); y = 0
    for t in tiras: o.paste(t, (0, y)); y += t.height
    o.save(hoja); print(hoja, o.size)
