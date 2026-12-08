import os, sys
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
import numpy as np
from PIL import Image
import ortho as orthomod
ort = orthomod.Ortho('raw')
cx, cz, rad = -1240, -1400, 40
i0, j0 = int(cx - rad - ort.fx0), int(cz - rad - ort.fz0)
c = ort.fine[j0:j0 + 2 * rad, i0:i0 + 2 * rad].astype(np.float32)
r, g, b = c[..., 0], c[..., 1], c[..., 2]
exg = 2 * g - r - b
lum = 0.299 * r + 0.587 * g + 0.114 * b
# print a coarse table along the north strip (sheet y 370-400 px /10 → rows 37-40)
for row in range(34, 44):
    print(row, ' '.join(f'{int(exg[row, k]):4d}' for k in range(8, 50, 3)))
print('lum')
for row in range(34, 44):
    print(row, ' '.join(f'{int(lum[row, k]):4d}' for k in range(8, 50, 3)))
vis = np.clip((exg + 10) * 6, 0, 255).astype(np.uint8)
Image.fromarray(vis).resize((640, 640), Image.NEAREST).save('exg_santpere.png')
Image.fromarray(c.astype(np.uint8)).resize((640, 640), Image.NEAREST).save('rgb_santpere.png')
