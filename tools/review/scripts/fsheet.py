"""Contact sheet of Catastro facade photos: fsheet.py out.jpg ref1 ref2 ... (2 columns, 640x480 tiles)"""
import sys; sys.path.insert(0, 'pylibs')
from PIL import Image, ImageDraw, ImageFile
ImageFile.LOAD_TRUNCATED_IMAGES = True
F = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw/fachadas/'
out, refs = sys.argv[1], sys.argv[2:]
cols = int(__import__('os').environ.get('COLS', 2)); tw, th = int(__import__('os').environ.get('TW', 640)), int(__import__('os').environ.get('TH', 480))
W = Image.new('RGB', (cols * tw, ((len(refs) + cols - 1) // cols) * th), 'white'); d = ImageDraw.Draw(W)
for k, r in enumerate(refs):
    try:
        im = Image.open(F + r + '.jpg').convert('RGB'); im.thumbnail((tw, th))
        W.paste(im, ((k % cols) * tw, (k // cols) * th))
    except Exception as e:
        pass
    d.rectangle([(k % cols) * tw, (k // cols) * th, (k % cols) * tw + 150, (k // cols) * th + 14], fill=(0, 0, 0))
    d.text(((k % cols) * tw + 3, (k // cols) * th + 2), r, fill=(255, 255, 0))
W.save(out, quality=88)
