"""Textures of the hand-modelled landmarks (src/world/landmarks/): drawn here, once, so they look the same on every
device (the sign lettering needs a fixed font). Modelled after Street View photos, which are not copied into them.
usage: python3 tools/mapbuild/landmark_tex.py [outdir=assets/landmarks]"""
import os, sys, math, subprocess
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = sys.argv[1] if len(sys.argv) > 1 else 'assets/landmarks'
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(7)


def font(fam, size):
    p = subprocess.run(['fc-match', '-f', '%{file}', fam], capture_output=True, text=True).stdout
    return ImageFont.truetype(p, size)


def noise(w, h, scale, octaves=4, seed=0):
    r = np.random.default_rng(seed); acc = np.zeros((h, w)); amp = 1.0; tot = 0
    for o in range(octaves):
        sw, sh = max(2, int(w / scale * 2 ** o)), max(2, int(h / scale * 2 ** o))
        n = Image.fromarray((r.random((sh, sw)) * 255).astype(np.uint8)).resize((w, h), Image.BICUBIC)
        acc += np.asarray(n, np.float32) / 255 * amp; tot += amp; amp *= 0.5
    return acc / tot


def normal_from_height(hgt, strength):
    gx = np.zeros_like(hgt); gy = np.zeros_like(hgt)
    gx[:, 1:-1] = (hgt[:, 2:] - hgt[:, :-2]) / 2; gy[1:-1, :] = (hgt[2:, :] - hgt[:-2, :]) / 2
    nx, ny, nz = -gx * strength, gy * strength, np.ones_like(hgt)
    l = np.sqrt(nx * nx + ny * ny + nz * nz)
    return Image.fromarray(np.stack([(nx / l * 0.5 + 0.5), (ny / l * 0.5 + 0.5), (nz / l * 0.5 + 0.5)], -1).__mul__(255).astype(np.uint8))


def save(im, name, **kw):
    p = os.path.join(OUT, name); im.save(p, **kw); print(name, im.size, os.path.getsize(p))


# --- Woodpecker's sign: 4.88 x 0.69 m painted board, dark green, light inset line, cream serif capitals ---
W, H = 2048, 290
grn = np.array([30, 50, 42], np.float32)
n1 = noise(W, H, 60, seed=1)[..., None]; n2 = noise(W, H, 8, seed=2)[..., None]
img = grn * (0.86 + 0.22 * n1 + 0.08 * n2)
# weathering: faint vertical drip streaks and a lighter, sun-faded top edge
streak = np.asarray(Image.fromarray((rng.random((1, W)) * 255).astype(np.uint8)).resize((W, H), Image.BILINEAR), np.float32)[..., None] / 255
img *= 0.95 + 0.08 * streak
img[: 14] *= 1.12
base = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))
mask = Image.new('L', (W, H), 0); dm = ImageDraw.Draw(mask)
ins = 26   # inset line: ~3.5 % from the ends, painted 3 px wide
dm.rectangle([ins, ins * 0.75, W - 1 - ins, H - 1 - ins * 0.75], outline=110, width=4)
# lettering: cap height ~48 % of the board, wide tracking, from 10.7 % to 88.8 % of the width, apostrophe high
f = font('Liberation Serif:style=Regular', 178)
txt = "WOODPECKER"
track = 22
widths = [f.getlength(c) for c in txt]
total = sum(widths) + track * (len(txt) - 1)
sW = f.getlength('S'); apW = 34
span = total + 46 + apW + 46 + sW
x = W * 0.107 + (W * (0.888 - 0.107) - span) / 2
asc, desc = f.getmetrics()
bb = f.getbbox('W')
capH = bb[3] - bb[1]
y = (H - capH) / 2 - bb[1] + 6
for c, cw in zip(txt, widths):
    dm.text((x, y), c, font=f, fill=255); x += cw + track
