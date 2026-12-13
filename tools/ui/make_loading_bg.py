"""Loading-screen backgrounds: in-game renders of Gavà, graded like a film still and saved as WebP.

The shots are the game itself (no photos): tools/ui/loading_poses.json holds the poses (aerials at a low
sun). Render them at 1.5x and grade:

  cd tools/review && W=2880 H=1620 FRAMES=60 FORCE=1 node shot/tour.mjs ../ui/loading_poses.json tour/loadbg_final
  python3 tools/ui/make_loading_bg.py      -> assets/ui/load_<id>.webp (1920 px) and load_<id>_s.webp (1280 px)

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


def main():
    poses = json.load(open(os.path.join(os.path.dirname(__file__), 'loading_poses.json')))
    os.makedirs(OUT, exist_ok=True)
    for p in poses:
        im = Image.open(os.path.join(SRC, p['id'] + '.jpg')).convert('RGB')
        g = grade(im)
        for suffix, width, q in (('', 1920, 70), ('_s', 1280, 68)):
            r = g.resize((width, round(width * g.height / g.width)), Image.LANCZOS)
            r = r.filter(ImageFilter.UnsharpMask(radius=1.2, percent=45, threshold=2))
            path = os.path.join(OUT, 'load_%s%s.webp' % (p['id'], suffix))
            r.save(path, 'WEBP', quality=q, method=6)
            print(path, os.path.getsize(path) // 1024, 'KB')


if __name__ == '__main__':
    main()
