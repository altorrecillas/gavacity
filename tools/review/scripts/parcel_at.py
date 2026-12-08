import sys, os
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
import numpy as np
from shapely.geometry import Polygon, Point
import catastro, geo
x, z, rad = float(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3])
for ref, polys in catastro.parse_parcels('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/catastro/p08088/A.ES.SDGC.CP.08088.cadastralparcel.gml'):
    for ext, holes in polys:
        e = np.array(ext); wx, wz = geo.utm_to_world(e[:, 0], e[:, 1])
        if abs(wx.mean() - x) > 80 or abs(wz.mean() - z) > 80:
            continue
        p = Polygon(list(zip(wx, wz)))
        d = p.distance(Point(x, z))
        if d < rad:
            print(ref, round(d, 1), round(p.area), round(p.centroid.x, 1), round(p.centroid.y, 1))
