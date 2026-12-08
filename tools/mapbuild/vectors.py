"""Street network, sidewalks/curbs, ground-material areas, crossings, rail and point features.

All geometry in world coordinates (metres, +x east, +z south).
"""
import math
import numpy as np
import shapely
from shapely.geometry import LineString, Polygon, MultiPolygon, Point, box
from shapely.ops import unary_union, linemerge
from shapely.strtree import STRtree
import osm as osmmod

# ---- road classes ----
RC = {
    'motorway': 1, 'motorway_link': 1, 'trunk': 2, 'trunk_link': 2, 'primary': 3, 'primary_link': 3,
    'secondary': 4, 'secondary_link': 4, 'tertiary': 5, 'tertiary_link': 5, 'residential': 6, 'unclassified': 6,
    'road': 6, 'service': 7, 'living_street': 8, 'pedestrian': 9, 'footway': 10, 'steps': 10, 'corridor': 10,
    'track': 11, 'cycleway': 12, 'path': 13, 'bridleway': 13, 'busway': 7,
}
MOTOR = {1, 2, 3, 4, 5, 6, 7}
# default carriageway width (m) per class (two-way)
BASE_W = {1: 10.5, 2: 9.0, 3: 8.0, 4: 7.5, 5: 7.0, 6: 6.0, 7: 3.8, 8: 5.5, 9: 6.0, 10: 2.2, 11: 3.2, 12: 2.4, 13: 1.4}
PARKING_W = {3: 4.0, 4: 4.0, 5: 3.0, 6: 2.4}
SIDEWALK_W = {3: 3.6, 4: 3.2, 5: 2.9, 6: 2.4, 7: 0.0}

# ground material ids (shared with the JS painter / terrain shader)
M = dict(NONE=0, ASPHALT=1, PAVING=2, SIDEWALK=3, GRASS=4, PARK=5, FOREST=6, SCRUB=7, SAND=8, BEACH=9,
         FARMLAND=10, DIRT=11, GRAVEL=12, WATER=13, PITCH_TURF=14, PITCH_CLAY=15, TARTAN=16, PARKING=17,
         INDUSTRIAL=18, RAIL=19, CEMETERY=20, PLAYGROUND=21, CONSTRUCTION=22, ORCHARD=23, GREENHOUSE=24,
         PLAZA=25, COURT=26, MARSH=27, ROCK=28)


def _f(v, d=None):
    try:
        return float(str(v).split(';')[0].replace(',', '.').replace('m', '').strip())
    except (ValueError, TypeError):
        return d


def road_width(cls, t, urban):
    w = _f(t.get('width'))
    if w and 1.0 < w < 40:
        return w, 0.0
    lanes = _f(t.get('lanes'))
    oneway = t.get('oneway') in ('yes', '1', '-1') or t.get('junction') == 'roundabout'
    if lanes and cls in MOTOR and lanes < 9:
        w = lanes * (3.5 if cls <= 2 else 3.2)
        if cls <= 2:
            w += 2.5
    else:
        w = BASE_W.get(cls, 3.0)
        if oneway and cls in (3, 4, 5, 6):
            w *= 0.62
        if oneway and cls in (1, 2):
            w = 9.0
    hw = t.get('highway', '')
    if hw.endswith('_link'):
        w = min(w, 6.0)
    park = PARKING_W.get(cls, 0.0) if urban and t.get('junction') != 'roundabout' else 0.0
    if oneway and park:
        park *= 0.6
    return w + park, park


