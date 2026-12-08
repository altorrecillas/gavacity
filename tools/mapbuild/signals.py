"""Traffic lights and traffic signs for the props pack (build_map.py step_props).

Sources: OpenStreetMap (ODbL): highway=traffic_signals (+ traffic_signals:direction), crossing=traffic_signals,
highway=give_way / stop, traffic_sign=ES:*. Positions are snapped to the zebra crossings painted in the game (AMB
1:1000 COM_51 or OSM, vectors pack 'crossings') and set back from the kerb found by walking out of the asphalt.

What stands where follows Street View captures of Gavà (2026-12-08):
  - vehicle signal: grey column on the right-hand kerb just before the crossing, black 3-aspect head facing the
    traffic; a wide side (kerb > 5.5 m from the crossing centre): tall column with an arm over the lanes; one-way
    roads at least 7 m wide get a second column on the left kerb
  - pedestrian signal: grey column at each kerb of a signalised crossing, 2-aspect head facing across
  - controller cabinet: grey box on the sidewalk, one per group of signals (45 m)
  - S-13 (blue pedestrian-crossing sign) at the painted zebras of the main streets (tertiary and up, all of them;
    wide residential streets, a third of them), one per approach on its right-hand kerb
  - R-101 (no entry) at the exit end of one-way streets, facing would-be wrong-way traffic
  - a sign whose sidewalk is narrower than 1.4 m goes on the facade, on a bracket (sign_wall)
Signal phase (60 s cycle, src/world/props.js lens shader): one random offset per group; roads crossing at more
than ~45 degrees run 30 s apart; a pedestrian head carries the phase of the road it crosses (walk while it is red).
"""
import math
import collections
import numpy as np
from shapely.geometry import Point
from scipy.spatial import cKDTree

# sign faces, in the order of the atlas drawn by src/world/signFaces.js
FACES = ['R1', 'R2', 'S13', 'R101', 'R301_20', 'R301_30', 'R301_40', 'R301_50', 'R301_60', 'R301_80', 'R402', 'R400',
         'P15a', 'P4', 'R308', 'R307', 'S500', 'S15a', 'R305', 'R302', 'R100', 'P20', 'R303', 'R500',
         'BUS_POLE', 'BUS_INFO', 'BUS_AD1', 'BUS_AD2', 'BUS_NAME', 'BUS_TOTEM', 'BUS_TT']             # row 4: bus stops (busstops.py)
FI = {f: i for i, f in enumerate(FACES)}
ALIAS = {'ES:R1': 'R1', 'ES:R2': 'R2', 'ES:S13': 'S13', 'ES:R101': 'R101', 'ES:R402': 'R402', 'ES:R400a': 'R400',
         'ES:R400b': 'R400', 'ES:R400c': 'R400', 'ES:R400d': 'R400', 'ES:R400e': 'R400', 'ES:R400': 'R400',
         'ES:P15': 'P15a', 'ES:P15a': 'P15a', 'ES:P15b': 'P15a', 'ES:P4': 'P4', 'ES:R308': 'R308', 'ES:R308a': 'R308',
         'ES:R308b': 'R308', 'ES:R308c': 'R308', 'ES:R308d': 'R308', 'ES:R308e': 'R308', 'ES:R307': 'R307',
         'city_limit': 'S500', 'ES:S500': 'S500', 'noexit': 'S15a', 'ES:S15a': 'S15a', 'ES:S15b': 'S15a',
         'ES:R305': 'R305', 'ES:R302': 'R302', 'ES:R303': 'R303', 'ES:R100': 'R100', 'ES:P20': 'P20', 'ES:R500': 'R500',
         'give_way': 'R1', 'stop': 'R2'}
SPEEDS = (20, 30, 40, 50, 60, 80)
MOTOR_HW = {'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary',
            'secondary_link', 'tertiary', 'tertiary_link', 'residential', 'unclassified', 'road', 'service',
            'living_street', 'busway'}
