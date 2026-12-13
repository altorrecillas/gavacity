"""Loading-screen backgrounds: in-game renders of Gavà, graded like a film still, with their depth.

The shots are the game itself (no photos): tools/ui/loading_poses.json holds the poses (aerials at a low sun).
tools/review/shot/render_loading.mjs renders each one at 1.5x with a depth map and where the sun and the horizon
fall on screen; this grades them and writes what the loading screen loads:

  cd tools/review && W=2880 H=1620 node shot/render_loading.mjs tour/loadbg_final
  python3 tools/ui/make_loading_bg.py

-> assets/ui/load_<id>.webp (1920 px) and load_<id>_s.webp (1280 px): the graded frame;
   assets/ui/load_<id>_d.webp (960 px, lossless grey): depth as sqrt(disparity), normalised per shot (1 = the
   nearest ground, 0 = sky), dilated a pixel so the edges of buildings move with them;
   and the <img> tags of index.html between <!--shots--> and <!--/shots--> (caption, sun, horizon per shot).

Grade: a soft filmic S-curve, warm highlights / cool shadows, a touch of saturation, the sky darkened towards
the top (a graduated filter) so the white title reads on it, and a light sharpen after the downscale.
"""
import json
import os

import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SRC = os.path.join(ROOT, 'tools', 'review', 'tour', 'loadbg_final')
OUT = os.path.join(ROOT, 'assets', 'ui')


def grade(im):
    a = np.asarray(im, np.float32) / 255.0
    h, w, _ = a.shape
    # graduated filter: the top third a bit darker and richer
    y = np.linspace(0, 1, h)[:, None, None]
    nd = 1.0 - 0.22 * np.clip(1 - y / 0.42, 0, 1) ** 1.6
    a = a * nd
    # filmic S-curve around mid grey (keeps blacks and whites, more punch in the mids)
    a = np.clip(a, 0, 1)
    s = a * a * (3 - 2 * a)
    a = 0.62 * a + 0.38 * s
    # split toning by luminance: cool shadows, warm highlights
    lum = (0.2126 * a[..., 0] + 0.7152 * a[..., 1] + 0.0722 * a[..., 2])[..., None]
    sh = np.array([0.93, 0.99, 1.07], np.float32)
    hi = np.array([1.05, 1.00, 0.91], np.float32)
    t = np.clip(lum * 1.4 - 0.2, 0, 1)
    a = a * (sh * (1 - t) + hi * t)
    # saturation +12%
    lum = (0.2126 * a[..., 0] + 0.7152 * a[..., 1] + 0.0722 * a[..., 2])[..., None]
    a = lum + (a - lum) * 1.12
    return Image.fromarray((np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8))


def depth_map(path, size):
    v = np.asarray(Image.open(path).convert('L'), np.float32) / 255.0
    disp = v * v                                        # the renderer stored sqrt(min(1, 20 m / depth)); 0 = sky
    geo = disp > 0
    p = np.percentile(disp[geo], 99.5) if geo.any() else 1.0
    d = np.clip(disp / p, 0, 1)
    im = Image.fromarray(d.astype(np.float32), 'F').resize(size, Image.BOX).filter(ImageFilter.MaxFilter(3))
    sky = Image.fromarray((~geo).astype(np.uint8) * 255).resize(size, Image.BOX)
    d = np.asarray(im, np.float32)
    out = np.sqrt(np.clip(d, 0, 1)) * 254 + 1
    out[np.asarray(sky) > 127] = 0
    return Image.fromarray(np.round(out).astype(np.uint8), 'L')


def main():
    poses = json.load(open(os.path.join(os.path.dirname(__file__), 'loading_poses.json')))
    shots = json.load(open(os.path.join(SRC, 'shots.json')))
    os.makedirs(OUT, exist_ok=True)
    tags = []
    for k, p in enumerate(poses):
        im = Image.open(os.path.join(SRC, p['id'] + '.jpg')).convert('RGB')
        g = grade(im)
        for suffix, width, q in (('', 1920, 70), ('_s', 1280, 68)):
            r = g.resize((width, round(width * g.height / g.width)), Image.LANCZOS)
            r = r.filter(ImageFilter.UnsharpMask(radius=1.2, percent=45, threshold=2))
            path = os.path.join(OUT, 'load_%s%s.webp' % (p['id'], suffix))
            r.save(path, 'WEBP', quality=q, method=6)
            print(path, os.path.getsize(path) // 1024, 'KB')
        dpath = os.path.join(OUT, 'load_%s_d.webp' % p['id'])
        depth_map(os.path.join(SRC, p['id'] + '_depth.png'), (960, 540)).save(dpath, 'WEBP', lossless=True, method=6)
        print(dpath, os.path.getsize(dpath) // 1024, 'KB')
        m = shots[p['id']]
        sun = '%.3f,%.3f' % tuple(m['sun']) if m['sunFront'] else ''
        a = 'class="ld-shot on" alt="" fetchpriority="high" decoding="async"\n      src="assets/ui/load_{0}_s.webp" ' \
            'srcset="assets/ui/load_{0}_s.webp 1280w, assets/ui/load_{0}.webp 1920w" sizes="100vw"' if k == 0 else \
            'class="ld-shot" alt="" decoding="async"'
        tags.append(('    <img ' + a + ' data-id="{0}" data-cap="{1}" data-sun="{2}" data-hz="{3:.3f}">').format(
            p['id'], p['caption'], sun, m['horizon']))
    idx = os.path.join(ROOT, 'index.html')
    html = open(idx, encoding='utf-8').read()
    a, b = html.find('<!--shots-->'), html.find('<!--/shots-->')
    if a >= 0 and b > a:
        open(idx, 'w', encoding='utf-8').write(html[:a + len('<!--shots-->')] + '\n' + '\n'.join(tags) + '\n    ' + html[b:])
        print(idx, 'shots written')


if __name__ == '__main__':
    main()
