"""Orthophoto access (ICGC, CC BY 4.0) in world coordinates.

fine: 1 m/px mosaic over the play area; wide: 4 m/px over the whole detailed region.
"""
import os
import numpy as np
from PIL import Image
import geo

Image.MAX_IMAGE_PIXELS = None


class Ortho:
    def __init__(self, raw):
        # tiles t_{tx}_{ty}.jpg: tx 0..1 (east), ty 0..1 (north); each 2500x3000 m at 1 m/px
        W = np.zeros((6000, 5000, 3), np.uint8)
        for tx in (0, 1):
            for ty in (0, 1):
                im = np.asarray(Image.open(os.path.join(raw, f'ortho/t_{tx}_{ty}.jpg')).convert('RGB'))
                W[(1 - ty) * 3000:(2 - ty) * 3000, tx * 2500:(tx + 1) * 2500] = im
        self.fine = W
        # fine covers UTM E 415200..420200, N 4568600..4574600 → world x -2500..2500, z -3000..3000
        self.fx0, self.fz0, self.fres = -2500.0, -3000.0, 1.0
        wide = np.asarray(Image.open(os.path.join(raw, 'ortho/wide.jpg')).convert('RGB'))
        self.wide = wide
        # wide: E 411200..424200 (3250 px), N 4565600..4577600 (3000 px) → 4 m/px
        self.wx0 = 411200 - geo.ORIGIN_E
        self.wz0 = -(4577600 - geo.ORIGIN_N)
        self.wres = 4.0

    def sample(self, x, z):
        """Nearest-pixel colour (uint8 RGB) for arrays of world coords."""
        x = np.asarray(x); z = np.asarray(z)
        out = np.zeros(x.shape + (3,), np.uint8)
        fi = ((x - self.fx0) / self.fres).astype(int)
        fj = ((z - self.fz0) / self.fres).astype(int)
        inf = (fi >= 0) & (fi < self.fine.shape[1]) & (fj >= 0) & (fj < self.fine.shape[0])
        out[inf] = self.fine[fj[inf], fi[inf]]
        wi = np.clip(((x - self.wx0) / self.wres).astype(int), 0, self.wide.shape[1] - 1)
        wj = np.clip(((z - self.wz0) / self.wres).astype(int), 0, self.wide.shape[0] - 1)
        out[~inf] = self.wide[wj[~inf], wi[~inf]]
        return out
