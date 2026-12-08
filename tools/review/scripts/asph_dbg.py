import sys
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np, pickle, marks, shapely
from scipy import ndimage as ndi
from PIL import Image
i, j = int(sys.argv[1]), int(sys.argv[2]); cx, cz, cs = [float(v) for v in sys.argv[3].split(',')]; out = sys.argv[4]
G = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/../cache/vectors_geo.pkl', 'rb')) if False else None
import glob, os
cands = glob.glob('/media/alejandro/WDBLACK4T/GavaNite/cache/**/vectors_geo.pkl', recursive=True)
G = pickle.load(open(cands[0], 'rb'))
T = marks.Tiles('/media/alejandro/WDBLACK4T/GavaNite/cache/raw')
a = T.get(i, j)
X0, Z0 = i * 100, j * 100
clip = shapely.clip_by_rect(G['asphalt'], X0, Z0, X0 + 100, Z0 + 100)
asph = marks.raster_polys(clip, X0, Z0, 1000, 0.1)
ed = ndi.distance_transform_edt(asph)
im = a.copy().astype(np.float32)
edge = asph & ~ndi.binary_erosion(asph)
im[edge] = [255, 0, 0]
im[(ed > 0) & (ed <= 7) & ~edge] = im[(ed > 0) & (ed <= 7) & ~edge] * 0.6 + np.array([255, 255, 0]) * 0.4
th = None
r0, c0 = int(cz * 10), int(cx * 10); n = int(cs * 10)
Image.fromarray(im[r0:r0 + n, c0:c0 + n].astype(np.uint8)).resize((1000, 1000), Image.NEAREST).save(out, quality=90)
# sample L along a cross-section
