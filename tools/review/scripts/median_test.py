import sys, pickle
sys.argv = ['build_map.py', '/media/alejandro/WDBLACK4T/GavaNite/cache/raw', '/media/alejandro/WDBLACK4T/GavaNite/assets/map', 'none']
sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
src = open('/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild/build_map.py').read()
exec(src)
from shapely.geometry import box
from PIL import Image, ImageDraw
G = pickle.load(open(os.path.join(CACHE, 'vectors_geo.pkl'), 'rb'))
cx, cz, half = -1650, -1136, 60
A = G['asphalt'].intersection(box(cx - 200, cz - 200, cx + 200, cz + 200))
LID = load_lidar(); LV = get_lowveg(); CT = get_ct1m()
import ct1m as ct1m_mod
CTs = {k: [it for it in v if it[0] != 'pt' and (abs(it[1][:, 0] - cx) < 200).any() and (abs(it[1][:, 2] - cz) < 200).any()] for k, v in CT.items() if k.startswith('VEG_07')}
meds = ct1m_medians(CTs, A, LV, LID)
print('medians', len(meds), [(round(m[1].length, 1), round(m[2], 2)) for m in meds][:20])
im = Image.open('jc_top.jpg').convert('RGB')    # centre -1640 -1150 half 40
N = im.size[0]; S = N / 80.0; d = ImageDraw.Draw(im)
P = lambda x, z: ((x + 1680) * S, (z + 1190) * S)
for poly, cl, w in meds:
    d.polygon([P(x, z) for x, z in poly.exterior.coords], outline=(255, 0, 255))
    d.line([P(x, z) for x, z in cl.coords], fill=(0, 255, 0), width=2)
im.save('jc_medians.jpg', quality=90)
