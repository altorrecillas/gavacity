import sys, pickle
sys.argv = ['build_map.py', '/media/alejandro/WDBLACK4T/GavaNite/cache/raw', '/media/alejandro/WDBLACK4T/GavaNite/assets/map', 'none']
sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
exec(open('/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild/build_map.py').read())
from shapely.geometry import Point
import ct1m as ct1m_mod
G = pickle.load(open(os.path.join(CACHE, 'vectors_geo.pkl'), 'rb'))
LID = load_lidar(); LV = get_lowveg(); CT = get_ct1m()
p = Point(-1650, -1136)
lns = [ln for ln in ct1m_mod.lines2d(CT, ('VEG_07',)) if ln.distance(p) < 30]
for ln in lns:
    print('line len %.1f npts %d dist %.1f' % (ln.length, len(ln.coords), ln.distance(p)))
CTs = {'VEG_07X': [('ln', np.c_[np.asarray(ln.coords)[:, 0], np.zeros(len(ln.coords)), np.asarray(ln.coords)[:, 1]]) for ln in lns]}
print([(round(m[1].length, 1), m[2]) for m in ct1m_medians(CTs, G['asphalt'], LV, LID)])
