"""Street-name plates at the corners, for the props pack (build_map.py step_props).

Source: OpenStreetMap (ODbL) street names (highway ways with name=*), Catastro footprints and the walls pack
(AMB 1:1000 / OSM) for the surfaces they hang on.

What hangs where follows Street View captures of the corners (2026, tools/review/scripts/corner_poses.py):
  - Gavà: a red enamel-style plate (white rim, "Carrer de" small over the name in capitals), about 0.56 x 0.28 m,
    on the corner building's facade some 0.3 m from its edge, its centre at 2.75 m; where the house stands back
    behind a garden, on the garden wall at the corner, its top just under the coping (walls lower than 0.75 m
    over the street are skipped).
  - Viladecans: a navy plate, about 0.5 x 0.38 m, "Carrer" over "dels Pensaments" centred in white, a white strip
    with the town's mark at the foot; on facades and garden walls alike.
  - every street is named on each side at each junction, on the facade that runs along it near the corner; the
    plates spread over the corners (one per corner first), a corner building often carries both names.
  - Castelldefels: a white plate, about 0.5 x 0.31 m, a dark band along the top, "Avinguda" small over the name in
    dark capitals, centred.
  - Viladecans and Castelldefels: where a corner has no facade or garden wall (open blocks, Passeig Garbí) the plate
    stands on a post at the kerb, both faces lettered (name_post + two plates back to back). Not seen in Gavà.

Output: (x, z, heading, TYPES[style], param = entry index * 4 + style, dy); the pack meta lists the entries
(streetNames: [name, style], one per name and town style). heading: local +z (the plate's face) toward the street,
as for the bus stops.
"""
import math
import re
import collections
import numpy as np
from shapely.geometry import Point, LineString
from shapely.strtree import STRtree
from shapely.prepared import prep
from signals import unit, right

