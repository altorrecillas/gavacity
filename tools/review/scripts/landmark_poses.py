"""Street View / game poses looking at Gavà's landmarks from the surrounding streets -> landmarks/poses.json"""
import sys, json, math, pickle
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import numpy as np, geo
from shapely.geometry import Point
L = [  # id, name, x, z, pitch (look up for towers)
    ('L01', 'esglesia_de_sant_pere', -1139, -1330, 14),
    ('L02', 'ajuntament_de_gava', -1524, -1388, 6),
    ('L03', 'museu_de_gava', -1060, -1692, 8),
    ('L04', 'mercat_del_centre', -947, -1517, 4),
    ('L05', 'casa_gran', -957, -1486, 6),
    ('L06', 'espai_maragall', -1246, -1233, 4),
    ('L07', 'torre_american_lake', -983, -1157, 10),
    ('L08', 'esglesia_santa_teresa', -1819, -1803, 10),
    ('L09', 'mercagava', -1228, -2025, 4),
    ('L10', 'mines_de_gava', -1405, -2051, 4),
    ('L11', 'biblioteca_soler_vidal', -1539, -1354, 4),
    ('L12', 'ateneu_de_les_arts', -631, -1941, 4),
    ('L13', 'la_vela_gava_mar', 197, 2713, 10),
    ('L14', 'centre_serveis_gava_mar', -91, 2730, 4),
    ('L15', 'parc_de_bombers', -2218, -966, 4),
]
G = pickle.load(open('/media/alejandro/WDBLACK4T/GavaNite/cache/raw/_cache/vectors_geo.pkl', 'rb'))
segs = []
for ln, cls, w, fl in G['roads']:
    if cls > 10:
        continue
    c = np.asarray(ln.coords)
    for a, b in zip(c[:-1], c[1:]):
        n = max(1, int(np.hypot(*(b - a)) // 4))
        for t in np.linspace(0, 1, n + 1):
            segs.append(a + (b - a) * t)
P = np.array(segs)
out = []
for lid, name, cx, cz, pitch in L:
    d = np.hypot(P[:, 0] - cx, P[:, 1] - cz)
    cand = np.nonzero((d > 16) & (d < 70))[0]
    cand = cand[np.argsort(np.abs(d[cand] - 32))]
    chosen = []
    for k in cand:
        ang = math.atan2(P[k, 0] - cx, -(P[k, 1] - cz))
        if all(abs(((ang - a2 + math.pi) % (2 * math.pi)) - math.pi) > math.radians(70) for a2 in chosen):
            chosen.append(ang)
            x, z = float(P[k, 0]), float(P[k, 1])
            h = math.degrees(math.atan2(cx - x, -(cz - z))) % 360
            lon, lat = geo.world_to_ll(np.array(x), np.array(z))
            out.append({'id': f'{lid}_{name}__{len(chosen) - 1:02d}', 'street': name, 'x': round(x, 2), 'z': round(z, 2), 'h': round(h, 1),
                        'pitch': pitch, 'lon': round(float(lon), 6), 'lat': round(float(lat), 6)})
        if len(chosen) == 3:
            break
json.dump(out, open('landmarks/poses.json', 'w'), ensure_ascii=False, indent=0)
print(len(out)); [print(o['id'], o['x'], o['z'], o['h']) for o in out[:6]]
