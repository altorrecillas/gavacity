"""Offline fit of the photographic grade (src/render/grade.js) on already rendered poses.

usage (from tools/review): PYTHONPATH=../pylibs python3 scripts/gradefit.py <game dir> [mask dir=tour/mask3] [--grid SPEC] [--ae]
  --grid 'toe=0.4,0.5;toeEnd=0.4;shoulder=0,0.5;shStart=0.3;K=1;sat=1;sh=1/1/1,1.03/1/0.97;hi=1/1/1;ex=1': every
    combination (missing keys stay identity); renders should be ungraded (&grade=contrast:1,sat:1,sh:1/1/1,hi:1/1/1)
  --ae: emulate the auto exposure re-metering the graded image (per pose, gain until the log-average is restored)
The renders are decoded to display-linear, the grade (contrast around a pivot on luminance, saturation, shadow /
highlight balance) is applied exactly as the shader does, and the same medians as calib.py (luminance percentiles of
ground / buildings, shade and sun chroma) are compared with Street View over a grid of parameters. By default the auto exposure
reacting to the new curve is not emulated: confirm the best
ones with real renders (scripts/lightsweep.py ... '&grade=...'); --ae approximates that reaction."""
import sys, os, glob, itertools
sys.path.insert(0, 'pylibs')
import numpy as np
from PIL import Image

gdir = sys.argv[1]
mdir = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith('--') else 'tour/mask3'
W, H = 400, 250   # half the calib resolution: percentiles barely move, 4x faster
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

to_lin = lambda c: np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
to_srgb = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.maximum(c, 0), 1 / 2.4) - 0.055)
Y = np.array([0.2126, 0.7152, 0.0722], np.float32)

def stats(img, ground):
    px = img[ground]
    L = px @ Y
    p = np.percentile(L, [10, 25, 50, 75, 90])
    lo, hi = np.percentile(L, [30, 70])
    out = [p]
    for sel in (L <= lo, L >= hi):
        q = px[sel]
        out.append((q / (q.mean(1, keepdims=True) + 1e-3)).mean(0))
    return out

sv_rows, game = [], []
for i in ids:
    m = load(f'{mdir}/{i}.jpg')
    skym = (m[..., 0] > 190) & (m[..., 1] < 80) & (m[..., 2] > 190)
    treem = (m[..., 1] > 180) & (m[..., 0] < 90) & (m[..., 2] < 90)
    ground = erode(~skym & ~treem, 3) & ~ui
    if ground.sum() < 300: continue
    sv_rows.append(stats(load(f'tour/sv/{i}.jpg'), ground))
    game.append(to_lin(load(f'{gdir}/{i}.jpg')[ground] / 255.0))   # display-linear pixels of the ground only
SV = [np.median(np.array([r[k] for r in sv_rows]), 0) for k in range(3)]

def curve(l, K=1.0, P=0.2, toe=0.0, toeEnd=0.4, shoulder=0.0, shStart=0.3):
    """the luminance curve of src/render/grade.js (same order and formulas)"""
    lc = np.where(l < P, P * (l / P) ** K, 1 - (1 - P) * (np.maximum(1 - l, 0) / (1 - P)) ** K)
    u = 1 - lc / toeEnd
    lc = np.where(lc < toeEnd, lc - toe * lc * u * u, lc)
    v = (lc - shStart) / (1 - shStart)
    lc = np.where(lc > shStart, lc - shoulder * (1 - lc) * v * v, lc)
    return np.maximum(lc, 1e-5)

def grade(c, sat=1.0, sh=(1, 1, 1), hi=(1, 1, 1), ex=1.0, **cv):
    c = np.clip(c * ex, 0, 1)   # rough stand-in for an exposure change (display-linear gain)
    l = np.maximum(c @ Y, 1e-5)[:, None]
    lc = curve(l, **cv)
    c = c * (lc / l)
    c = lc + (c - lc) * sat
    w_s, w_h = (1 - lc) ** 2, lc ** 2
    c = c * (1 + (np.array(sh) - 1) * w_s) * (1 + (np.array(hi) - 1) * w_h)
    return np.clip(c, 0, 1)

AE = '--ae' in sys.argv
logavg = lambda c: np.exp(np.log(c @ Y + 1e-3).mean())

def evaluate(**g):
    rows = []
    for px in game:
        if AE:   # the auto exposure meters the graded frame: re-expose until its log-average is back where it was
            target, e = logavg(px), g.get('ex', 1.0)
            for _ in range(4):
                e *= (target / logavg(grade(px, **{**g, 'ex': e}))) ** 0.9
            out = grade(px, **{**g, 'ex': e})
        else:
            out = grade(px, **g)
        out = to_srgb(out) * 255
        L = out @ Y
        p = np.percentile(L, [10, 25, 50, 75, 90])
        lo, hi = np.percentile(L, [30, 70])
        r = [p]
        for sel in (L <= lo, L >= hi):
            q = out[sel]
            r.append((q / (q.mean(1, keepdims=True) + 1e-3)).mean(0))
        rows.append(r)
    G = [np.median(np.array([r[k] for r in rows]), 0) for k in range(3)]
    dl = np.abs(G[0] - SV[0]).mean()
    dc = (np.abs(G[1] - SV[1]).sum() + np.abs(G[2] - SV[2]).sum()) * 100   # chroma in hundredths
    return dl, dc, G

print(f'poses {len(game)}  SV lum {np.round(SV[0], 1)} shade {np.round(SV[1], 3)} sun {np.round(SV[2], 3)}  (AE emulated: {AE})')
dl, dc, G = evaluate()
print(f'identity  |dlum| {dl:.2f} |dchroma| {dc:.2f}  lum {np.round(G[0], 1)} shade {np.round(G[1], 3)} sun {np.round(G[2], 3)}')
# --grid 'toe=0.4,0.5;toeEnd=0.4;shoulder=0,0.5;sat=1;sh=1/1/1,1.03/1/0.97' : every combination (missing keys: identity)
KEYS = ('K', 'P', 'toe', 'toeEnd', 'shoulder', 'shStart', 'sat', 'sh', 'hi', 'ex')
spec = dict(kv.split('=') for kv in (sys.argv[sys.argv.index('--grid') + 1] if '--grid' in sys.argv else
                                     'toe=0.3,0.45,0.6;toeEnd=0.35,0.45;shoulder=0,0.4,0.8;shStart=0.3').split(';'))
vals = lambda v: [tuple(map(float, x.split('/'))) if '/' in x else float(x) for x in v.split(',')]
names = [k for k in KEYS if k in spec]
res = []
for combo in itertools.product(*(vals(spec[k]) for k in names)):
    g = dict(zip(names, combo))
    dl, dc, G = evaluate(**g)
    res.append((dl + 0.5 * dc, dl, dc, g, G))
res.sort(key=lambda r: r[0])
for sc, dl, dc, g, G in res[:12]:
    print(f'{sc:6.2f} |dlum| {dl:5.2f} |dchroma| {dc:5.2f}  {g}  lum {np.round(G[0], 1)} shade {np.round(G[1], 3)} sun {np.round(G[2], 3)}', flush=True)
