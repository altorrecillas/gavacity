# draw CT1M features over an inspect_area image (same centre / half-size)
import sys
sys.path.insert(0, sys.argv[1])
from PIL import Image, ImageDraw
import ct1m
img_path, cx, cz, half, out = sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5]), sys.argv[6]
F = ct1m.load('/media/alejandro/WDBLACK4T/GavaNite/cache/raw', ('COM_17', 'COM_18', 'COM_03', 'COM_50', 'COM_51', 'VEG_03', 'VEG_10', 'ENE_06', 'CON_01_', 'CON_05', 'CON_20', 'CON_23', 'CON_15', 'VEG_07'))
im = Image.open(img_path).convert('RGBA'); N = im.size[0]; SC = N / (2 * half)
P = lambda x, z: ((x - cx + half) * SC, (z - cz + half) * SC)
ov = Image.new('RGBA', im.size, (0, 0, 0, 0)); d = ImageDraw.Draw(ov)
COL = {'COM_17': (255, 40, 40), 'COM_18': (255, 255, 255), 'COM_03': (255, 140, 0), 'COM_50': (255, 255, 0), 'COM_51': (255, 255, 255),
       'CON_01_': (255, 0, 255), 'CON_05': (180, 0, 255), 'CON_20': (0, 200, 255), 'CON_23': (120, 255, 120), 'CON_15': (150, 150, 150), 'VEG_07': (0, 255, 0)}
for cas, items in F.items():
    key = next((k for k in COL if cas.startswith(k)), None)
    for it in items:
        W = it[1]
        if not ((abs(W[:, 0] - cx) < half + 5) & (abs(W[:, 2] - cz) < half + 5)).any():
            continue
        if it[0] == 'pt':
            x, z = P(W[0, 0], W[0, 2])
            if cas.startswith('VEG_03'): d.ellipse((x - 5, z - 5, x + 5, z + 5), outline=(0, 255, 0, 255), width=2)
            elif cas.startswith('VEG_10'): d.rectangle((x - 3, z - 3, x + 3, z + 3), outline=(160, 255, 160, 255))
            elif cas.startswith('ENE_06'): d.ellipse((x - 4, z - 4, x + 4, z + 4), fill=(255, 255, 0, 255))
        elif key:
            d.line([P(p[0], p[2]) for p in W], fill=COL[key] + (255,), width=3 if key == 'COM_17' else 2)
Image.alpha_composite(im, ov).convert('RGB').save(out, quality=88)
print('ok', out)
