import sys
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np, pickle, glob, marks
from scipy import ndimage as ndi
from PIL import Image
i, j = int(sys.argv[1]), int(sys.argv[2]); cx, cz, cs = [float(v) for v in sys.argv[3].split(',')]; out = sys.argv[4]
G = pickle.load(open(glob.glob('/media/alejandro/WDBLACK4T/GavaNite/cache/**/vectors_geo.pkl', recursive=True)[0], 'rb'))
marks.DEBUG_ON = True
src = open(marks.__file__).read()
# instrument: capture the wide-component criteria
orig = marks.detect
def det(a, ok, asph, cz=None):
    r = orig(a, ok, asph, cz)
    return r
T = marks.Tiles('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
S, TR, O = marks.process_tile(T, i, j, G['asphalt'])
P = marks.PAD
a = T.get(i, j).astype(np.float32)
im = a.copy()
def ov(m, c, al=0.55):
    m = m[P:P + 1000, P:P + 1000]
    im[m] = im[m] * (1 - al) + np.array(c) * al
ov(marks.DEBUG['cand'] & marks.DEBUG['asph'], (255, 255, 0), 0.35)
ov(marks.DEBUG['veh'], (0, 0, 255))
ov(marks.DEBUG['wide_paint'], (0, 255, 0))
ov(marks.DEBUG.get('wide_car', np.zeros_like(marks.DEBUG['veh'])), (255, 0, 0))
ov(marks.DEBUG['paint'], (255, 0, 255), 0.5)
ov(marks.DEBUG['broad'], (0, 0, 0), 0.8)
r0, c0 = int(cz * 10), int(cx * 10); n = int(cs * 10)
Image.fromarray(im[r0:r0 + n, c0:c0 + n].astype(np.uint8)).resize((1000, 1000), Image.NEAREST).save(out, quality=90)