x += 46
dm.text((x, y - 6), "'", font=font('Liberation Serif:style=Regular', 150), fill=255)
x += apW + 46
dm.text((x, y), 'S', font=f, fill=255)
m = np.asarray(mask, np.float32)[..., None] / 255
cream = np.array([226, 219, 196], np.float32) * (0.93 + 0.1 * n2)
letters = (m > 0.6).astype(np.float32)
alb = np.asarray(base, np.float32) * (1 - m) + cream * m
# chipped paint on the letters (a few darker specks)
chips = (noise(W, H, 3, 2, seed=5) > 0.83).astype(np.float32)[..., None] * letters * 0.25
alb *= 1 - chips
save(Image.fromarray(np.clip(alb, 0, 255).astype(np.uint8)), 'woodpeckers_sign.webp', quality=92)
hgt = np.asarray(mask.filter(ImageFilter.GaussianBlur(1.6)), np.float32) / 255 * 3.0
save(normal_from_height(hgt, 2.2), 'woodpeckers_sign_n.webp', quality=90)

# --- varnished honey wood (frames, door): straight grain along v, 256 x 1024, tiles along the grain ---
W, H = 256, 1024
def streaks(cols, rows, seed):
    r = np.random.default_rng(seed)
    a = r.random((rows, cols)); a = np.concatenate([a, a[:1]], 0)            # wraps along v
    im_ = Image.fromarray((a * 255).astype(np.uint8)).resize((W, H + H // rows), Image.BICUBIC)
    return np.asarray(im_, np.float32)[:H] / 255
g = 0.55 * streaks(96, 6, 11) + 0.3 * streaks(160, 12, 12) + 0.15 * streaks(48, 3, 13)
lines = np.clip((streaks(64, 4, 14) - 0.62) * 5, 0, 1)                         # darker late-wood lines
honey = np.array([150, 92, 42], np.float32)
wood = honey * (0.84 + 0.28 * g[..., None]) * (1 - 0.22 * lines[..., None])
wood *= 0.95 + 0.08 * noise(W, H, 2, 1, seed=15)[..., None]                     # pores
save(Image.fromarray(np.clip(wood, 0, 255).astype(np.uint8)), 'wood_honey.webp', quality=90)

# --- bar interior, back wall 5.1 x 2.9 m: wainscot, back bar with bottles and mirror, counter, pictures ---
W, H = 1024, 576
im = Image.new('RGB', (W, H)); d = ImageDraw.Draw(im)
pm = W / 5.1
def Y(m): return H - m * pm * (H / W) * (W / H) * (H / (2.9 * pm))   # metres up from the floor -> px
def Yp(m): return H - m / 2.9 * H
def Xp(m): return m / 5.1 * W
wall = noise(W, H, 50, 3, seed=21)
for yy in range(H):
    pass
arr = np.array([196, 170, 128], np.float32) * (0.85 + 0.2 * wall[..., None])     # warm painted wall
im = Image.fromarray(arr.astype(np.uint8)); d = ImageDraw.Draw(im)
d.rectangle([0, Yp(1.05), W, H], fill=(104, 64, 34))                                 # wood wainscot
for k in range(0, W, 38):
    d.line([k, Yp(1.05), k, H], fill=(84, 50, 26), width=2)
d.rectangle([0, Yp(1.08), W, Yp(1.02)], fill=(70, 42, 22))
# back bar (right 62 %): mirror, three shelves of bottles, glow strip
bx0 = Xp(1.95)
d.rectangle([bx0, Yp(2.45), W, Yp(1.05)], fill=(58, 40, 30))
d.rectangle([bx0 + 10, Yp(2.38), W - 10, Yp(1.2)], fill=(82, 78, 72))              # mirror
cols = [(40, 90, 40), (120, 60, 20), (170, 140, 60), (30, 30, 60), (150, 30, 30), (210, 200, 170), (60, 110, 120), (90, 50, 20)]
for sh in (1.32, 1.68, 2.04):
    d.rectangle([bx0 + 6, Yp(sh), W - 6, Yp(sh) + 5], fill=(214, 180, 120))          # lit shelf edge
    xx = bx0 + 12
    while xx < W - 20:
        bw = int(rng.integers(9, 16)); bh = int(rng.integers(34, 58)); c = cols[int(rng.integers(len(cols)))]
        d.rectangle([xx, Yp(sh) - bh, xx + bw, Yp(sh)], fill=c)
        d.rectangle([xx + bw * 0.35, Yp(sh) - bh - 12, xx + bw * 0.65, Yp(sh) - bh], fill=c)
        d.line([xx + 2, Yp(sh) - bh + 4, xx + 2, Yp(sh) - 6], fill=tuple(min(255, v + 90) for v in c), width=2)
        xx += bw + int(rng.integers(3, 8))
d.rectangle([bx0, Yp(2.6), W, Yp(2.45)], fill=(60, 36, 20))                          # cornice
# left: framed pictures, a TV high up, a dartboard
for (cx, cy, w_, h_) in ((0.35, 1.75, 0.5, 0.38), (0.95, 1.6, 0.36, 0.46), (1.45, 1.8, 0.3, 0.3)):
    d.rectangle([Xp(cx - w_ / 2), Yp(cy + h_ / 2), Xp(cx + w_ / 2), Yp(cy - h_ / 2)], fill=(40, 28, 20))
    d.rectangle([Xp(cx - w_ / 2) + 5, Yp(cy + h_ / 2) + 5, Xp(cx + w_ / 2) - 5, Yp(cy - h_ / 2) - 5],
                fill=tuple(int(v) for v in rng.integers(60, 190, 3)))
d.rectangle([Xp(0.55), Yp(2.62), Xp(1.45), Yp(2.12)], fill=(12, 12, 14))               # TV
d.rectangle([Xp(0.58), Yp(2.59), Xp(1.42), Yp(2.15)], fill=(40, 90, 70))               # pitch on the screen
im = im.filter(ImageFilter.GaussianBlur(0.7))
save(im, 'bar_interior.webp', quality=88)

# --- furniture card at mid depth (RGBA): bar counter on the right, bistro tables and chairs on the left ---
card = Image.new('RGBA', (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(card)
d.rectangle([Xp(2.4), Yp(1.12), W, H], fill=(92, 56, 28, 255))                     # counter front
d.rectangle([Xp(2.35), Yp(1.16), W, Yp(1.08)], fill=(54, 32, 18, 255))              # counter top
for k in range(int(Xp(2.4)), W, 46):
    d.line([k, Yp(1.08), k, H], fill=(76, 44, 22, 255), width=3)
for tx in (0.5, 1.5):
    d.ellipse([Xp(tx - 0.33), Yp(0.78), Xp(tx + 0.33), Yp(0.7)], fill=(150, 140, 125, 255))    # marble top
    d.rectangle([Xp(tx - 0.025), Yp(0.72), Xp(tx + 0.025), Yp(0.02)], fill=(25, 25, 25, 255))
    d.rectangle([Xp(tx - 0.2), Yp(0.03), Xp(tx + 0.2), H], fill=(25, 25, 25, 255))
    for sx in (-0.45, 0.45):                                                                 # chairs
        cx = tx + sx
        d.rectangle([Xp(cx - 0.2), Yp(0.47), Xp(cx + 0.2), Yp(0.43)], fill=(60, 40, 24, 255))
        d.line([Xp(cx - 0.18), Yp(0.45), Xp(cx - 0.18), H], fill=(30, 22, 16, 255), width=3)
        d.line([Xp(cx + 0.18), Yp(0.45), Xp(cx + 0.18), H], fill=(30, 22, 16, 255), width=3)
        bk = cx + (0.18 if sx > 0 else -0.18)
        d.line([Xp(bk), Yp(0.45), Xp(bk), Yp(0.92)], fill=(30, 22, 16, 255), width=4)
for bx in (2.75, 3.35, 3.95, 4.55):                                                        # bar stools
    d.ellipse([Xp(bx - 0.17), Yp(0.8), Xp(bx + 0.17), Yp(0.74)], fill=(30, 20, 14, 255))
    d.line([Xp(bx), Yp(0.76), Xp(bx), H], fill=(120, 120, 120, 255), width=3)
save(card, 'bar_card.webp', lossless=True)

# --- chalkboard menu and posters (stuck inside the glass) ---
cb = Image.new('RGB', (512, 256), (22, 24, 22)); d = ImageDraw.Draw(cb)
cbn = noise(512, 256, 20, 3, seed=31)
cb = Image.fromarray((np.asarray(cb, np.float32) * (0.85 + 0.35 * cbn[..., None])).astype(np.uint8)); d = ImageDraw.Draw(cb)
fh = font('DejaVu Sans:style=Bold', 34); fs = font('DejaVu Sans:style=Book', 18)
d.text((150, 14), 'MENÚ DEL DÍA', font=fh, fill=(228, 228, 220))
for k in range(6):
    y0 = 70 + k * 28
    d.text((30, y0), ['Primer plat', 'Segon plat', 'Postres', 'Tapes', 'Entrepans', 'Begudes'][k], font=fs, fill=(214, 214, 200))
    d.line([170, y0 + 12, 400 - int(rng.integers(0, 80)), y0 + 12], fill=(160, 160, 150), width=2)
    d.text((430, y0), '%d,50' % int(rng.integers(3, 14)), font=fs, fill=(240, 230, 120))
d.rectangle([6, 6, 505, 249], outline=(120, 80, 40), width=8)
save(cb.filter(ImageFilter.GaussianBlur(0.5)), 'bar_menu.webp', quality=88)
po = Image.new('RGB', (512, 256), (240, 236, 220)); d = ImageDraw.Draw(po)
d.rectangle([0, 0, 255, 255], fill=(244, 200, 40)); d.text((30, 30), 'FUTBOL', font=fh, fill=(30, 30, 30))
d.text((30, 90), 'EN DIRECTE', font=fs, fill=(30, 30, 30)); d.rectangle([30, 140, 220, 220], fill=(40, 90, 50))
d.rectangle([256, 0, 511, 255], fill=(236, 236, 230)); d.text((280, 30), 'TAPES', font=fh, fill=(150, 30, 30))
for k in range(5):
    d.line([280, 100 + k * 26, 480 - int(rng.integers(0, 60)), 100 + k * 26], fill=(90, 90, 90), width=3)
save(po.filter(ImageFilter.GaussianBlur(0.6)), 'bar_posters.webp', quality=88)

# --- awning canvas: blue / white stripes, 12 cm each; tile = 2 stripes, weave and a soft vertical shade ---
W, H = 128, 256
x = np.arange(W)[None, :].repeat(H, 0)
blue = np.array([28, 78, 168], np.float32); white = np.array([236, 236, 230], np.float32)
s = (x < W / 2)[..., None].astype(np.float32)
edge = np.clip(np.minimum(np.abs(x - W / 2), np.minimum(x, W - x)) / 2.0, 0, 1)[..., None]
col = blue * s + white * (1 - s)
weave = noise(W, H, 2, 1, seed=41)[..., None]
col *= (0.92 + 0.1 * weave) * (0.85 + 0.15 * edge)
save(Image.fromarray(np.clip(col, 0, 255).astype(np.uint8)), 'awning_bw.webp', quality=92)

# --- escalator step tread (1.0 m wide x 0.4 m deep): aluminium cleats along the travel, yellow edge lines ---
W, H = 512, 208
x = np.arange(W)[None, :].repeat(H, 0)
cleat = (np.sin(x / W * 1.0 / 0.0085 * 2 * math.pi) > 0.1).astype(np.float32)        # 8.5 mm cleat pitch
alu = np.array([182, 184, 184], np.float32) * (0.6 + 0.4 * cleat[..., None])
alu *= 0.92 + 0.12 * noise(W, H, 30, 2, seed=51)[..., None]
yel = np.array([226, 180, 28], np.float32)
ed = np.zeros((H, W), bool); ed[:, :20] = True; ed[:, -20:] = True; ed[-18:, :] = True    # sides and back edge
alu[ed] = yel * (0.62 + 0.38 * cleat[ed][..., None])
save(Image.fromarray(np.clip(alu, 0, 255).astype(np.uint8)), 'esc_step.webp', quality=90)
# floor / comb plates: stainless diamond plate, 1 tile = 0.25 m
W = H = 256
yy, xx = np.mgrid[0:H, 0:W] / 32.0
dia = np.abs(((xx + yy) % 1) - 0.5) < 0.12
dib = np.abs(((xx - yy) % 1) - 0.5) < 0.12
lug = ((np.floor(xx) + np.floor(yy)) % 2 == 0) & dia | ((np.floor(xx) + np.floor(yy)) % 2 == 1) & dib
pl = np.array([170, 172, 174], np.float32) * (0.8 + 0.25 * lug[..., None]) * (0.92 + 0.12 * noise(W, H, 40, 2, seed=52)[..., None])
save(Image.fromarray(np.clip(pl, 0, 255).astype(np.uint8)), 'esc_plate.webp', quality=90)
