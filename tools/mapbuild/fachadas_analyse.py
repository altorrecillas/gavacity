"""Facade attributes from the cached Catastro facade photos (see fachadas.py).

For each photo: the dominant wall colour of the central facade area (sky, vegetation, dark openings,
the red date stamp and the street/cars band are ignored), whether it is exposed brick, and a confidence.
Output <raw>/fachadas/features.json: ref -> [r, g, b, flags, confidence%, L, texture, texture ratio, photo year,
structure]; flags 1 = colour, 2 = brick. Photos without building structure (empty plots, fields) are left out.
"""
import os, sys, json, glob
import numpy as np
from PIL import Image, ImageFile

ImageFile.LOAD_TRUNCATED_IMAGES = True      # a few Catastro JPEGs lack their last bytes


def srgb_to_lab(rgb):
    c = rgb / 255.0
    c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    M = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
    xyz = c @ M.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[:, 1] - 16, 500 * (f[:, 0] - f[:, 1]), 200 * (f[:, 1] - f[:, 2])], 1)


def lab_to_srgb(lab):
    L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]
    fy = (L + 16) / 116; fx = fy + a / 500; fz = fy - b / 200
    def inv(t):
        return np.where(t ** 3 > 0.008856, t ** 3, (t - 16 / 116) / 7.787)
    xyz = np.stack([inv(fx) * 0.95047, inv(fy), inv(fz) * 1.08883], -1)
    M = np.array([[3.2406, -1.5372, -0.4986], [-0.9689, 1.8758, 0.0415], [0.0557, -0.2040, 1.0570]])
    c = np.clip(xyz @ M.T, 0, 1)
    c = np.where(c <= 0.0031308, 12.92 * c, 1.055 * c ** (1 / 2.4) - 0.055)
    return np.clip(c * 255 + 0.5, 0, 255).astype(np.uint8)


def brick_texture(path, lab_dom):
    """Fine texture of the dominant wall colour at full resolution: exposed brick shows mortar courses
    (7.5 cm) as strong short-range vertical gradients, painted render is smooth. Returns (vertical gradient
    of L on wall pixels, vertical / horizontal ratio)."""
    im = Image.open(path).convert('RGB')
    if im.width > 640:
        im = im.resize((640, int(im.height * 640 / im.width)), Image.BILINEAR)
    a = np.asarray(im).astype(np.float32)
    H, W = a.shape[:2]
    roi = a[int(0.12 * H):int(0.72 * H), int(0.18 * W):int(0.82 * W)]
    h, w = roi.shape[:2]
    lab = srgb_to_lab(roi.reshape(-1, 3)).reshape(h, w, 3)
    d = np.sqrt(((lab - np.asarray(lab_dom)[None, None]) ** 2 * np.array([0.35, 1.0, 1.0])).sum(-1))
    m = d < 14.0
    L = lab[..., 0]
    gy = np.abs(L[2:, 1:-1] - L[:-2, 1:-1])
    gx = np.abs(L[1:-1, 2:] - L[1:-1, :-2])
    mm = m[2:, 1:-1] & m[:-2, 1:-1] & m[1:-1, 2:] & m[1:-1, :-2] & m[1:-1, 1:-1]
    if mm.sum() < 400:
        return None, None
    vy, vx = float(np.median(gy[mm])), float(np.median(gx[mm]))
    return vy, vy / max(vx, 0.3)


def photo_year(path):
    """Year the photo was taken (EXIF DateTimeOriginal / DateTime), 0 if unknown."""
    try:
        e = Image.open(path).getexif()
        s = e.get_ifd(0x8769).get(36867) or e.get(306) or ''
        y = int(str(s)[:4])
        return y if 1990 <= y <= 2100 else 0
    except Exception:
        return 0


def vstruct(path):
    """Man-made structure in the frame: 97th percentile over columns of the longest vertical run of strong
    horizontal gradient (building corners, window jambs, balcony fronts), as a fraction of the frame height.
    A Catastro photo of an empty plot or a field scores < 0.07; facades 0.1-0.5 (calibrated on 120 photos)."""
    from PIL import ImageFilter
    im = Image.open(path).convert('L')
    im = im.resize((480, max(1, int(im.height * 480 / im.width))), Image.BILINEAR).filter(ImageFilter.GaussianBlur(1.0))
    a = np.asarray(im).astype(np.float32)
    H, W = a.shape
    roi = a[int(0.08 * H):int(0.75 * H), int(0.1 * W):int(0.9 * W)]
    e = np.abs(roi[:, 2:] - roi[:, :-2]) > 14
    e = e[:, 1:-1] | e[:, :-2] | e[:, 2:]
    run = np.zeros(e.shape[1]); cur = np.zeros(e.shape[1])
    for r_ in range(e.shape[0]):
        cur = np.where(e[r_], cur + 1, 0); run = np.maximum(run, cur)
    return float(np.percentile(run, 97) / max(e.shape[0], 1))


