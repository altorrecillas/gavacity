"""OpenStreetMap (Overpass JSON) loader → shapely geometries in world coords.

© OpenStreetMap contributors, ODbL 1.0 — https://www.openstreetmap.org/copyright
"""
import json
import numpy as np
from shapely.geometry import LineString, Polygon, MultiPolygon, Point
from shapely.ops import linemerge, polygonize, unary_union
from shapely.validation import make_valid
import geo

AREA_KEYS = ('building', 'landuse', 'natural', 'leisure', 'amenity', 'area:highway', 'place',
             'man_made', 'water', 'waterway', 'parking', 'aeroway', 'tourism', 'shop', 'railway', 'power')


class OSM:
    def __init__(self, path, x0, x1, z0, z1):
        d = json.load(open(path))
        els = d['elements']
        nid, lon, lat = [], [], []
        for e in els:
            if e['type'] == 'node':
                nid.append(e['id']); lon.append(e['lon']); lat.append(e['lat'])
        x, z = geo.ll_to_world(np.array(lon), np.array(lat))
        self.node_xy = {i: (float(a), float(b)) for i, a, b in zip(nid, x, z)}
        self.nodes = {}
        self.ways = {}
        self.rels = {}
        for e in els:
            if e['type'] == 'node':
                if e.get('tags'):
                    xx, zz = self.node_xy[e['id']]
                    if x0 <= xx <= x1 and z0 <= zz <= z1:
                        self.nodes[e['id']] = (xx, zz, e['tags'])
            elif e['type'] == 'way':
                self.ways[e['id']] = e
            elif e['type'] == 'relation':
                self.rels[e['id']] = e
        self.bounds = (x0, x1, z0, z1)
        self._rect = Polygon([(x0, z0), (x1, z0), (x1, z1), (x0, z1)])

    def way_coords(self, w):
        pts = [self.node_xy[n] for n in w['nodes'] if n in self.node_xy]
        return pts

    def way_in_bounds(self, w, margin=0.0):
        x0, x1, z0, z1 = self.bounds
        for n in w['nodes']:
            p = self.node_xy.get(n)
            if p and x0 - margin <= p[0] <= x1 + margin and z0 - margin <= p[1] <= z1 + margin:
                return True
        return False

    def is_closed_area(self, w):
        n = w['nodes']
        if len(n) < 4 or n[0] != n[-1]:
            return False
        t = w.get('tags', {})
        if t.get('area') == 'no':
            return False
        if t.get('area') == 'yes':
            return True
        if 'highway' in t and t.get('area') != 'yes':
            return False
        if t.get('barrier') or t.get('natural') in ('coastline', 'tree_row', 'cliff', 'ridge'):
            return False
        return any(k in t for k in AREA_KEYS)

    def lines(self, pred, clip=True):
        """Yield (tags, LineString) for ways matching predicate (not closed areas)."""
        for w in self.ways.values():
            t = w.get('tags')
            if not t or not pred(t):
                continue
            if not self.way_in_bounds(w, 200):
                continue
            pts = self.way_coords(w)
            if len(pts) < 2:
                continue
            ls = LineString(pts)
            if clip:
                ls = ls.intersection(self._rect.buffer(150))
                if ls.is_empty:
                    continue
            yield w['id'], t, ls

    def areas(self, pred):
        """Yield (id, tags, Polygon/MultiPolygon) for closed ways and multipolygon relations."""
        for w in self.ways.values():
            t = w.get('tags')
            if not t or not pred(t) or not self.is_closed_area(w):
                continue
            if not self.way_in_bounds(w, 50):
                continue
            pts = self.way_coords(w)
            if len(pts) < 4:
                continue
            p = Polygon(pts)
            if not p.is_valid:
                p = make_valid(p)
            p = p.intersection(self._rect)
            if p.is_empty or p.area < 0.5:
                continue
            yield ('w', w['id']), t, p
        for r in self.rels.values():
            t = r.get('tags')
            if not t or t.get('type') not in ('multipolygon', 'boundary') or not pred(t):
                continue
            outers, inners = [], []
            inb = False
            for m in r.get('members', []):
                if m['type'] != 'way' or m['ref'] not in self.ways:
                    continue
                w = self.ways[m['ref']]
                if not inb and self.way_in_bounds(w, 50):
                    inb = True
                pts = self.way_coords(w)
                if len(pts) < 2:
                    continue
                (inners if m.get('role') == 'inner' else outers).append(LineString(pts))
            if not inb or not outers:
                continue
            try:
                op = list(polygonize(unary_union(outers)))
                ip = list(polygonize(unary_union(inners))) if inners else []
            except Exception:
                continue
            if not op:
                continue
            g = unary_union(op)
            if ip:
                g = g.difference(unary_union(ip))
            g = make_valid(g).intersection(self._rect)
            if g.is_empty or g.area < 0.5:
                continue
            yield ('r', r['id']), t, g

    def points(self, pred):
        for i, (x, z, t) in self.nodes.items():
            if pred(t):
                yield i, x, z, t


def polys_of(g):
    """Flatten any geometry into a list of Polygons."""
    if g.is_empty:
        return []
    if isinstance(g, Polygon):
        return [g]
    if isinstance(g, MultiPolygon):
        return list(g.geoms)
    if hasattr(g, 'geoms'):
        out = []
        for gg in g.geoms:
            out.extend(polys_of(gg))
        return out
    return []


def lines_of(g):
    if g.is_empty:
        return []
    if isinstance(g, LineString):
        return [g]
    if hasattr(g, 'geoms'):
        out = []
        for gg in g.geoms:
            out.extend(lines_of(gg))
        return out
    return []
