"""side by side: SV capture (left) vs game render (right) -> landmarks/pair_ID.jpg"""
import sys
from PIL import Image
for i in sys.argv[1:]:
    a = Image.open(f'landmarks/sv/{i}.jpg').convert('RGB')
    a = a.crop((0, 0, a.width, int(a.height * 0.985)))
    b = Image.open(f'landmarks/game/{i}.jpg').convert('RGB')
    h = 420
    a = a.resize((round(a.width * h / a.height), h)); b = b.resize((round(b.width * h / b.height), h))
    g = Image.new('RGB', (a.width + b.width + 6, h)); g.paste(a, (0, 0)); g.paste(b, (a.width + 6, 0))
    g.save(f'landmarks/pair_{i}.jpg', quality=88)