def analyse(path):
    im = Image.open(path).convert('RGB')
    w = 200
    im = im.resize((w, max(1, int(im.height * w / im.width))), Image.BILINEAR)
    a = np.asarray(im).astype(np.float32)
    H, W = a.shape[:2]
    roi = a[int(0.12 * H):int(0.72 * H), int(0.18 * W):int(0.82 * W)].reshape(-1, 3)
    r, g, b = roi[:, 0], roi[:, 1], roi[:, 2]
    mx = roi.max(1); mn = roi.min(1)
    v = mx / 255.0; s = (mx - mn) / np.maximum(mx, 1)
    sky = ((b > r + 8) & (b >= g) & (v > 0.42) & (s > 0.10)) | ((v > 0.96) & (s < 0.06))
    dark = v < 0.17
    veg = (g > r + 4) & (g > b + 6)
    stamp = (r > 170) & (g < 90) & (b < 90)
    ok = ~(sky | dark | veg | stamp)
    cover = ok.mean()
    px = roi[ok]
    if len(px) < 300:
        return None
    lab = srgb_to_lab(px)
    # coarse clustering in Lab: 4 means, a few Lloyd iterations from luminance quantiles
    k = 4
    cent = np.stack([np.percentile(lab, q, axis=0) for q in (15, 40, 65, 90)])
    for _ in range(10):
        d = ((lab[:, None, :] - cent[None]) ** 2 * np.array([0.6, 1.0, 1.0])).sum(-1)
        lbl = d.argmin(1)
        for j in range(k):
            if (lbl == j).any():
                cent[j] = lab[lbl == j].mean(0)
    cnt = np.bincount(lbl, minlength=k)
    j = int(cnt.argmax())
    sel = lab[lbl == j]
    L, A, B = np.median(sel, 0)
    share = cnt[j] / len(lab)
    chroma = float(np.hypot(A, B))
    hue = float(np.degrees(np.arctan2(B, A)))
    # exposed brick keeps its hue in the shade but loses chroma: judge chroma relative to lightness
    brick = 22 < hue < 66 and A > 6 and L < 72 and chroma / max(L, 20.0) > 0.40 and chroma > 12
    tex = (None, None)
    if brick:
        tex = brick_texture(path, (L, A, B))
        if tex[0] is not None and tex[0] < 1.1:
            brick = False                  # brick-coloured but smooth: painted render (calibrated on 400 photos)
    if chroma < 9:
        # near-neutral walls: cameras render white plaster blue-grey in the shade; plaster is slightly warm
        A, B = A * 0.4 + 0.6, max(B * 0.4 + 3.0, 1.5)
    # photos are taken in sun or shade: bring the wall to a plausible albedo, keep its hue
    if brick:
        L2 = float(np.clip(L * 0.5 + 22, 38, 56))
        c2 = float(np.clip(chroma * 50.0 / max(L, 25.0), 26, 40))
        A2, B2 = c2 * np.cos(np.radians(hue)), c2 * np.sin(np.radians(hue))
    else:
        L2 = float(np.clip(L * 0.55 + 38, 52, 90))
        sat = 1.08 if L < 55 else 1.0                # shade washes colour out a little
        A2, B2 = A * sat, B * sat
    rgb = lab_to_srgb(np.array([L2, A2, B2]))
    conf = float(np.clip(share * min(1.0, cover / 0.45), 0, 1))
    return [int(rgb[0]), int(rgb[1]), int(rgb[2]), 1 | (2 if brick else 0), int(round(conf * 100)), round(float(L), 1),
            None if tex[0] is None else round(tex[0], 2), None if tex[1] is None else round(tex[1], 2)]


def run(raw):
    d = os.path.join(raw, 'fachadas')
    out = {}
    nostruct = 0
    files = sorted(glob.glob(os.path.join(d, '*.jpg')))
    for i, f in enumerate(files):
        try:
            res = analyse(f)
        except Exception as e:
            print('fail', os.path.basename(f), e)
            res = None
        if res:
            try:
                vs = vstruct(f)
            except Exception:
                vs = 1.0
            if vs < 0.07:
                nostruct += 1
                continue                       # no building in the photo (empty plot, field, sky)
            out[os.path.basename(f)[:-4]] = res + [photo_year(f), round(vs, 3)]
        if i % 500 == 0:
            print(i, len(files), flush=True)
    with open(os.path.join(d, 'features.json'), 'w') as fh:
        json.dump(out, fh)
    print('features', len(out), 'of', len(files), 'rejected without building structure', nostruct)


if __name__ == '__main__':
    run(sys.argv[1])
