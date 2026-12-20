#!/bin/bash
# Contact sheet of the nine tree species, each framed on its own (galeria.html?one=N), into fotos/especies_<tag>.jpg
# usage: bash hoja_especies.sh <tag> [extra query, e.g. "&sun=20,200"]
cd "$(dirname "$0")"
tag=${1:-x}; extra=$2
mkdir -p fotos/tmp
for sp in 0 1 2 3 4 5 6 7 8; do
  nice -n 15 node ../shot/shot.mjs "http://127.0.0.1:8151/tools/review/arboles/galeria.html?one=$sp$extra" fotos/tmp/e$sp.png 60000 480 600 >/dev/null 2>&1
done
python3 - "$tag" <<'PY'
import sys
from PIL import Image, ImageDraw
names = ['pino pinonero', 'pino carrasco', 'platano', 'palmera datilera', 'frondoso', 'cipres', 'olivo', 'arbusto', 'washingtonia']
W, H = 480, 600
o = Image.new('RGB', (W * 5, H * 2), (40, 40, 40))
d = ImageDraw.Draw(o)
for i in range(9):
    im = Image.open(f'fotos/tmp/e{i}.png').convert('RGB')
    x, y = (i % 5) * W, (i // 5) * H
    o.paste(im, (x, y)); d.text((x + 8, y + 8), f'{i} {names[i]}', fill=(0, 0, 0))
o.save(f'fotos/especies_{sys.argv[1]}.jpg', quality=86)
PY
