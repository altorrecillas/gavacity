"""Buildings: Catastro parts (exact footprints + floors) enriched with OSM tags and
orthophoto roof colours, classified into roof types and facade styles."""
import glob, os, math, struct
import numpy as np
from shapely.geometry import Polygon, MultiPolygon, box
from shapely.ops import unary_union
from shapely.strtree import STRtree
from shapely.validation import make_valid
from shapely import contains_xy
import geo, catastro
import osm as osmmod

USE = {None: 0, '1_residential': 1, '2_agriculture': 2, '3_industrial': 3,
       '4_1_office': 4, '4_2_retail': 5, '4_3_publicServices': 6}
# roof types
R_FLAT, R_GABLE, R_HIP, R_FLAT_PLAIN, R_SHED = 0, 1, 2, 3, 4
# facade styles
S_OLD, S_BRICK, S_MODERN, S_VILLA, S_INDUSTRIAL, S_COMMERCIAL, S_RURAL, S_CIVIC, S_CHURCH = range(9)


def load_catastro(raw, region):
    """Return list of dict pieces (dissolved per building/floors) within region polygon."""
    rx0, rz0, rx1, rz1 = region.bounds
    pieces = []
    binfo = {}
    for d in sorted(glob.glob(os.path.join(raw, 'catastro/m*'))):
        code = os.path.basename(d)[1:]
        bpath = glob.glob(os.path.join(d, '*.building.gml'))[0]
        ppath = glob.glob(os.path.join(d, '*.buildingpart.gml'))[0]
        for bid, info in catastro.parse_buildings(bpath).items():
            info.pop('polys', None)
            binfo[bid] = info
        groups = {}
        for p in catastro.parse_parts(ppath):
            if p['floors'] <= 0:
                continue
            for ext, holes in p['polys']:
                ex = np.array(ext); x, z = geo.utm_to_world(ex[:, 0], ex[:, 1])
                if x.max() < rx0 or x.min() > rx1 or z.max() < rz0 or z.min() > rz1:
                    continue
                hs = []
                for h in holes:
                    hh = np.array(h); hx, hz = geo.utm_to_world(hh[:, 0], hh[:, 1]); hs.append(list(zip(hx, hz)))
                poly = Polygon(list(zip(x, z)), hs)
                if not poly.is_valid:
                    poly = make_valid(poly)
                groups.setdefault((p['building'], p['floors']), []).append(poly)
        for (bid, floors), polys in groups.items():
            g = unary_union(polys) if len(polys) > 1 else polys[0]
            for pg in osmmod.polys_of(g):
                pg = pg.buffer(0)
                if pg.area < 2.0:
                    continue
                pieces.append({'bid': bid, 'floors': floors, 'poly': pg, 'muni': code})
    return pieces, binfo


def osm_buildings(o):
    out = []
    for key, t, g in o.areas(lambda t: 'building' in t and t.get('building') not in ('no', 'roof') or 'building:part' in t):
        for pg in osmmod.polys_of(g):
            out.append((t, pg))
    return out


def obb(poly):
    r = poly.minimum_rotated_rectangle
    if r.geom_type != 'Polygon':
        return None
    c = list(r.exterior.coords)[:4]
    e1 = (c[1][0] - c[0][0], c[1][1] - c[0][1]); e2 = (c[2][0] - c[1][0], c[2][1] - c[1][1])
    l1, l2 = math.hypot(*e1), math.hypot(*e2)
    if l1 < 0.01 or l2 < 0.01:
        return None
    if l1 >= l2:
        ang = math.atan2(e1[1], e1[0]); L, W = l1, l2
    else:
        ang = math.atan2(e2[1], e2[0]); L, W = l2, l1
    cx = sum(p[0] for p in c) / 4; cz = sum(p[1] for p in c) / 4
    return cx, cz, ang, L, W, r.area


