import sys, os, pickle
sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np, marks
from PIL import Image
i, j = int(sys.argv[1]), int(sys.argv[2]); out = sys.argv[3]
RAW = '/media/alejandro/WDBLACK4T/GavaNite/cache/raw'
G = pickle.load(open(os.path.join(RAW, '_cache', 'vectors_geo.pkl'), 'rb'))
T = marks.Tiles(RAW); marks.DEBUG_ON = True
st, tr, oc, cr = marks.process_tile(T, i, j, G['asphalt'], None)
P = marks.PAD
a, ok = T.padded(i, j)
img = a.astype(np.float32).copy()
def tint(m, c, al=0.5):
    m = m[:img.shape[0], :img.shape[1]]
    img[m] = img[m] * (1 - al) + np.array(c, np.float32) * al
tint(marks.DEBUG['veh'], (0, 255, 0), 0.45)
if 'carv' in marks.DEBUG: tint(marks.DEBUG['carv'], (0, 160, 255), 0.45)
if 'carv' in marks.DEBUG: tint(marks.DEBUG['carv'], (0, 160, 255), 0.45)
if 'wide_car' in marks.DEBUG: tint(marks.DEBUG['wide_car'], (0, 0, 255), 0.6)
tint(marks.DEBUG['paint'], (255, 0, 255), 0.9)
if 'hug' in marks.DEBUG: tint(marks.DEBUG['hug'], (255, 255, 0), 0.9)
x0, y0, x1, y1 = [int(v) for v in sys.argv[4:8]]
Image.fromarray(img[P + y0:P + y1, P + x0:P + x1].astype(np.uint8)).save(out, quality=90)
