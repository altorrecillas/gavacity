import sys, json, glob, os, random
sys.path.insert(0, 'pylibs')
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFile
ImageFile.LOAD_TRUNCATED_IMAGES = True
def vstruct(path):
    im = Image.open(path).convert('L')
    im = im.resize((480, int(im.height * 480 / im.width)), Image.BILINEAR).filter(ImageFilter.GaussianBlur(1.0))
    a = np.asarray(im).astype(np.float32)
    H, W = a.shape
    roi = a[int(0.08 * H):int(0.75 * H), int(0.1 * W):int(0.9 * W)]
    gx = np.abs(roi[:, 2:] - roi[:, :-2])
    e = gx > 14
    # longest vertical run per column (allowing 1-pixel horizontal wobble)
    e = e[:, 1:-1] | e[:, :-2] | e[:, 2:]
    h = e.shape[0]
    run = np.zeros(e.shape[1]); cur = np.zeros(e.shape[1])
    for r in range(h):
        cur = np.where(e[r], cur + 1, 0); run = np.maximum(run, cur)
    return float(np.percentile(run, 97) / h)
F = json.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/features.json'))
refs = list(F); random.seed(3); sample = random.sample(refs, 120) + ['6128301DF1762G']
res = sorted((vstruct(f'/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/{r}.jpg'), r) for r in sample)
print('field', [x for x in res if x[1] == '6128301DF1762G'])
print('pct', np.percentile([x[0] for x in res], [5, 10, 25, 50, 75]).round(3))
pick = res[:24]
S = Image.new('RGB', (6 * 200, 4 * 170)); d = ImageDraw.Draw(S)
for k, (v, r) in enumerate(pick):
    t = Image.open(f'/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/{r}.jpg').convert('RGB'); t.thumbnail((200, 150))
    S.paste(t, ((k % 6) * 200, (k // 6) * 170)); d.text(((k % 6) * 200 + 3, (k // 6) * 170 + 152), '%.3f %s' % (v, r[:7]), fill=(255, 255, 0))
S.save('vstruct_low.jpg', quality=85)
