"""Bus stops for the props pack (build_map.py step_props): AMB stop poles and shelters.

Source: OpenStreetMap (ODbL) platform nodes (highway=bus_stop / public_transport=platform + bus=yes): name, ref,
route_ref, shelter. One stop per AMB ref.

What stands where follows Street View captures of Gavà (2026, tools/review/scripts/near_busstops.py lists them):
  - stop pole: dark post at the kerb (0.45 m in from the edge of the asphalt) where the bus pulls in, its plate
    across the kerb line on the sidewalk side
  - AMB shelter: 4 m long, open toward the road, the roof's front edge 0.4 m in from the kerb, back to the buildings;
    when OSM says shelter=yes and the sidewalk leaves room for it (2.3 m from the kerb to a facade), else a pole.
    Shelter unknown in OSM (120 of 300 stops; Street View shows both kinds among them): the number of lines
    decides, as among the stops OSM does know (shelters: median 6 lines, poles: 2): a shelter on a main road with
    3+ lines or a residential street with 6+. Checked on 19 of them in Street View: 18 right (known: 74%).
    Gavà: the AMB shelter with the yellow fascia; in town (a facade within 12 m) half carry a lit advertising panel
    at one end (bus_shelter_ad), as at Pl. Font Groga. Viladecans and Castelldefels (OSM admin boundaries): the
    grey shelter, most with the advertising panel (Av. de la Constitució).
  - the pole: the AMB totem (dark box column, bus pictogram and line chips on top, timetable, solar panel) where
    3+ lines stop, the older post with a plate elsewhere.
The road is the nearest motor way or busway within 25 m; the side is the one the platform node lies on (a node
mapped on the road line itself goes on the right-hand side of the way's direction).
"""
import math
import collections
from shapely.geometry import Point, LineString
from shapely.strtree import STRtree
from shapely.prepared import prep
from signals import unit, right, MOTOR_HW

ROOM_SHELTER = 2.3       # kerb to facade, m: a shelter's footprint (roof back edge at 2.15 m) fits
LINES_MAIN, LINES_RES = 3, 6   # shelter unknown in OSM: lines needed on a main road / a residential street
LINES_TOTEM = 3
GREY_TOWNS = ('Viladecans', 'Castelldefels')


def place(O, G, sw, asph, facade_dist, building_at, rng, log=print):
    """Returns [(x, z, heading, type name, param, dy or None)] like signals.place."""
    stats = collections.Counter()
    out = []
    # roads
    wids, lines, cls = [], [], []
    for wid, w in O.ways.items():
        hw = w.get('tags', {}).get('highway')
        if hw in MOTOR_HW | {'busway'}:
            pts = [O.node_xy[n] for n in w['nodes'] if n in O.node_xy]
            if len(pts) >= 2:
                wids.append(wid); lines.append(LineString(pts)); cls.append(hw)
    tree = STRtree(lines)
    towns = [(t.get('name'), prep(g)) for _, t, g in O.areas(lambda t: t.get('boundary') == 'administrative' and t.get('admin_level') == '8')]

    def town(x, z):
        q = Point(x, z)
        return next((nm for nm, g in towns if g.contains(q)), None)

    def on_asph(x, z):
        return asph.contains(Point(x, z))

    def kerb_from(cx, cz, nx, nz, maxd=20.0):
        """Distance from the road line point (cx, cz) along (nx, nz) to the edge of the asphalt, or None."""
        t = 0.0
        if not on_asph(cx, cz):
            return None
        while t < maxd:
            t += 0.25
            if not on_asph(cx + nx * t, cz + nz * t):
                lo, hi = t - 0.25, t
                for _ in range(5):
                    mid = (lo + hi) / 2
                    if on_asph(cx + nx * mid, cz + nz * mid):
                        lo = mid
                    else:
                        hi = mid
                return hi
        return None

    # one stop per AMB ref (platform node; the stop_position on the road is not a place to stand)
    stops = {}
    for nid, (x, z, t) in O.nodes.items():
        if t.get('highway') == 'bus_stop' or (t.get('public_transport') == 'platform' and t.get('bus') == 'yes'):
            stops.setdefault(t.get('ref') or f'n{nid}', (x, z, t))

    for ref, (x, z, t) in stops.items():
        p = Point(x, z)
        cand = tree.query(p, predicate='dwithin', distance=25.0)
        if not len(cand):
            stats['no road within 25 m'] += 1
            continue
        j = min(cand, key=lambda i: lines[i].distance(p))
        L = lines[j]
        s = L.project(p)
        c = L.interpolate(s)
        a, b = L.interpolate(max(0.0, s - 1.0)), L.interpolate(min(L.length, s + 1.0))
        d = unit(b.x - a.x, b.y - a.y)
        r = right(d)
        off = (x - c.x) * r[0] + (z - c.y) * r[1]
        sg = 1.0 if off >= 0 or abs(off) < 0.5 else -1.0      # on the line itself: right-hand side
        n = (r[0] * sg, r[1] * sg)                            # from the road toward the stop
        k = kerb_from(c.x, c.y, n[0], n[1])
        if k is None:
            stats['no kerb'] += 1
            continue
        kx, kz = c.x + n[0] * k, c.y + n[1] * k
        fd = facade_dist(kx, kz, n[0], n[1], 0.2, 14.0)
        room = fd if fd is not None else 14.0
        # local frame: +z toward the road (-n), +x = the front f with right(f) = -n
        hd = math.atan2(n[0], -n[1])
        sh = t.get('shelter')
        nl = len((t.get('route_ref') or '').replace(';', ' ').replace(',', ' ').split())
        want = sh == 'yes' or (sh is None and nl >= (LINES_RES if cls[j] == 'residential' else LINES_MAIN))
        if want and room >= ROOM_SHELTER:
            cx, cz = kx + n[0] * 1.275, kz + n[1] * 1.275
            # the footprint must stand on the sidewalk: not on the asphalt (corner, bay), not in a building
            ok = all(not on_asph(cx + d[0] * u + n[0] * v, cz + d[1] * u + n[1] * v) and not building_at(cx + d[0] * u + n[0] * v, cz + d[1] * u + n[1] * v)
                     for u in (-2.1, 0.0, 2.1) for v in (-0.85, 0.85))
            if ok:
                grey = town(cx, cz) in GREY_TOWNS
                ad = rng.random() < 0.75 if grey else (fd is not None and fd < 12.0 and rng.random() < 0.5)
                out.append((cx, cz, hd, ('bus_shelter_grey' if grey else 'bus_shelter') + ('_ad' if ad else ''), 0.0, None))
                stats['shelter' + (' grey' if grey else '') + (' (OSM)' if sh == 'yes' else ' (lines, OSM unknown)') + (' + ad' if ad else '')] += 1
                continue
            stats['shelter: footprint off the sidewalk -> pole'] += 1
        elif want:
            stats['shelter: no room -> pole'] += 1
        px, pz = kx + n[0] * 0.45, kz + n[1] * 0.45
        if building_at(px, pz):
            stats['pole inside a building'] += 1
            continue
        totem = nl >= LINES_TOTEM
        out.append((px, pz, hd, 'bus_totem' if totem else 'bus_pole', 0.0, None))
        stats['totem' if totem else 'pole'] += 1
    log('bus stops', len(stops), dict(stats))
    return out
