#!/bin/bash
# Before/after shots of the trees from the same places: antes.html (trees as before 2026-12-20) and the current game,
# side by side in fotos/ad_<name>.jpg, with the HUD figures of each in fotos/ad_<name>.txt
# usage: bash antes_despues.sh [name ...]   (default: every pose below)
cd "$(dirname "$0")"
declare -A POSE=(
  [movil]="cam=-1532,49,-1987,4.85,-0.3&fov=75|600|1000"        # the user's phone screenshot (av. de l'Eramprunya)
  [pinar]="cam=1590,3.8,2280,-1.5708,0.12&fov=70|900|600"      # stone pines of Gava Mar
  [platanos]="cam=640,4.9,-360,-1.5708,0.05&fov=70|900|600"    # plane trees
  [carrasco]="cam=-2480,71.8,-1060,-1.25,-0.1&fov=70|900|600"  # aleppo pines on the hills
  [aereo]="cam=-1000,250,500,0,-0.35&fov=70|900|600"           # the town from above: far levels of detail
  [rambla]="cam=-940.7,19.5,-1670.1,0,0.17&fov=80|800|500"     # plane trees of the rambla de Maria Casas (sv/parque_platanos.png)
)
names=${@:-movil pinar platanos carrasco aereo rambla}
mkdir -p fotos/tmp
for n in $names; do
  IFS='|' read -r q w h <<< "${POSE[$n]}"
  for v in antes despues; do
    page=$([ $v = antes ] && echo tools/review/arboles/antes.html || echo "")
    flock /tmp/claude-1000/gc-pruebas.lock nice -n 15 node ../shot/shot.mjs "http://127.0.0.1:8151/$page?$q&q=high" fotos/tmp/$n-$v.png 180000 $w $h 2>&1 | grep -o "calls [0-9]* tris [0-9.]*M.*árboles [0-9]*" > fotos/tmp/$n-$v.txt
  done
  python3 - "$n" <<'PY'
import sys
from PIL import Image, ImageDraw
n = sys.argv[1]
a, b = (Image.open(f'fotos/tmp/{n}-{v}.png').convert('RGB') for v in ('antes', 'despues'))
o = Image.new('RGB', (a.width * 2 + 8, a.height), (30, 30, 30)); o.paste(a, (0, 0)); o.paste(b, (a.width + 8, 0))
d = ImageDraw.Draw(o); d.text((10, 10), 'antes', fill=(255, 255, 0)); d.text((a.width + 18, 10), 'despues', fill=(255, 255, 0))
o.save(f'fotos/ad_{n}.jpg', quality=88)
open(f'fotos/ad_{n}.txt', 'w').write('antes   ' + open(f'fotos/tmp/{n}-antes.txt').read() + 'despues ' + open(f'fotos/tmp/{n}-despues.txt').read())
PY
  cat fotos/ad_$n.txt
done
