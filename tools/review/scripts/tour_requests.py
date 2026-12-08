"""Street View requests for the street tour: tour/streets.json (streets_inventory.py) -> tour/poses.json.
One request per viewpoint, id `NNN_<street slug>__KK` (NNN = rank of the street in streets.json, longest first;
KK = viewpoint index along the street). Headings alternate along / against the street direction so both ends of
every street are seen. Rebuilt on 2026-12-08 (the original was lost with the old scratchpad); the ids match the
ones in tools/mapbuild/review/streets.md.

usage (from tools/review): python3 scripts/tour_requests.py [--motor-only]"""
import sys, json
motor_only = '--motor-only' in sys.argv
PED = {'footway', 'path', 'cycleway', 'steps', 'pedestrian', 'track'}
streets = json.load(open('tour/streets.json'))
out = []
for i, s in enumerate(streets):
    if motor_only and not (set(s['kinds']) - PED):
        continue
    for k, (x, z, h, lon, lat) in enumerate(s['vps']):
        if lat is None:
            continue
        hh = h if k % 2 == 0 else (h + 180) % 360
        out.append({'id': f"{i:03d}_{s['slug']}__{k:02d}", 'street': s['name'], 'x': x, 'z': z,
                    'lat': lat, 'lon': lon, 'h': round(hh, 1), 'pitch': 0, 'fov': 80})
json.dump(out, open('tour/poses.json', 'w'), ensure_ascii=False, indent=0)
print('requests', len(out), 'streets', len({p['street'] for p in out}))
