import sys, os, glob
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
from PIL import Image, ImageDraw
import fachadas_analyse as FA
files = sorted(glob.glob('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/*.jpg'), key=os.path.getmtime)[int(sys.argv[1]):int(sys.argv[1]) + 24]
tiles = []
for f in files:
    res = FA.analyse(f)
    im = Image.open(f).convert('RGB'); im = im.resize((int(im.width * 220 / im.height), 220))
    t = Image.new('RGB', (230, 270), (40, 40, 40)); t.paste(im.crop((max(0, im.width // 2 - 115), 0, max(0, im.width // 2 - 115) + 230, 220)), (0, 0))
    d = ImageDraw.Draw(t)
    if res:
        d.rectangle((0, 222, 229, 269), fill=tuple(res[:3]))
        d.text((4, 226), f"{'BRICK ' if res[3] & 2 else ''}c{res[4]} L{res[5]}", fill=(0, 0, 0))
    tiles.append(t)
sheet = Image.new('RGB', (230 * 8, 270 * 3))
for i, t in enumerate(tiles):
    sheet.paste(t, ((i % 8) * 230, (i // 8) * 270))
sheet.save(sys.argv[2], quality=85)
