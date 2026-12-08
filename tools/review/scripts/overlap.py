import os, sys, pickle
sys.path.insert(0, os.environ['GAVA_PYLIBS']); sys.path.insert(0, os.environ['GAVA_TOOLS'])
from shapely.geometry import Point
from shapely.strtree import STRtree
pieces, binfo = pickle.load(open('raw/_cache/catastro.pkl', 'rb'))
p = Point(-1250, -1388).buffer(25)
near = [pc for pc in pieces if pc['poly'].intersects(p)]
for pc in near:
    print(pc['bid'], pc['floors'], pc['muni'], round(pc['poly'].area, 1))
# global overlap stats
polys = [pc['poly'] for pc in pieces]
tree = STRtree(polys)
ov = 0; ovarea = 0; ex = []
for i, a in enumerate(polys):
    for j in tree.query(a, predicate='intersects'):
        if j <= i: continue
        inter = a.intersection(polys[j]).area
        if inter > 0.5:
            ov += 1; ovarea += inter
            if len(ex) < 8: ex.append((pieces[i]['bid'], pieces[i]['floors'], pieces[j]['bid'], pieces[j]['floors'], round(inter, 1)))
print('overlapping pairs', ov, 'area', int(ovarea)); print(ex)
