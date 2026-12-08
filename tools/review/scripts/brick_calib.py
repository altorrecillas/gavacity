import sys, os, json, glob
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
from PIL import Image, ImageDraw
import fachadas_analyse as FA
F = json.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/features.json'))
cand = [r for r, v in F.items() if v[3] & 2]
print('brick candidates', len(cand))
res = []
for r in cand[:400]:
    p = f'/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/{r}.jpg'
    v = FA.analyse(p)
    if v and v[6] is not None: res.append((v[6], v[7], r))
res.sort()
import numpy as np
vals = np.array([x[0] for x in res]); print('vy pct', np.percentile(vals, [5, 25, 50, 75, 95]).round(2))
# sheet: 32 samples spread over the range, crop 200x200 centre of ROI at 640 width
pick = [res[int(i)] for i in np.linspace(0, len(res) - 1, 32)]
S = Image.new('RGB', (8 * 200, 4 * 220), (0, 0, 0)); d = ImageDraw.Draw(S)
for k, (vy, ratio, r) in enumerate(pick):
    im = Image.open(f'/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/{r}.jpg').convert('RGB')
    im = im.resize((640, int(im.height * 640 / im.width)))
    cx, cy = 320, int(im.height * 0.42)
    c = im.crop((cx - 100, cy - 100, cx + 100, cy + 100))
    S.paste(c, ((k % 8) * 200, (k // 8) * 220))
    d.text(((k % 8) * 200 + 4, (k // 8) * 220 + 202), f'{vy:.2f} {ratio:.2f}', fill=(255, 255, 0))
S.save('brick_calib.jpg', quality=85)
