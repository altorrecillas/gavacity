"""Game poses from the captured Street View panoramas (tour/sv/index.jsonl) -> tour/game_poses.json.
Each pose takes the panorama's own position and view direction from the final Street View URL.

usage: python3 scripts/tour_poses.py [sv dir=tour/sv] [requested poses=tour/poses.json] [out=tour/game_poses.json]
e.g. scripts/tour_poses.py tour/sv_corner tour/corner_poses.json tour/corner_game_poses.json (the requested
pose's other fields, e.g. street, are kept)."""
import sys, json, re, math
sys.path.insert(0, 'pylibs'); sys.path.insert(0, '/media/alejandro/WDBLACK4T/GavaNite/tools/mapbuild')
import geo, numpy as np
svdir = sys.argv[1] if len(sys.argv) > 1 else 'tour/sv'
reqp = sys.argv[2] if len(sys.argv) > 2 else 'tour/poses.json'
outp = sys.argv[3] if len(sys.argv) > 3 else 'tour/game_poses.json'
req = {p['id']: p for p in json.load(open(reqp))}
out, far = [], []
# one entry per pose: the last capture wins (the JPEG on disk is the last one), but never a user photosphere (!2e10) over a street pano
last = {}
for l in open(f'{svdir}/index.jsonl'):
    if not l.strip(): continue
    e = json.loads(l)
    if e['id'] in last and '!2e10' in e['url'] and '!2e10' not in last[e['id']]['url']: continue
    last[e['id']] = e
for e in last.values():
    m = re.search(r'@(-?[\d.]+),(-?[\d.]+),[\d.]+a,([\d.]+)y,([\d.]+)h(?:,([\d.]+)t)?', e['url'])
    if not m: far.append((e['id'], 'nopano')); continue
    lat, lon, fov, h, t = float(m[1]), float(m[2]), float(m[3]), float(m[4]), float(m[5] or 90)
    x, z = map(float, geo.ll_to_world(np.array(lon), np.array(lat)))
    r = req[e['id']]
    off = math.hypot(x - r['x'], z - r['z'])
    # the Maps viewer's fov (the 'y' value) is VERTICAL; tour.mjs takes a horizontal fov for its 16:10 frame
    fovh = math.degrees(2 * math.atan(math.tan(math.radians(fov) / 2) * 1.6))
    q = {k: v for k, v in r.items() if k not in ('lat', 'lon', 'pitch')}
    q.update({'id': e['id'], 'street': r.get('street', ''), 'x': round(x, 2), 'z': round(z, 2), 'h': h, 't': t, 'fov': round(fovh, 2), 'off': round(off, 1)})
    (out if off < 35 else far).append(q if off < 35 else (e['id'], round(off)))
json.dump(out, open(outp, 'w'), ensure_ascii=False)
print('poses', len(out), 'no coverage / snapped far', len(far), far[:10])