def roof_colour(ortho, poly):
    """Median orthophoto colour of the polygon interior (eroded to dodge lean/edges)."""
    p = poly.buffer(-1.0)
    if p.is_empty or p.area < 4:
        p = poly.buffer(-0.3)
    if p.is_empty:
        p = poly
    minx, minz, maxx, maxz = p.bounds
    step = 1.0 if p.area < 4000 else max(1.0, math.sqrt(p.area / 4000))
    xs = np.arange(minx + step / 2, maxx, step); zs = np.arange(minz + step / 2, maxz, step)
    if len(xs) == 0 or len(zs) == 0:
        c = p.representative_point(); return ortho.sample(np.array([c.x]), np.array([c.y]))[0]
    X, Z = np.meshgrid(xs, zs)
    m = contains_xy(p, X.ravel(), Z.ravel())
    if m.sum() < 3:
        c = p.representative_point(); return ortho.sample(np.array([c.x]), np.array([c.y]))[0]
    cols = ortho.sample(X.ravel()[m], Z.ravel()[m]).astype(np.float32)
    return np.median(cols, axis=0).astype(np.uint8)


def is_tile_colour(c):
    r, g, b = [int(v) for v in c]
    return r > g + 12 and r > b + 25 and r > 95


def classify(piece, info, otags, rc):
    floors = piece['floors']; poly = piece['poly']; area = poly.area
    use = info.get('use') if info else None
    year = (info or {}).get('year') or 0
    btag = (otags or {}).get('building', '')
    amen = (otags or {}).get('amenity', '')
    o = obb(poly)
    rect = (area / o[5]) if o else 0
    tile = is_tile_colour(rc)
    roof = R_FLAT
    style = S_MODERN
    # facade style
    if btag in ('church', 'chapel', 'cathedral') or amen == 'place_of_worship':
        style = S_CHURCH
    elif use == '3_industrial' or btag in ('industrial', 'warehouse', 'manufacture'):
        style = S_INDUSTRIAL
    elif use == '2_agriculture' or btag in ('barn', 'farm_auxiliary', 'greenhouse', 'shed', 'stable'):
        style = S_RURAL
    elif use in ('4_1_office', '4_2_retail') or btag in ('retail', 'commercial', 'office', 'supermarket'):
        style = S_COMMERCIAL
    elif use == '4_3_publicServices' or btag in ('school', 'public', 'civic', 'hospital', 'sports_hall', 'university', 'kindergarten', 'train_station'):
        style = S_CIVIC
    elif use == '1_residential' or not use:
        if floors <= 3 and (info or {}).get('dwellings', 0) <= 2 and area < 450:
            style = S_VILLA if (year == 0 or year >= 1955) else S_OLD
        elif year and year < 1950:
            style = S_OLD
        elif year and year < 1985:
            style = S_BRICK
        else:
            style = S_MODERN
    # roof type
    if style in (S_VILLA, S_OLD, S_RURAL, S_CHURCH) and tile and rect > 0.78 and o and o[4] < 22 and floors <= 4:
        roof = R_HIP if (o[3] / max(o[4], 0.1) < 1.7 and style == S_VILLA) else R_GABLE
    elif style in (S_INDUSTRIAL, S_RURAL) and rect > 0.85 and o and 8 < o[4] < 60 and floors <= 2:
        roof = R_GABLE if area < 6000 else R_FLAT_PLAIN
    elif style in (S_INDUSTRIAL, S_COMMERCIAL) or (floors == 1 and area > 600):
        roof = R_FLAT_PLAIN
    else:
        roof = R_FLAT
    return roof, style, o


def building_height(floors, style, area, roof):
    if style == S_INDUSTRIAL or style == S_RURAL:
        if floors == 1:
            return 8.5 if area > 1500 else (6.5 if area > 300 else 4.2)
        return 4.5 + (floors - 1) * 3.6
    if style == S_CIVIC and floors <= 2 and area > 800:
        return 9.0 if floors == 1 else 10.5
    if style == S_CHURCH:
        return max(12.0, floors * 4.5)
    if style == S_COMMERCIAL and floors == 1:
        return 5.5 if area > 500 else 4.2
    ground = 3.9 if floors >= 3 else 3.2
    h = ground + (floors - 1) * 3.0
    if roof == R_FLAT:
        h += 1.0   # parapet / terrace railing
    return h
