"""Contact sheets of Catastro facade photos for annotation (6 per sheet), centre of Gavà first.
annot/sheets/s0000.jpg ... + annot/manifest.json [{sheet, refs:[...], hints:{ref: auto wall colour}}]"""
import sys, os, json, pickle, math, glob
sys.path.insert(0, 'pylibs')
from PIL import Image, ImageDraw, ImageFile
ImageFile.LOAD_TRUNCATED_IMAGES = True
F = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/'
C = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/'
recs = pickle.load(open(C + 'buildings_recs.pkl', 'rb')); lid = pickle.load(open(C + 'buildings_lidar.pkl', 'rb'))
pos = {}
for r, l in zip(recs, lid):
    ref = str(l[0])[:14]
    if ref not in pos:
        c = r[0].centroid; pos[ref] = (c.x, c.y)
feat = json.load(open(F + 'features.json'))
done = set()
for f in glob.glob(F + 'sheets/*.jsonl'):
    for l in open(f):
        try: done.add(json.loads(l)['ref'][:14])
        except Exception: pass
refs = [os.path.basename(p)[:-4] for p in glob.glob(F + '*.jpg')]
refs = [r for r in refs if r in pos and r not in done]
cx, cz = -1335.8, -1674.8
refs.sort(key=lambda r: math.hypot(pos[r][0] - cx, pos[r][1] - cz))
os.makedirs('annot/sheets', exist_ok=True)
man = []
TW, TH, COLS = 560, 420, 3
for k in range(0, len(refs), 6):
    grp = refs[k:k + 6]
    W = Image.new('RGB', (COLS * TW, 2 * TH), 'white'); d = ImageDraw.Draw(W)
    hints = {}
    for j, r in enumerate(grp):
        try:
            im = Image.open(F + r + '.jpg').convert('RGB'); im.thumbnail((TW, TH))
            W.paste(im, ((j % COLS) * TW + (TW - im.width) // 2, (j // COLS) * TH))
        except Exception:
            pass
        fe = feat.get(r)
        hints[r] = '#%02X%02X%02X%s' % (fe[0], fe[1], fe[2], ' brick' if fe[3] & 2 else '') if fe else ''
        d.rectangle([(j % COLS) * TW, (j // COLS) * TH, (j % COLS) * TW + 175, (j // COLS) * TH + 15], fill=(0, 0, 0))
        d.text(((j % COLS) * TW + 3, (j // COLS) * TH + 2), f'{j + 1}: {r}', fill=(255, 255, 0))
    name = 's%04d' % (k // 6)
    W.save(f'annot/sheets/{name}.jpg', quality=86)
    man.append({'sheet': name, 'refs': grp, 'hints': hints})
json.dump(man, open('annot/manifest.json', 'w'))
print('photos', len(refs), 'sheets', len(man))
