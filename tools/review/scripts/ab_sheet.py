"""A/B sheets for render changes: one row per pose, columns = game render dirs given + the Street View capture.
usage (from tools/review): python3 scripts/ab_sheet.py <out.jpg> <id prefix or @list.json> <dirA> [dirB ...]
Each dir holds <pose id>.jpg (tour.mjs output). Labels are the dir names. Width per panel 640x400."""
import sys, os, glob, json
sys.path.insert(0, 'pylibs')
from PIL import Image, ImageDraw
out, sel, dirs = sys.argv[1], sys.argv[2], sys.argv[3:]
if sel.startswith('@'):
    ids = [p if isinstance(p, str) else p['id'] for p in json.load(open(sel[1:]))]
else:
    ids = sorted(os.path.basename(f)[:-4] for f in glob.glob(f'{dirs[0]}/{sel}*.jpg'))
ids = [i for i in ids if all(os.path.exists(f'{d}/{i}.jpg') for d in dirs)]
PW, PH = 640, 400
cols = dirs + ['tour/sv']
W = Image.new('RGB', (PW * len(cols), PH * len(ids)), (40, 40, 40)); d = ImageDraw.Draw(W)
for r, i in enumerate(ids):
    for c, dd in enumerate(cols):
        f = f'{dd}/{i}.jpg'
        if os.path.exists(f):
            W.paste(Image.open(f).convert('RGB').resize((PW, PH)), (PW * c, PH * r))
        lab = (i if c == 0 else '') + ('  ' if c == 0 else '') + os.path.basename(dd.rstrip('/'))
        d.rectangle([PW * c, PH * r, PW * c + 7 * len(lab) + 6, PH * r + 14], fill=(0, 0, 0)); d.text((PW * c + 3, PH * r + 1), lab, fill=(255, 255, 0))
W.save(out, quality=88)
print(out, len(ids), 'rows')