MAIN_HW = {'trunk', 'primary', 'secondary', 'tertiary', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link'}


def unit(vx, vz):
    L = math.hypot(vx, vz) or 1.0
    return vx / L, vz / L


def right(d):
    """Right-hand side of travel direction d (+x east, +z south)."""
    return -d[1], d[0]


def heading(fx, fz):
    """Props heading whose model front (+x local) points along (fx, fz)."""
    return math.atan2(fz, fx)


def faces_of(tags):
    out = []
    for raw in (tags.get('traffic_sign') or '').replace(';', ',').split(','):
        code = raw.strip().split('[')[0]
        if not code:
            continue
        if code in ('maxspeed', 'ES:R301') or code.startswith('ES:R301'):
            v = tags.get('maxspeed') or (raw.split('[')[1].rstrip(']') if '[' in raw else '')
            try:
                v = int(float(str(v).split()[0]))
            except (ValueError, IndexError):
                continue
            if v in SPEEDS:
                out.append(f'R301_{v}')
            continue
        f = ALIAS.get(code)
        if f and f not in out:
            out.append(f)
    hw = tags.get('highway')
    if hw in ('give_way', 'stop') and ALIAS[hw] not in out:
        out.insert(0, ALIAS[hw])
    return out


def place(O, G, crossings, sw, asph, facade_dist, building_at, rng, log=print):
    """Returns [(x, z, heading, type name, param, dy or None)]; dy None = standing on the ground / sidewalk."""
    out = []
    ways = {wid: w for wid, w in O.ways.items() if w.get('tags', {}).get('highway') in MOTOR_HW}
    n2w = collections.defaultdict(list)
    for wid, w in ways.items():
        for k, n in enumerate(w['nodes']):
            n2w[n].append((wid, k))

    def legs(nid):
        return sum(1 if k in (0, len(ways[wid]['nodes']) - 1) else 2 for wid, k in n2w.get(nid, ()))

    def legs_main(nid):
        return sum(1 if k in (0, len(ways[wid]['nodes']) - 1) else 2 for wid, k in n2w.get(nid, ())
                   if ways[wid]['tags'].get('highway') not in ('service', 'busway'))

    def tangent(wid, k):
        ns = ways[wid]['nodes']
        a, b = ns[max(0, k - 1)], ns[min(len(ns) - 1, k + 1)]
        pa, pb = O.node_xy[a], O.node_xy[b]
        return unit(pb[0] - pa[0], pb[1] - pa[1])

    def oneway(wid):
        t = ways[wid].get('tags', {})
        ow = t.get('oneway')
        if ow in ('yes', '1', 'true') or (t.get('junction') == 'roundabout' and ow != 'no'):
            return 1
        return -1 if ow == '-1' else 0

    def inside(x, z):
        return asph.contains(Point(x, z))

    def kerb(px, pz, nx, nz, maxd=16.0):
        """Distance from (px, pz) along (nx, nz) to the edge of the asphalt, or None."""
        if not inside(px, pz):
            return None
        t = 0.5
        while t < maxd:
            if not inside(px + nx * t, pz + nz * t):
                lo, hi = t - 0.25, t
                for _ in range(4):
                    mid = (lo + hi) / 2
                    if inside(px + nx * mid, pz + nz * mid):
                        lo = mid
                    else:
                        hi = mid
                return hi
            t += 0.25
        return None

    def kerbs(cx, cz, ru, across):
        """Kerb distances right / left of a crossing centre. A painted crossing spans the carriageway: its width bounds
        the walk out of the asphalt, which at a junction corner can run on into the side street."""
        kR, kL = kerb(cx, cz, ru[0], ru[1]), kerb(cx, cz, -ru[0], -ru[1])
        if across:
            lim = across / 2 + 0.6
            kR = lim - 0.3 if kR is None or kR > lim else kR
            kL = lim - 0.3 if kL is None or kL > lim else kL
        return kR, kL

    C = np.asarray(crossings, np.float64).reshape(-1, 6) if len(crossings) else np.zeros((0, 6))
    ckd = cKDTree(C[:, :2]) if len(C) else None

    def match_crossing(x, z, t, r=9.0):
        if ckd is None:
            return None
        best = None
        for j in ckd.query_ball_point([x, z], r):
            ca = (math.cos(C[j, 2]), math.sin(C[j, 2]))
            if abs(ca[0] * t[0] + ca[1] * t[1]) < 0.8:
                continue
            d = math.hypot(C[j, 0] - x, C[j, 1] - z)
            if best is None or d < best[0]:
                best = (d, j)
        return None if best is None else best[1]

    def ok_spot(x, z):
        return not inside(x, z) and not building_at(x, z)

    def spot(x, z, nx, nz):
        """(x, z) if it is off the asphalt and outside buildings; on the asphalt (the kerb estimate fell short), slid
        out along (nx, nz) to just past the kerb; else None."""
        if ok_spot(x, z):
            return x, z
        if inside(x, z):
            more = kerb(x, z, nx, nz, 4.0)
            if more is not None and ok_spot(x + nx * (more + 0.4), z + nz * (more + 0.4)):
                return x + nx * (more + 0.4), z + nz * (more + 0.4)
        return None

    stat = collections.Counter()
    # ---------------- signalised sites ----------------
    sites = {}          # key -> dict(c, u, depth, dirs:set(+1/-1 along u), ped, wid)

    def site_for(nid, wid, k, t):
        x, z = O.node_xy[nid]
        j = match_crossing(x, z, t)
        if j is not None:
            key = ('c', j)
            if key not in sites:
                u = (math.cos(C[j, 2]), math.sin(C[j, 2]))
                if u[0] * t[0] + u[1] * t[1] < 0:
                    u = (-u[0], -u[1])
                sites[key] = dict(c=(C[j, 0], C[j, 1]), u=u, depth=C[j, 5], dirs=set(), ped=False, wid=wid, across=C[j, 3])
            return sites[key]
        key = ('n', nid)
        if key not in sites:
            sites[key] = dict(c=(x, z), u=t, depth=0.0, dirs=set(), ped=False, wid=wid, across=None)
        return sites[key]

    def dirs_of(tags, wid, along):
        """Travel directions (+1 / -1 along the way's tangent) controlled by a node."""
        d = tags.get('traffic_signals:direction') or tags.get('direction')
        ow = oneway(wid)
        if d == 'forward':
            return {1}
        if d == 'backward':
            return {-1}
        if ow:
            return {ow}
        return {1, -1}

    veh_nodes = []
    for nid, (x, z, t) in O.nodes.items():
        if t.get('highway') != 'traffic_signals':
            continue
        on = n2w.get(nid)
        if not on:
            stat['signal node off road'] += 1
            continue
        if legs(nid) >= 3:
            stat['signal node at junction (skipped)'] += 1
            continue
        wid, k = on[0]
        tg = tangent(wid, k)
        s = site_for(nid, wid, k, tg)
        sgn = 1 if s['u'][0] * tg[0] + s['u'][1] * tg[1] > 0 else -1
        s['dirs'] |= {d * sgn for d in dirs_of(t, wid, tg)}
        if t.get('crossing') or 'crossing' in (t.get('traffic_signals') or ''):
            s['ped'] = True
        veh_nodes.append((x, z, tg))
    vkd = cKDTree([(x, z) for x, z, _ in veh_nodes]) if veh_nodes else None
    for nid, (x, z, t) in O.nodes.items():
        if not (t.get('crossing') == 'traffic_signals' or (t.get('highway') == 'crossing' and t.get('crossing:signals') == 'yes')):
            continue
        on = n2w.get(nid)
        if not on or legs(nid) >= 3:
            continue
        wid, k = on[0]
        tg = tangent(wid, k)
        s = site_for(nid, wid, k, tg)
        s['ped'] = True
        if not s['dirs']:
            near = vkd.query_ball_point([x, z], 25.0) if vkd is not None else []
            if not any(abs(veh_nodes[i][2][0] * tg[0] + veh_nodes[i][2][1] * tg[1]) > 0.8 for i in near):
                sgn = 1 if s['u'][0] * tg[0] + s['u'][1] * tg[1] > 0 else -1
                s['dirs'] |= {d * sgn for d in dirs_of({}, wid, tg)}
    # groups of sites -> phase offsets and axes
    keys = list(sites)
    P = np.array([sites[k]['c'] for k in keys]) if keys else np.zeros((0, 2))
    parent = list(range(len(keys)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    if len(keys):
        for i, js in enumerate(cKDTree(P).query_ball_point(P, 45.0)):
            for j in js:
                parent[find(i)] = find(j)
    groups = collections.defaultdict(list)
    for i in range(len(keys)):
        groups[find(i)].append(i)
    phase_of = {}
    for g, members in groups.items():
        base = float(rng.uniform(0, 60))
        a0 = sites[keys[members[0]]]['u']
        for i in members:
            u = sites[keys[i]]['u']
            phase_of[keys[i]] = (base + (0.0 if abs(u[0] * a0[0] + u[1] * a0[1]) > 0.7 else 30.0)) % 60.0
    boxes = []
    for key in keys:
        s = sites[key]
        cx, cz = s['c']
        u = s['u']
        ru = right(u)
        kR, kL = kerbs(cx, cz, ru, s['across'])
        if kR is None or kL is None:
            stat['site without kerbs'] += 1
            continue
        ph = phase_of[key]
        half = s['depth'] / 2
        for sg in sorted(s['dirs']):
            d = (u[0] * sg, u[1] * sg)
            n = right(d)
            k_, ko = (kR, kL) if sg > 0 else (kL, kR)
            q = spot(cx - d[0] * (half + 0.7) + n[0] * (k_ + 0.45), cz - d[1] * (half + 0.7) + n[1] * (k_ + 0.45), n[0], n[1])
            if q:
                x, z = q
                out.append((x, z, heading(-d[0], -d[1]), 'tl_arm' if k_ > 5.5 else 'tl_veh', ph, None))
                stat['tl_arm' if k_ > 5.5 else 'tl_veh'] += 1
                boxes.append((x - d[0] * 2.2 + n[0] * 0.5, z - d[1] * 2.2 + n[1] * 0.5, heading(-n[0], -n[1]), key))
            if oneway(s['wid']) and kR + kL >= 7.0:
                q = spot(cx - d[0] * (half + 0.7) - n[0] * (ko + 0.45), cz - d[1] * (half + 0.7) - n[1] * (ko + 0.45), -n[0], -n[1])
                if q:
                    x, z = q
                    out.append((x, z, heading(-d[0], -d[1]), 'tl_veh', ph, None))
                    stat['tl_veh (left)'] += 1
        if s['ped']:
            for sg in (1, -1):
                n = (ru[0] * sg, ru[1] * sg)
                k_ = kR if sg > 0 else kL
                q = spot(cx + u[0] * sg * (half + 0.35) + n[0] * (k_ + 0.45), cz + u[1] * sg * (half + 0.35) + n[1] * (k_ + 0.45), n[0], n[1])
                if q:
                    x, z = q
                    out.append((x, z, heading(-n[0], -n[1]), 'tl_ped', ph, None))
                    stat['tl_ped'] += 1
    # one controller cabinet per group
    done = set()
    for x, z, hd, key in boxes:
        g = find(keys.index(key))
        if g in done or not ok_spot(x, z) or not sw.contains(Point(x, z)):
            continue
        done.add(g)
        out.append((x, z, hd, 'tl_box', 0.0, None))
        stat['tl_box'] += 1
    signal_sites = np.array([sites[k]['c'] for k in keys]) if keys else np.zeros((0, 2))
    skd = cKDTree(signal_sites) if len(signal_sites) else None

    # ---------------- signs ----------------
    placed = []          # (x, z, face)

    def put_sign(x, z, nx, nz, k_, fx, fz, faces, tag):
        """Sign at the kerb (k_ from (x, z) along (nx, nz)), front along (fx, fz); on the facade if the sidewalk is
        narrow. faces: list, stacked top first."""
        px, pz = x + nx * (k_ + 0.4), z + nz * (k_ + 0.4)
        fd = facade_dist(x + nx * k_, z + nz * k_, nx, nz, 0.05, 3.0)
        wall = fd is not None and fd < 1.4
        if wall:
            px, pz = x + nx * (k_ + fd - 0.45), z + nz * (k_ + fd - 0.45)
        elif not ok_spot(px, pz):
            more = kerb(px, pz, nx, nz, 4.0) if inside(px, pz) else None      # zebra short of the kerb: walk on
            if more is None or not ok_spot(px + nx * more, pz + nz * more):
                stat['sign spot rejected'] += 1
                return False
            px, pz = px + nx * more, pz + nz * more
        hd = heading(fx, fz)
        n = len(faces)
        for i, f in enumerate(faces):
            dy = 0.72 * (n - 1 - i)
            if wall:
                out.append((px, pz, hd, 'sign_wall', float(FI[f]), dy))
            else:
                out.append((px, pz, hd, 'sign', float(FI[f]), (0.14 if sw.contains(Point(px, pz)) else 0.0) + dy))
            placed.append((px, pz, f, hd))
        stat[tag + (' wall' if wall else '')] += 1
        return True

    def near_placed(x, z, f, r, hd=None):
        """Same face within r (and, given hd, facing within ~45 degrees of it)."""
        return any(pf == f and (px - x) ** 2 + (pz - z) ** 2 < r * r and (hd is None or math.cos(ph - hd) > 0.7)
                   for px, pz, pf, ph in placed)

    # OSM signs (and give way / stop nodes)
    unknown = collections.Counter()
    from shapely.strtree import STRtree
    rlines = [ln for ln, cls, w, fl in G['roads'] if cls <= 7 and not fl & 6]
    rtree = STRtree(rlines)
    for nid, (x, z, t) in O.nodes.items():
        if not (t.get('traffic_sign') or t.get('highway') in ('give_way', 'stop')):
            continue
        faces = faces_of(t)
        if not faces:
            unknown[t.get('traffic_sign')] += 1
            continue
        on = n2w.get(nid)
        if on:
            wid, k = on[0]
            tg = tangent(wid, k)
            dt = t.get('direction') or t.get('traffic_sign:direction')
            if dt == 'forward':
                sg = 1
            elif dt == 'backward':
                sg = -1
            elif oneway(wid):
                sg = oneway(wid)
            else:
                ns = ways[wid]['nodes']
                # toward the nearer end that is a junction (give way / stop are mapped just before it)
                e0, e1 = legs(ns[0]) >= 3, legs(ns[-1]) >= 3
                sg = 1 if (e1 and not e0) or (e1 == e0 and k >= len(ns) / 2) else -1
            d = (tg[0] * sg, tg[1] * sg)
            n = right(d)
            k_ = kerb(x, z, n[0], n[1])
            if k_ is None:
                stat['osm sign: no kerb'] += 1
                continue
            put_sign(x, z, n[0], n[1], k_, -d[0], -d[1], faces, 'osm sign')
        else:
            # mapped beside the road: face the traffic on that side of the nearest road
            j = rtree.nearest(Point(x, z))
            if j is None:
                continue
            q = rlines[j].interpolate(rlines[j].project(Point(x, z)))
            rx, rz = unit(x - q.x, z - q.y)
            d = (rz, -rx)
            hd = heading(-d[0], -d[1])
            if ok_spot(x, z):
                for i, f in enumerate(faces):
                    out.append((x, z, hd, 'sign', float(FI[f]), (0.14 if sw.contains(Point(x, z)) else 0.0) + 0.72 * (len(faces) - 1 - i)))
                    placed.append((x, z, f, hd))
                stat['osm sign (beside road)'] += 1
    if unknown:
        log('signs: unmapped traffic_sign values', dict(unknown.most_common(20)))

    # S-13 at painted zebras of the main streets (OSM way geometry: its node order is the one-way direction)
    from shapely.geometry import LineString
    wids, wl = [], []
    for wid, w in ways.items():
        pts = [O.node_xy[n] for n in w['nodes'] if n in O.node_xy]
        if len(pts) >= 2 and w.get('tags', {}).get('highway') in MAIN_HW | {'residential', 'unclassified'}:
            wids.append(wid); wl.append(LineString(pts))
    wtree = STRtree(wl)
    osm_s13 = [(x, z) for x, z, f, _ in placed if f == 'S13']
    for j in range(len(C)):
        cx, cz, ang, across, kind, depth = C[j]
        if skd is not None and skd.query_ball_point([cx, cz], 12.0):
            continue                       # signalised
        p = Point(cx, cz)
        best = None
        for i in wtree.query(p.buffer(4.0)):
            dd = wl[i].distance(p)
            if best is None or dd < best[0]:
                best = (dd, i)
        if best is None:
            continue
        wid, ln = wids[best[1]], wl[best[1]]
        main = ways[wid]['tags'].get('highway') in MAIN_HW
        u = (math.cos(ang), math.sin(ang))
        s_ = ln.project(p)
        a, b = ln.interpolate(max(0, s_ - 1)), ln.interpolate(min(ln.length, s_ + 1))
        lt = unit(b.x - a.x, b.y - a.y)
        if u[0] * lt[0] + u[1] * lt[1] < 0:
            u = (-u[0], -u[1])
        ru = right(u)
        kR, kL = kerbs(cx, cz, ru, across)
        if kR is None or kL is None:
            continue
        lanes = ways[wid]['tags'].get('lanes', '1').split(';')[0]
        if not (main or (lanes.isdigit() and int(lanes) >= 2) or kR + kL >= 7.0):
            continue
        if any((x - cx) ** 2 + (z - cz) ** 2 < 15.0 ** 2 for x, z in osm_s13):
            continue                       # an S-13 mapped in OSM already
        ow = oneway(wid)
        for sg in ((ow,) if ow else (1, -1)):
            d = (u[0] * sg, u[1] * sg)
            n = right(d)
            ox, oz = cx - d[0] * (depth / 2 + 0.8), cz - d[1] * (depth / 2 + 0.8)
            k_ = kR if sg > 0 else kL
            put_sign(ox, oz, n[0], n[1], k_, -d[0], -d[1], ['S13'], 'S13 zebra')

    # R-101 where a one-way street leads into a junction (every junction along it, not only where the OSM way ends),
    # facing drivers who would turn into it against the flow
    for wid, w in ways.items():
        t = w.get('tags', {})
        ow = oneway(wid)
        if not ow or t.get('junction') == 'roundabout' or t.get('highway') not in ('secondary', 'tertiary', 'residential', 'unclassified', 'living_street'):
            continue
        ns = w['nodes']
        for k in (range(1, len(ns)) if ow > 0 else range(len(ns) - 2, -1, -1)):
            e = ns[k]
            if e not in O.node_xy or legs_main(e) < 3:
                continue
            kp = k - ow                     # the node before the junction, upstream
            pa, pb = O.node_xy[ns[kp]], O.node_xy[e]
            d_in = unit(pb[0] - pa[0], pb[1] - pa[1])
            uu = (-d_in[0], -d_in[1])          # a wrong-way driver entering from the junction
            ex, ez = pb
            if not inside(ex, ez):
                continue
            n = right(uu)
            mouth = None
            seglen = math.hypot(pb[0] - pa[0], pb[1] - pa[1])
            for s_ in np.arange(2.0, min(16.0, seglen - 1.0), 0.5):
                x, z = ex + uu[0] * s_, ez + uu[1] * s_
                k_ = kerb(x, z, n[0], n[1], 8.0)
                if k_ is not None and k_ < 6.0:
                    mouth = (x, z)
                    break
            if mouth is None:
                continue
            x, z = mouth[0] + uu[0] * 1.0, mouth[1] + uu[1] * 1.0
            k2 = kerb(x, z, n[0], n[1], 8.0)
            if k2 is None or near_placed(x, z, 'R101', 8.0, heading(-uu[0], -uu[1])):
                continue
            put_sign(x, z, n[0], n[1], k2, -uu[0], -uu[1], ['R101'], 'R101 one-way into junction')
    log('signals & signs', dict(stat))
    return out
