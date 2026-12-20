"""Map QA on a vectors_geo.pkl (the geometry the 'vectors' build step leaves in the cache): how much of the motor
road axes lies inside the sidewalk polygon, and what the carriageway looks like (area, holes = islands by size).
With a second pickle, what changed between the two: carriageway gained and lost, as a list of pieces to look at.
    PYTHONPATH=tools/pylibs python3 tools/review/suelo/mide.py <geo.pkl> [<geo_antes.pkl> [cambios.json]]
"""
import sys, pickle, json
import numpy as np
import shapely
from shapely.ops import unary_union


def carga(p):
    G = pickle.load(open(p, 'rb'))
    return G


def polys(g):
    return [p for p in getattr(g, 'geoms', [g]) if p.geom_type == 'Polygon' and not p.is_empty]


def mide(G, nombre):
    sw, asf = G['sidewalk'], G['asphalt']
    shapely.prepare(sw)
    tot = mal = 0.0
    por = {}
    runs = []
    for r in G['roads']:
        ln, cls, flags = r[0], r[1], r[3]
        if not (1 <= cls <= 7) or (flags & 6) or (flags & 32):
            continue
        tot += ln.length
        if not sw.intersects(ln):
            continue
        c = ln.intersection(sw)
        if c.is_empty:
            continue
        mal += c.length
        por[cls] = por.get(cls, 0) + c.length
        for l in getattr(c, 'geoms', [c]):
            if l.geom_type == 'LineString' and l.length >= 3:
                m = l.interpolate(0.5, normalized=True)
                runs.append((round(l.length, 1), cls, round(m.x, 1), round(m.y, 1)))
    holes = [h for p in polys(asf) for h in p.interiors]
    ha = np.array([shapely.Polygon(h).area for h in holes]) if holes else np.zeros(0)
    print(f'{nombre}: calzada {asf.area / 1e4:.1f} ha · acera {sw.area / 1e4:.1f} ha · ejes {tot / 1000:.1f} km, sobre acera {mal / 1000:.2f} km ({100 * mal / tot:.2f} %) · tramos de 3 m o más: {len(runs)}, de 8 m o más: {sum(1 for r in runs if r[0] >= 8)}')
    print('   por clase (m):', {k: int(v) for k, v in sorted(por.items())})
    print(f'   islas (huecos de la calzada): {len(ha)} · de menos de 4 m2: {(ha < 4).sum()} · 4-14: {((ha >= 4) & (ha < 14)).sum()} · 14-40: {((ha >= 14) & (ha < 40)).sum()} · más: {(ha >= 40).sum()}')
    return runs


if __name__ == '__main__':
    G = carga(sys.argv[1])
    runs = mide(G, 'ahora')
    if len(sys.argv) > 2:
        G0 = carga(sys.argv[2])
        mide(G0, 'antes')
        gan = G['asphalt'].difference(G0['asphalt'].buffer(0.05))
        per = G0['asphalt'].difference(G['asphalt'].buffer(0.05))
        out = {'ganado': [], 'perdido': []}
        for nom, g in (('ganado', gan), ('perdido', per)):
            ps = [p for p in polys(g) if p.area >= 1.0]
            print(f'   calzada {nom}: {sum(p.area for p in ps):.0f} m2 en {len(ps)} piezas de 1 m2 o más (de 20 m2 o más: {sum(1 for p in ps if p.area >= 20)})')
            for p in sorted(ps, key=lambda q: -q.area):
                c = p.representative_point()
                out[nom].append([round(p.area, 1), round(c.x, 1), round(c.y, 1)])
        if len(sys.argv) > 3:
            json.dump(out, open(sys.argv[3], 'w'))
    else:
        for r in sorted(runs, reverse=True)[:15]:
            print('  ', r)
