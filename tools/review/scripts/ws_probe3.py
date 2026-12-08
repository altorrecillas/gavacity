import os, sys
sys.path.insert(0, os.environ['GAVA_PYLIBS'])
import numpy as np
from scipy import ndimage
rng = np.random.default_rng(0)
# synthetic test: does watershed_ift misbehave with many int32 markers?
for nmark in (200, 255, 256, 300, 1000, 5000):
    img = np.full((400, 400), 1000, np.uint16)
    mk = np.zeros((400, 400), np.int32)
    ys = rng.integers(0, 400, nmark); xs = rng.integers(0, 400, nmark)
    mk[ys, xs] = np.arange(1, nmark + 1)
    lab = ndimage.watershed_ift(img, mk)
    sizes = ndimage.sum(np.ones_like(lab), lab, np.arange(1, nmark + 1))
    print(nmark, lab.dtype, 'labels max', lab.max(), 'zero-size regions', int((sizes == 0).sum()), 'min size', sizes.min())
