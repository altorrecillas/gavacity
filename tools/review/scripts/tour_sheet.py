"""Side-by-side review sheets (game left, Street View right) for the tour poses of one street.
tour_sheet.py <id prefix, e.g. 079_carrer_de_sant_joan> [rows per sheet=3] -> tour/review/<prefix>_<k>.jpg"""
import sys, os, glob, json
sys.path.insert(0, 'pylibs')
from PIL import Image, ImageDraw
pre = sys.argv[1]; rows = int(sys.argv[2]) if len(sys.argv) > 2 else 3
ids = sorted(os.path.basename(f)[:-4] for f in glob.glob(f'tour/game/{pre}*.jpg') if os.path.exists(f'tour/sv/{os.path.basename(f)}'))
os.makedirs('tour/review', exist_ok=True)
outs = []
for k in range(0, len(ids), rows):
    grp = ids[k:k + rows]
    W = Image.new('RGB', (1600, 500 * len(grp))); d = ImageDraw.Draw(W)
    for j, i in enumerate(grp):
        a = Image.open(f'tour/game/{i}.jpg').convert('RGB').resize((800, 500)); b = Image.open(f'tour/sv/{i}.jpg').convert('RGB').resize((800, 500))
        W.paste(a, (0, 500 * j)); W.paste(b, (800, 500 * j))
        d.rectangle([0, 500 * j, 330, 500 * j + 16], fill=(0, 0, 0)); d.text((3, 500 * j + 2), i, fill=(255, 255, 0))
    o = f'tour/review/{pre}_{k // rows}.jpg'; W.save(o, quality=86); outs.append(o)
print('\n'.join(outs))