def material_for_area(t):
    lu, nat, lei, am = t.get('landuse'), t.get('natural'), t.get('leisure'), t.get('amenity')
    surf = t.get('surface', '')
    if t.get('area:highway') or (t.get('highway') in ('pedestrian', 'footway') and t.get('area') == 'yes') or t.get('place') == 'square':
        return M['PLAZA'], 9
    if lei == 'swimming_pool' or am == 'fountain':
        return None, 0
    if nat == 'water' or t.get('water') or lu in ('reservoir', 'basin') or t.get('waterway') == 'riverbank':
        return M['WATER'], 12
    if nat == 'wetland':
        return M['MARSH'], 4
    if lei == 'pitch' or lei == 'track':
        if lei == 'track' or surf in ('tartan', 'rubber', 'acrylic'):
            return M['TARTAN'], 10
        if surf in ('clay', 'dirt', 'sand', 'earth', 'gravel') or t.get('sport') in ('tennis', 'boules', 'petanque') and surf not in ('asphalt', 'concrete', 'artificial_turf', 'grass'):
            return M['PITCH_CLAY'], 10
        if surf in ('asphalt', 'concrete', 'paved') or t.get('sport') in ('basketball', 'skateboard', 'multi', 'handball', 'futsal'):
            return M['COURT'], 10
        return M['PITCH_TURF'], 10
    if lei == 'playground':
        return M['PLAYGROUND'], 9
    if am == 'parking' or t.get('parking') or am == 'bicycle_parking' and t.get('area') == 'yes':
        if t.get('parking') in ('underground', 'multi-storey', 'rooftop'):
            return None, 0
        return M['PARKING'], 8
    if nat == 'beach' or nat == 'sand' or lu == 'beach':
        return M['BEACH'], 6
    if lei in ('park', 'garden', 'dog_park') or lu in ('village_green', 'recreation_ground'):
        return M['PARK'], 5
    if lu in ('grass', 'meadow', 'flowerbed') or nat == 'grassland' or lei in ('golf_course', 'recreation_ground'):
        return M['GRASS'], 5
    if lu == 'forest' or nat == 'wood':
        return M['FOREST'], 3
    if nat in ('scrub', 'heath'):
        return M['SCRUB'], 3
    if nat in ('bare_rock', 'scree', 'cliff', 'rock'):
        return M['ROCK'], 3
    if lu in ('farmland', 'farmyard', 'allotments', 'plant_nursery'):
        return M['FARMLAND'], 2
    if lu in ('orchard', 'vineyard'):
        return M['ORCHARD'], 2
    if lu == 'greenhouse_horticulture':
        return M['GREENHOUSE'], 2
    if lu == 'cemetery' or am == 'grave_yard':
        return M['CEMETERY'], 4
    if lu in ('construction', 'brownfield', 'greenfield', 'landfill', 'quarry'):
        return M['CONSTRUCTION'], 3
    if lu == 'railway':
        return M['RAIL'], 3
    if lu in ('industrial', 'commercial', 'retail') :
        return M['INDUSTRIAL'], 1
    if am in ('school', 'college', 'university', 'kindergarten', 'hospital'):
        return M['PAVING'], 4
    return None, 0


def ring_list(poly):
    out = []
    for p in osmmod.polys_of(poly):
        out.append([np.asarray(p.exterior.coords)[:-1]] + [np.asarray(r.coords)[:-1] for r in p.interiors])
    return out


def grid_split(geom, cell=8.0):
    """Split polygons on an axis-aligned grid (so draped geometry follows the 4 m terrain)."""
    parts = []
    for p in osmmod.polys_of(geom):
        minx, minz, maxx, maxz = p.bounds
        i0, i1 = int(math.floor(minx / cell)), int(math.floor(maxx / cell))
        j0, j1 = int(math.floor(minz / cell)), int(math.floor(maxz / cell))
        boxes = [box(i * cell, j * cell, (i + 1) * cell, (j + 1) * cell) for j in range(j0, j1 + 1) for i in range(i0, i1 + 1)]
        if not boxes:
            continue
        inter = shapely.intersection(np.array(boxes, dtype=object), p)
        for g in inter:
            if g is None or g.is_empty:
                continue
            for q in osmmod.polys_of(g):
                if q.area > 0.02:
                    parts.append(q)
    return parts


def triangulate(parts):
    """Constrained Delaunay triangulation → float32 array [ntri*3, 2]."""
    tris = []
    if not parts:
        return np.zeros((0, 2), np.float32)
    res = shapely.constrained_delaunay_triangles(np.array(parts, dtype=object))
    for g in res:
        if g is None or g.is_empty:
            continue
        for t in g.geoms:
            c = np.asarray(t.exterior.coords)[:3]
            tris.append(c)
    if not tris:
        return np.zeros((0, 2), np.float32)
    return np.concatenate(tris).astype(np.float32)
