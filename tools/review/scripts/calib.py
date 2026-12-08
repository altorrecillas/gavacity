"""Photometric calibration: game renders vs Street View captures over many poses.

usage (from tools/review): python3 scripts/calib.py <game dir> [mask dir=tour/mask] [--per-pose]
  game dir: tour.mjs renders (800x500 jpg); mask dir: the same poses rendered with EXTRA='&mask=sky' (sky magenta).
Masks: sky magenta, trees green (&mask=sky). Prints, as medians over the poses (SV vs game):
(note: 'trees' samples Street View under the GAME's tree mask, so where the trees do not line up it averages
 sky and facades too: biased bright / blue. For foliage colour use scripts/foliage_cmp.py, which classifies
 each image on its own; 2026-12-08, 1036 poses: SV 100,105,63 vs game 105,114,71, saturation 0.38 both.)
  - luminance percentiles p10 p25 p50 p75 p90 of the ground / buildings (no sky, no Maps UI)
  - sky colour (mean sRGB), its zenith band (top 15 % of the frame) and horizon band (lowest sky rows)
  - chroma (r/l, g/l, b/l) of the darkest 30 % (shade) and brightest 30 % (sun) of the ground / buildings
The Maps UI (search box, info card, buttons, minimap, footer) is masked out of both images."""
import sys, os, glob, json
sys.path.insert(0, 'pylibs')
import numpy as np
from PIL import Image

gdir = sys.argv[1]
mdir = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith('--') else 'tour/mask'
per = '--per-pose' in sys.argv
W, H = 800, 500
s = W / 1280.0
ui = np.zeros((H, W), bool)
for x0, y0, x1, y1 in [(10, 10, 415, 70), (15, 70, 340, 220), (1085, 5, 1275, 60), (15, 670, 248, 785),
                       (1215, 625, 1278, 755), (1140, 748, 1270, 785), (580, 750, 700, 785), (0, 783, 1280, 800)]:
    ui[int(y0 * s):int(y1 * s) + 1, int(x0 * s):int(x1 * s) + 1] = True
ids = sorted(os.path.basename(f)[:-4] for f in glob.glob(f'{gdir}/*.jpg'))
ids = [i for i in ids if os.path.exists(f'tour/sv/{i}.jpg') and os.path.exists(f'{mdir}/{i}.jpg')]

def load(p):
    return np.asarray(Image.open(p).convert('RGB').resize((W, H), Image.BILINEAR)).astype(np.float32)

def erode(m, k):
    out = m.copy()
    for dy in range(-k, k + 1, max(1, k // 2)):
        for dx in range(-k, k + 1, max(1, k // 2)):
            out &= np.roll(np.roll(m, dy, 0), dx, 1)
    return out

def stats(img, sky, ground):
    L = img @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    g = L[ground]
    p = np.percentile(g, [10, 25, 50, 75, 90]) if g.size > 500 else np.full(5, np.nan)
    rows = np.arange(H)[:, None].repeat(W, 1)
    out = {'pct': p}
    if sky.sum() > 800:
        out['sky'] = img[sky].mean(0)
        zen = sky & (rows < H * 0.15)
        out['zen'] = img[zen].mean(0) if zen.sum() > 200 else np.full(3, np.nan)
        # horizon band: the lowest 25 % of the sky rows in each column
        ys = np.where(sky.any(1))[0]
        lo = ys.max() - 0.25 * (ys.max() - ys.min())
        hor = sky & (rows > lo)
        out['hor'] = img[hor].mean(0) if hor.sum() > 200 else np.full(3, np.nan)
    else:
        out['sky'] = out['zen'] = out['hor'] = np.full(3, np.nan)
    lo_t, hi_t = np.percentile(g, [30, 70]) if g.size > 500 else (0, 0)
    for k, sel in (('shade', ground & (L <= lo_t)), ('sun', ground & (L >= hi_t))):
        px = img[sel]
        if len(px) > 300:
            l = px.mean(1, keepdims=True) + 1e-3
            out[k] = (px / l).mean(0)
        else:
            out[k] = np.full(3, np.nan)
    return out

rows_sv, rows_g = [], []
for i in ids:
    m = load(f'{mdir}/{i}.jpg')
    skym = (m[..., 0] > 190) & (m[..., 1] < 80) & (m[..., 2] > 190)
    treem = (m[..., 1] > 180) & (m[..., 0] < 90) & (m[..., 2] < 90)
    sky = erode(skym, 6) & ~ui
    ground = erode(~skym & ~treem, 6) & ~ui
    tree = erode(treem, 4) & ~ui
    sv, gm = load(f'tour/sv/{i}.jpg'), load(f'{gdir}/{i}.jpg')
    a, b = stats(sv, sky, ground), stats(gm, sky, ground)
    a['tree'] = sv[tree].mean(0) if tree.sum() > 400 else np.full(3, np.nan)
    b['tree'] = gm[tree].mean(0) if tree.sum() > 400 else np.full(3, np.nan)
    rows_sv.append(a); rows_g.append(b)
    if per:
        print(i, 'L50 sv %.0f game %.0f' % (a['pct'][2], b['pct'][2]), 'sky sv', np.round(a['sky']), 'game', np.round(b['sky']))

def med(rows, k):
    return np.nanmedian(np.array([r[k] for r in rows]), 0)

print(f'poses {len(ids)}  ({gdir})')
for k, lab in (('pct', 'lum p10 p25 p50 p75 p90'), ('sky', 'sky mean rgb'), ('zen', 'zenith rgb'), ('hor', 'horizon rgb'),
               ('tree', 'trees mean rgb'), ('shade', 'shade chroma'), ('sun', 'sun chroma')):
    fmt = (lambda v: ' '.join('%6.1f' % x for x in v)) if k in ('pct', 'sky', 'zen', 'hor', 'tree') else (lambda v: ' '.join('%6.3f' % x for x in v))
    print(f'{lab:24s} SV  {fmt(med(rows_sv, k))}   GAME {fmt(med(rows_g, k))}')