STREETS = {'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'pedestrian'}
STYLES = {'Gavà': 0, 'Viladecans': 1, 'Castelldefels': 2}
TYPES = ['street_name', 'street_name_v', 'street_name_c']   # plate shapes per style (src/world/signalModels.js)
PLATE_W = 0.56
FACADE_Y = 2.75            # plate centre over the sidewalk on a facade
POST_Y = 2.35              # plate centre on a corner post
REACH = 14.0               # street centreline to the facade / wall, m
STEP = 0.5
WALL_KINDS = (0, 1, 3)     # wall, tàpia, fence (walls pack types; retaining walls have their own top)
WALL_THICK = {0: 0.25, 1: 0.35, 3: 0.0}   # as drawn (src/world/streets.worker.js THICK): the plate hangs on the face


def split_name(name):
    """'Carrer de la Mare de Déu de Montserrat' -> ('Carrer de la', 'Mare de Déu de Montserrat')."""
    m = re.match(r"^((?:Carrer|Plaça|Placeta|Avinguda|Camí|Passatge|Passeig|Carretera|Rambla|Ronda|Travessia|Parc|Via|Riera|Baixada|Pujada)"
                 r"(?: (?:de la|de les|dels|del|de l'|de|d'))?)\s*(.+)$", name)
    if not m:
        return '', name
    return m.group(1), m.group(2)


PLATE_H = {0: 0.28, 1: 0.38, 2: 0.31}       # per style (src/world/streetNames.js PLATE)


def place(O, bpolys, btree, sw, asph, walls, tsample, rng, log=print):
    """walls: the walls pack (pack.load) or None; tsample(x, z): the game's terrain height. Returns (props, names)."""
    stats = collections.Counter()
    towns = [(t.get('name'), prep(g)) for _, t, g in O.areas(lambda t: t.get('boundary') == 'administrative' and t.get('admin_level') == '8')]

    def town(x, z):
        q = Point(x, z)
        return next((nm for nm, g in towns if g.contains(q)), None)

    # surfaces: building outlines and garden walls, as lines
    segs, kinds, tops, thick = [], [], [], []
    for p in bpolys:
        for ring in [p.exterior] if p.geom_type == 'Polygon' else [g.exterior for g in p.geoms]:
            segs.append(LineString(ring.coords)); kinds.append('b'); tops.append(0.0); thick.append(0.0)
    nb = len(segs)
    if walls is not None:
        P = walls['arrays']['pts'].reshape(-1, 4); R = walls['arrays']['walls'].reshape(-1, 4)
        for s, n, kind, _ in R:
            if kind in WALL_KINDS and n >= 2:
                run = P[s:s + n]
                h = float(np.median(run[:, 2]))
                if h >= 0.6:
                    segs.append(LineString(run[:, :2])); kinds.append('w'); tops.append(h); thick.append(WALL_THICK[int(kind)])
    tree = STRtree(segs)
    log('street names: surfaces', nb, 'buildings,', len(segs) - nb, 'walls')

    def cast(cx, cz, px, pz):
        """First building face / wall along (px, pz) from (cx, cz) within REACH: (distance, 'b'|'w', top) or None."""
        ray = LineString([(cx, cz), (cx + px * REACH, cz + pz * REACH)])
        best = None
        for j in tree.query(ray, predicate='intersects'):
            x = ray.intersection(segs[j])
            if x.is_empty:
                continue
            pts = [x] if x.geom_type == 'Point' else [g for g in getattr(x, 'geoms', []) if g.geom_type == 'Point'] or [Point(c) for c in getattr(x, 'coords', [])]
            for q in pts:
                d = (q.x - cx) * px + (q.y - cz) * pz - thick[j] / 2      # the wall's near face
                if d > 0.3 and (best is None or d < best[0]):
                    best = (d, kinds[j], tops[j])
        return best

    def kerb_d(cx, cz, px, pz):
        """Centreline to the kerb along (px, pz), or None."""
        if not asph.contains(Point(cx, cz)):
            return None
        t = 0.0
        while t < 15.0:
            t += 0.25
            if not asph.contains(Point(cx + px * t, cz + pz * t)):
                return t
        return None

    def post_spot(jx, jz, a, p):
        """A post on the sidewalk just past the kerb's curve at the corner: (s, x, z, dy) or None."""
        prev = None
        s = 2.0
        while s <= 16.0:
            k = kerb_d(jx + a[0] * s, jz + a[1] * s, p[0], p[1])
            if k is not None and prev is not None and abs(k - prev) < 0.2:
                sp = s + 0.5
                k2 = kerb_d(jx + a[0] * sp, jz + a[1] * sp, p[0], p[1])
                if k2 is None:
                    return None
                x, z = jx + a[0] * sp + p[0] * (k2 + 0.45), jz + a[1] * sp + p[1] * (k2 + 0.45)
                q = Point(x, z)
                if not sw.contains(q) or any(bpolys[j].contains(q) for j in btree.query(q)):
                    return None
                return sp, x, z, 0.14
            prev = k
            s += STEP
        return None

    # junctions: nodes where differently named streets meet; a ray per incident way, its direction 8 m along it
    inc = collections.defaultdict(list)
    for w in O.ways.values():
        t = w.get('tags', {})
        if t.get('highway') in STREETS and t.get('name') and t.get('area') != 'yes':
            ns = [n for n in w['nodes'] if n in O.node_xy]
            for i, nd in enumerate(ns):
                for step in (-1, 1):
                    acc, k, prev = 0.0, i, O.node_xy[nd]
                    while 0 <= k + step < len(ns) and acc < 8.0:
                        k += step
                        q = O.node_xy[ns[k]]; acc += math.hypot(q[0] - prev[0], q[1] - prev[1]); prev = q
                    if k != i:
                        inc[nd].append((t['name'], prev))
    names, nidx = [], {}
    out = []
    placed = collections.defaultdict(list)       # 8 m cell -> [(x, z, name)]: no two plates on one spot
    x0, x1, z0, z1 = O.bounds
    for nd, lst in inc.items():
        if len({nm for nm, _ in lst}) < 2:
            continue
        jx, jz = O.node_xy[nd]
        if not (x0 <= jx <= x1 and z0 <= jz <= z1):
            continue
        rays = []
        for nm, (qx, qz) in lst:
            d = unit(qx - jx, qz - jz)
            rays.append((math.atan2(d[1], d[0]), nm, d))
        rays.sort()
        cand = []                                   # (s0, corner, (name, side), plate)
        for i, (ang, nm, a) in enumerate(rays):
            for nb_i in (i - 1, (i + 1) % len(rays)):
                b = rays[nb_i][2]
                gap = abs((rays[nb_i][0] - ang + math.pi) % (2 * math.pi) - math.pi)
                if gap < math.radians(20) or gap > math.radians(160):
                    continue
                corner = tuple(sorted((i, nb_i % len(rays))))
                r = right(a)
                sg = 1.0 if r[0] * b[0] + r[1] * b[1] > 0 else -1.0
                p = (r[0] * sg, r[1] * sg)
                hit = None
                prevd = None
                s = 2.0
                while s <= 22.0:
                    cx, cz = jx + a[0] * s, jz + a[1] * s
                    h = cast(cx, cz, p[0], p[1])
                    if h is not None and prevd is not None and abs(h[0] - prevd[0]) < 0.3 and h[1] == prevd[1]:
                        hit = (s - STEP, prevd)
                        break
                    prevd = h
                    s += STEP
                if hit is None:
                    post = post_spot(jx, jz, a, p)
                    if post is None:
                        stats['side without a facade, wall or sidewalk near the corner'] += 1
                        continue
                    sp_, wx, wz, dy_ = post
                    axis = a if a[0] > 0 or (a[0] == 0 and a[1] > 0) else (-a[0], -a[1])
                    side = 1 if (p[0] * axis[1] - p[1] * axis[0]) > 0 else -1
                    cand.append((sp_ + 100.0, corner, (nm, side), (wx, wz, math.atan2(p[0], -p[1]), 'post', POST_Y, dy_)))
                    continue
                s0, (d0, kind, top) = hit
                sp = s0 + 0.3 + PLATE_W / 2               # plate centre along the street
                cx, cz = jx + a[0] * sp, jz + a[1] * sp
                h = cast(cx, cz, p[0], p[1])
                if h is None or abs(h[0] - d0) > 0.4:
                    stats['facade too short'] += 1
                    continue
                d, kind, top = h
                wx, wz = cx + p[0] * d, cz + p[1] * d
                ox, oz = wx - p[0] * 0.6, wz - p[1] * 0.6      # the sidewalk in front of it
                if asph.contains(Point(ox, oz)) and d < 3.0:
                    stats['on the carriageway'] += 1
                    continue
                # the side of the street: p against the street's axis (a or -a, whichever way the ray runs)
                axis = a if a[0] > 0 or (a[0] == 0 and a[1] > 0) else (-a[0], -a[1])
                side = 1 if (p[0] * axis[1] - p[1] * axis[0]) > 0 else -1
                hd = math.atan2(p[0], -p[1])
                if kind == 'b':
                    y, dy = FACADE_Y, (0.14 if sw.contains(Point(ox, oz)) else 0.0)
                else:
                    # a garden wall: just under its coping, which the game draws at the lower ground beside the wall
                    # + its height (src/world/streets.worker.js); y is then the plate's top over the street side
                    g_in, g_out = (float(v) for v in tsample([wx + p[0] * 0.6, wx - p[0] * 0.6], [wz + p[1] * 0.6, wz - p[1] * 0.6]))
                    g0 = float(tsample([wx], [wz])[0])
                    y, dy = min(g_in, g_out) + top - 0.04 - g0, 0.0
                    if y < 0.75:
                        stats['garden wall too low for a plate'] += 1
                        continue
                cand.append((s0, corner, (nm, side), (wx, wz, hd, kind, y, dy)))
        # each street side named once, spread over the corners: first one plate per corner (nearest first), then
        # the sides still unnamed on corners that already carry one
        cand.sort(key=lambda c: c[0])
        done, used, pick = set(), set(), []
        for spread in (True, False):
            for s0, corner, k, plate in cand:
                if k in done or (spread and corner in used):
                    continue
                done.add(k); used.add(corner); pick.append((k, plate))
        for (nm, side), (wx, wz, hd, kind, y, dy) in pick:
            tw = town(wx, wz)
            if tw not in STYLES:
                stats['outside the three towns'] += 1
                continue
            st = STYLES[tw]
            if kind == 'post' and st == 0:
                stats['post corner (Gavà: none seen)'] += 1
                continue
            # junction nodes a few metres apart name the same corner twice: one plate per name within 6 m, and
            # none overlapping another
            ck = (int(wx // 8), int(wz // 8))
            near = [q for i in (-1, 0, 1) for j in (-1, 0, 1) for q in placed[(ck[0] + i, ck[1] + j)]]
            if any(math.hypot(qx - wx, qz - wz) < (6.0 if qn == nm else 0.7) for qx, qz, qn in near):
                stats['same name or plate close by'] += 1
                continue
            placed[ck].append((wx, wz, nm))
            if (nm, st) not in nidx:
                nidx[(nm, st)] = len(names); names.append([nm, st])
            prm = float(nidx[(nm, st)] * 4 + st)
            # the model hangs the plate's centre at FACADE_Y; garden walls and posts lower it through dy
            if kind == 'post':
                fx, fz = math.sin(hd), -math.cos(hd)          # toward the wall side (p)
                out.append((wx, wz, hd, 'name_post', 0.0, dy))
                out.append((wx - fx * 0.032, wz - fz * 0.032, hd, TYPES[st], prm, dy + (y - FACADE_Y)))
                out.append((wx + fx * 0.032, wz + fz * 0.032, hd + math.pi, TYPES[st], prm, dy + (y - FACADE_Y)))
            elif kind == 'w':
                cy = min(y - PLATE_H[st] / 2, 2.4)            # centre: the plate's top at the coping
                out.append((wx, wz, hd, TYPES[st], prm, dy + (cy - FACADE_Y)))
            else:
                out.append((wx, wz, hd, TYPES[st], prm, dy + (y - FACADE_Y)))
            stats[f'plate on {dict(b="facade", w="wall", post="post")[kind]} ({tw})'] += 1
    log('street names', len(names), 'names,', len(out), 'plates', dict(stats))
    return out, names
