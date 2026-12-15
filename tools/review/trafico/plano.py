"""Draws a plan of the road graph and the traffic around a point (JSON written by plano.mjs) to a PNG.
Lanes: grey lines with an arrow at their end; movements: thin blue curves; nodes: dots with their id;
signals: coloured squares (their light now) at the stop line; cars: oriented boxes (red stopped, green moving,
orange waiting at a junction) with their index."""
import json, sys, math
from PIL import Image, ImageDraw, ImageFont
d = json.load(open(sys.argv[1]))
S = d['size']; cx, cz, r = d['x'], d['z'], d['r']
k = S / (2 * r)
img = Image.new('RGB', (S, S), (24, 26, 30)); dr = ImageDraw.Draw(img)
P = lambda x, z: ((x - cx) * k + S / 2, (z - cz) * k + S / 2)
try:
    font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', max(9, int(S / 110)))
except Exception:
    font = ImageFont.load_default()
for e in d['edges']:
    pts = [P(x, z) for x, z in zip(e['pts'][0::2], e['pts'][1::2])]
    dr.line(pts, fill=(70, 74, 82), width=max(1, int(e['w'] * k)))
for l in d['lanes']:
    pts = [P(x, z) for x, z in zip(l['pts'][0::2], l['pts'][1::2])]
    col = tuple(l['col']) if 'col' in l else (150, 150, 160) if l['cars'] else (90, 80, 80)
    dr.line(pts, fill=col, width=l.get('lw', 1))
    if len(pts) >= 2:
        (x0, y0), (x1, y1) = pts[-2], pts[-1]
        a = math.atan2(y1 - y0, x1 - x0); L = max(4, 1.6 * k)
        dr.polygon([(x1, y1), (x1 - L * math.cos(a - 0.4), y1 - L * math.sin(a - 0.4)), (x1 - L * math.cos(a + 0.4), y1 - L * math.sin(a + 0.4))], fill=col)
for m in d['moves']:
    pts = [P(x, z) for x, z in zip(m['pts'][0::2], m['pts'][1::2])]
    dr.line(pts, fill=(60, 120, 200), width=1)
for n in d['nodes']:
    x, y = P(n['x'], n['z'])
    dr.ellipse([x - 3, y - 3, x + 3, y + 3], fill=(230, 230, 120))
    if d['labels']:
        dr.text((x + 4, y - 4), str(n['id']), fill=(230, 230, 120), font=font)
for s in d['signals']:
    x, y = P(s['x'], s['z'])
    col = [(40, 220, 90), (255, 160, 0), (240, 40, 30)][s['state']]
    dr.rectangle([x - 4, y - 4, x + 4, y + 4], fill=col, outline=(0, 0, 0))
for c in d.get('parked', []):
    hx, hz, hl, hw = c['hx'], c['hz'], c['len'] / 2, c['wid'] / 2
    q = [(c['x'] + hx * a + (-hz) * b, c['z'] + hz * a + hx * b) for a, b in ((hl, hw), (hl, -hw), (-hl, -hw), (-hl, hw))]
    dr.polygon([P(*p) for p in q], fill=(70, 90, 120), outline=(140, 160, 190))
for c in d['cars']:
    hx, hz, hl, hw = c['hx'], c['hz'], c['len'] / 2, c['wid'] / 2
    corners = [(c['x'] + hx * a + (-hz) * b, c['z'] + hz * a + hx * b) for a, b in ((hl, hw), (hl, -hw), (-hl, -hw), (-hl, hw))]
    col = (240, 60, 50) if c['v'] < 0.3 and c['wait'] != 'junction' else (255, 150, 20) if c['wait'] == 'junction' else (60, 210, 90)
    dr.polygon([P(*q) for q in corners], fill=col, outline=(255, 255, 255))
    fx, fz = P(c['x'] + hx * hl, c['z'] + hz * hl)
    dr.ellipse([fx - 1.5, fz - 1.5, fx + 1.5, fz + 1.5], fill=(255, 255, 255))
    x, y = P(c['x'], c['z'])
    dr.text((x + 3, y + 2), str(c['i']), fill=(255, 255, 255), font=font)
dr.text((6, 6), d.get('title', ''), fill=(255, 255, 255), font=font)
img.save(sys.argv[2])
print(sys.argv[2])
