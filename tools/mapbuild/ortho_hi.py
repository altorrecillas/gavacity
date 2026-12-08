"""Near-field ground detail: the ICGC 10 cm orthophoto tiles (tools/mapbuild/orto10.py, CC BY 4.0) resampled for the game.

Each 100 m tile <raw>/orto10/<i>_<j>.jpg (x in [100 i, 100 i + 100), z likewise, first row at z = 100 j) becomes
assets/map/ortho_hi/<i>_<j>.webp at 512 px (~20 cm/px), plus assets/map/ortho_hi/index.json listing the tiles.
The terrain shader (src/world/terrain.js) streams the tiles around the camera and transfers their fine detail
(furrows, weeds, tracks, dirt) onto the calibrated 2 m ground colour of natural ground only.

    python3 ortho_hi.py <raw> <out map dir>
"""
import os, sys, json
_libs = os.environ.get('GAVA_PYLIBS')
if _libs:
    sys.path.insert(0, _libs)
from PIL import Image

PX = 512


def main(raw, out):
    src = os.path.join(raw, 'orto10')
    dst = os.path.join(out, 'ortho_hi')
    os.makedirs(dst, exist_ok=True)
    tiles = []
    names = sorted(f for f in os.listdir(src) if f.endswith('.jpg'))
    for k, f in enumerate(names):
        i, j = (int(v) for v in f[:-4].split('_'))
        o = os.path.join(dst, f'{i}_{j}.webp')
        if not os.path.exists(o) or os.path.getmtime(o) < os.path.getmtime(os.path.join(src, f)):
            im = Image.open(os.path.join(src, f)).convert('RGB')
            im.resize((PX, PX), Image.LANCZOS).save(o, quality=82, method=4)
        tiles.append([i, j])
        if k % 200 == 0:
            print(k, '/', len(names), flush=True)
    with open(os.path.join(dst, 'index.json'), 'w') as fh:
        json.dump({'tile': 100, 'px': PX, 'source': 'ICGC ortofoto 10 cm 2020 / 25 cm 2025, CC BY 4.0', 'tiles': tiles}, fh)
    print('tiles', len(tiles), 'MB %.1f' % (sum(os.path.getsize(os.path.join(dst, f'{i}_{j}.webp')) for i, j in tiles) / 1e6))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
