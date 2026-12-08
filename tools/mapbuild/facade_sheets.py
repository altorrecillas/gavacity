"""Facade sheets (see FACADES.md): load the annotated sheets, synthesise one for parcels without a sheet, and
encode both into the 16-texel RGBA8 record the facade shader reads."""
import os, glob, json, hashlib
import numpy as np

TEX = 20                                   # texels per record
MAT = {'render': 0, 'brick': 1, 'stone': 2, 'tile': 3, 'concrete': 4, 'metal': 5, 'glass': 6, 'corrugated': 7, 'none': 0}
W2AT = {'none': 0, 'ground': 1, 'top': 2, 'upper': 3, 'frames': 4, 'strips': 5, 'bands': 6, 'balconies': 7,
        'corners': 8, 'alternate': 9}
BASEMAT = {'none': 0, 'stone': 1, 'tile': 2, 'render': 3, 'brick': 4}
SHUT = {'none': 0, 'roller': 1, 'louvred': 2}
BALC = {'none': 0, 'individual': 1, 'continuous': 2, 'recessed': 3}
RAIL = {'none': 0, 'iron': 1, 'glass': 2, 'masonry': 3, 'brick': 4, 'panel': 5}
PARAPET = {'none': 0, 'solid': 1, 'balustrade': 2, 'railing': 3}
KIND = {'block': 0, 'house': 1, 'villa': 2, 'industrial': 3, 'commercial': 4, 'public': 5, 'church': 6, 'other': 7}
UP = {'X': 0, 'W': 1, 'B': 2, 'C': 3, 'F': 4, 'L': 5, 'T': 6, 's': 7, 'H': 8, 'G': 9, 'A': 10, 'O': 11, 'K': 12, 'J': 13, 'Z': 14}
GR = {'X': 0, 'S': 1, 'R': 2, 'P': 3, 'G': 4, 'D': 5, 'W': 6, 'I': 7, 'A': 8, 'V': 9, 'Q': 10, 'N': 11, 'K': 12, 'O': 13}
# default bay width (m) per kind when the parcel's frontage is unknown
BAYW = {'block': 3.2, 'house': 3.3, 'villa': 3.8, 'industrial': 7.0, 'commercial': 6.0, 'public': 3.6, 'church': 5.0, 'other': 3.5}


def load_sheets(raw):
    out = {}
    for f in sorted(glob.glob(os.path.join(raw, 'fachadas', 'sheets', '*.jsonl'))):
        for line in open(f, encoding='utf-8'):
            line = line.strip()
            if not line or line.startswith('//'):
                continue
            try:
                s = json.loads(line)
            except ValueError:
                print('bad sheet line in', os.path.basename(f), line[:80])
                continue
            if s.get('ref'):
                k = s['ref'][:14]
                # a "patch" line (corrections checked against recent Street View) only overrides the fields it gives
                if s.pop('patch', False) and k in out:
                    out[k] = {**out[k], **s}
                else:
                    out[k] = s
    return out


def hexrgb(h, default=(200, 196, 188)):
    if not h or not isinstance(h, str) or not h.startswith('#') or len(h) != 7:
        return default
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def letters(s, table, n):
    codes = [table.get(c, 0) for c in (s or '')][:n]
    out = []
    for j in range(0, n, 2):
        a = codes[j] if j < len(codes) else 15
        b = codes[j + 1] if j + 1 < len(codes) else 15
        out.append(a | (b << 4))
    return out


# ---- awnings (toldos): pattern, second colour and where they hang, read from the sheet's notes ----------
# Texel 19: rgb = second colour (stripes / edge bands), a = pattern (0 solid, 1 stripes, 2 edge bands)
# | place << 2 (0 balcony doors, 1 windows, 2 both, 3 shops only) | drop << 4 (mostly lowered / vertical) | scallop << 5 | 128.
# Explicit sheet fields win over the notes: awn2, awn_style, awn_place, awn_drop, awn_scallop.
AWN_COL = {
    'white': (238, 235, 227), 'cream': (233, 224, 200), 'ivory': (233, 224, 200), 'beige': (214, 199, 165),
    'sand': (214, 199, 165), 'tan': (184, 154, 112), 'grey': (164, 165, 162), 'gray': (164, 165, 162),
    'silver': (184, 186, 184), 'black': (42, 42, 42), 'red': (181, 58, 52), 'burgundy': (116, 40, 46),
    'maroon': (110, 42, 42), 'wine': (116, 40, 46), 'pink': (217, 160, 160), 'salmon': (222, 150, 120),
    'orange': (210, 122, 58), 'ochre': (196, 154, 74), 'yellow': (226, 194, 78), 'gold': (208, 168, 80),
    'green': (46, 122, 85), 'teal': (46, 138, 122), 'turquoise': (58, 154, 144), 'olive': (106, 112, 64),
    'blue': (61, 94, 150), 'navy': (42, 58, 92), 'brown': (122, 90, 64), 'terracotta': (176, 88, 62),
}
_CW = '|'.join(sorted(AWN_COL, key=len, reverse=True))


def _lum(c):
    return (0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]) / 255


def _sat(c):
    return (max(c) - min(c)) / max(max(c), 1)


def awning_style(s):
    import re
    awn = hexrgb(s.get('awn'))
    note = (s.get('notes') or '').lower().replace('gray', 'grey')
    # the clauses that talk about awnings (a few words either side)
    clauses = [m.group(0) for m in re.finditer(r'([\w/&-]+[ ,]+){0,6}awnings?([ ,]+[\w/&-]+){0,6}', note)]
    txt = ' | '.join(clauses)
    pattern, c2 = 0, None
    m = re.search(r'awnings? with (?:\w+ )?(%s)[ -](?:vertical )?(?:stripes|trim|bands?|edges?|borders?)' % _CW, txt)
    if m:
        pattern, c2 = 2, AWN_COL[m.group(1)]
    elif 'strip' in txt:
        pattern = 1
        m = re.search(r'(%s)(?:[ -]?(?:and|&|/|-)[ -]?)(%s)[ -]+(?:striped|stripes)' % (_CW, _CW), txt)
        if m:
            a, b = AWN_COL[m.group(1)], AWN_COL[m.group(2)]
            # the one further from the sheet's colour is the stripe colour
            d = lambda c: sum((x - y) ** 2 for x, y in zip(c, awn))
            c2 = a if d(a) > d(b) else b
    if pattern == 1 and c2 is None:
        # "beige striped": two tones of the same colour; "green striped": the colour and white
        c2 = (238, 234, 224) if (_lum(awn) < 0.55 or _sat(awn) > 0.35) else tuple(int(v * 0.72) for v in awn)
    win = bool(re.search(r'awnings? over (?:the |both |two |all |most |several |some |its |upper |top |side |first-floor |\w+ ){0,3}windows'
                         r'|windows? (?:with|under) (?:an? |big |small |\w+ ){0,3}(?:\w+ )?awning|drop awnings? on', txt))
    place = 1 if (win or s.get('balc') in (None, 'none')) else 0
    if win and s.get('balc') not in (None, 'none'):
        place = 2
    # awnings that only hang over shops / bars on the ground floor (place 3: no awnings on the upper floors)
    segs = [g for g in re.split(r'[,;.]', note) if 'awning' in g]
    shop = re.compile(r"shop|\bbar\b(?![ -]*rail)|caf|grocer|bakery|baker|restaurant|\bstores?\b|pharmac|fruit|kiosk|at ground|\bin (?:the |a )?[\w -]*ground[ -]floor|over the ground[ -]floor|"
                      r"fascia|over (?:the |a |wide |grey |\w+ ){0,3}shutter|showroom|boutique|butcher|market|\bsign\b|porch|over the (?:entrance|door)")
    if segs and all(shop.search(g) for g in segs) and not win:
        place = 3
    drop = bool(re.search(r'lowered|drawn down|\bdrop\b|vertical awn|roll-down|curtain|closing|closed by|hidden behind', txt))
    scallop = 'scallop' in txt
    st = s.get('awn_style')
    if st in ('solid', 'striped', 'bands'):
        pattern = {'solid': 0, 'striped': 1, 'bands': 2}[st]
    if s.get('awn2'):
        c2 = hexrgb(s.get('awn2'))
    if c2 is None:
        c2 = (238, 234, 224)
    pl = s.get('awn_place')
    if pl in ('balconies', 'windows', 'both', 'shops'):
        place = {'balconies': 0, 'windows': 1, 'both': 2, 'shops': 3}[pl]
    if 'awn_drop' in s: drop = bool(s['awn_drop'])
    if 'awn_scallop' in s: scallop = bool(s['awn_scallop'])
    return tuple(int(v) for v in c2), pattern | (place << 2) | (16 if drop else 0) | (32 if scallop else 0) | 128


def encode(s, bay_w, annotated):
    """Sheet dict -> uint8[16*4]. Ground floors holding shops are taller (up to 4.2 m): texel 13.g carries that
    cap in dm (0 = every floor the same height); the shader and the worker derive the actual heights."""
    gfh = 4.2 if any(c in (s.get('ground') or '') for c in 'SRVIA') else 0.0
    r = np.zeros((TEX, 4), np.uint8)
    up = s.get('upper') or ''
    r[0, :3] = hexrgb(s.get('wall')); r[0, 3] = MAT.get(s.get('mat'), 0) | (W2AT.get(s.get('wall2_at'), 0) << 3)
    r[1, :3] = hexrgb(s.get('wall2'), tuple(r[0, :3])); r[1, 3] = MAT.get(s.get('wall2_mat'), 0)
    r[2, :3] = hexrgb(s.get('base'), (140, 136, 130))
    r[2, 3] = min(31, int(round(float(s.get('base_h') or 0) * 10))) | (BASEMAT.get(s.get('base_mat'), 0) << 5)
    r[3, :3] = hexrgb(s.get('shut'), (230, 228, 222)); r[3, 3] = SHUT.get(s.get('shut_type'), 1)
    r[4, :3] = hexrgb(s.get('frame'), (226, 226, 224))
    r[4, 3] = BALC.get(s.get('balc'), 0) | (RAIL.get(s.get('rail'), 0) << 2) | (32 if s.get('cornice') else 0) | (64 if s.get('attic') else 0)
    r[5, :3] = hexrgb(s.get('rail_col'), (34, 34, 36)); r[5, 3] = KIND.get(s.get('kind'), 0)
    if s.get('awn'):
        r[6, :3] = hexrgb(s.get('awn')); r[6, 3] = 1
        c2, flags = awning_style(s)
        r[19, :3] = c2; r[19, 3] = flags
    L = letters(up or 'W', UP, 16)
    r[7] = L[:4]; r[8] = L[4:]
    r[9] = letters(s.get('ground') or 'X', GR, 8)
    signs = [hexrgb(c) for c in (s.get('signs') or [])]
    if len(signs) > 0: r[10, :3] = signs[0]
    if len(signs) > 1: r[11, :3] = signs[1]
    if len(signs) > 2: r[14, :3] = signs[2]
    r[10, 3] = max(1, min(len(up), 16))
    r[11, 3] = int(np.clip(round(bay_w * 10), 12, 255))
    r[12] = letters(s.get('top') or '', UP, 8)
    r[13] = (int(np.clip(float(s.get('win_w') or 0.45), 0.15, 0.95) * 255), int(round(gfh * 10)),
             1 if annotated else 0, min(int(s.get('floors') or 0), 255))
    r[14, 3] = PARAPET.get(s.get('parapet'), 0)
    if s.get('slab'):
        r[15, :3] = hexrgb(s.get('slab')); r[15, 3] = 1
    r[16, :3] = hexrgb(s.get('parapet_col'), tuple(r[0, :3])); r[16, 3] = int(np.clip(float(s.get('conf', 0.8)) * 100, 0, 100))
    if s.get('door_col'):
        r[17, :3] = hexrgb(s.get('door_col')); r[17, 3] = 1
    if s.get('shopshut_col'):
        r[18, :3] = hexrgb(s.get('shopshut_col')); r[18, 3] = 1
    return r.ravel()


# ---- sheets for parcels nobody annotated: plausible for the building's style, stable per parcel ----------
def _rng(key):
    return np.random.default_rng(int(hashlib.md5(key.encode()).hexdigest()[:8], 16))


def _hex(c):
    return '#%02X%02X%02X' % tuple(int(np.clip(v, 0, 255)) for v in c)


PAL_RENDER = [(232, 227, 212), (217, 184, 122), (240, 228, 194), (217, 163, 133), (232, 209, 153), (214, 206, 196),
              (236, 233, 226), (226, 200, 168), (205, 196, 182)]
PAL_BRICK = [(153, 89, 61), (168, 107, 71), (140, 79, 54), (186, 140, 99), (125, 74, 51)]
PAL_SHUT = [(236, 234, 228), (204, 189, 158), (92, 120, 84), (115, 84, 61), (158, 160, 160), (236, 234, 228)]


def synth(key, style, floors, fe):
    """Sheet for a parcel without an annotation. style: buildings.S_* ; fe: measured photo colour or None."""
    g = _rng(key)
    pick = lambda a: a[int(g.integers(len(a)))]
    brick = bool(fe and fe[3] & 2) if fe else (style == 1 and g.random() < 0.38)
    if fe:
        wall = (fe[0], fe[1], fe[2])
    else:
        wall = pick(PAL_BRICK) if brick else pick(PAL_RENDER)
    s = {'wall': _hex(wall), 'mat': 'brick' if brick else 'render', 'wall2_at': 'none', 'base_h': 0.0,
         'shut': _hex(pick(PAL_SHUT)), 'shut_type': 'roller', 'frame': '#E2E2E0', 'win_w': 0.45, 'balc': 'none', 'rail': 'none'}
    if style in (0, 6):          # old town house / rural
        s.update(kind='house', upper=pick(['WW', 'FW', 'WFW', 'FF', 'W']), ground=pick(['DW', 'DWG', 'GD', 'WDW', 'DG']),
                 base='#8E8A85', base_mat=pick(['stone', 'render']), base_h=round(0.6 + 0.6 * g.random(), 1),
                 shut=_hex(pick([(92, 120, 84), (115, 84, 61), (236, 234, 228), (204, 189, 158)])), shut_type=pick(['roller', 'louvred']))
        if s['upper'].count('F'): s.update(rail='iron', rail_col=pick(['#1E1E20', '#2A3A30']))
    elif style == 1:             # 1960s-80s block
        s.update(kind='block', upper=pick(['BW', 'WBW', 'BWWB', 'BB', 'WBBW', 'BWB']), ground=pick(['SPS', 'RPS', 'GPR', 'SPG', 'SSPS', 'RPG']),
                 balc='individual', rail=pick(['iron', 'iron', 'masonry', 'brick' if brick else 'masonry']),
                 rail_col=pick(['#1E1E20', '#1E1E20', '#E8E8E4', '#2E3A30']),
                 base='#8E8A85', base_mat=pick(['stone', 'tile']), base_h=round(0.5 + 0.7 * g.random(), 1),
                 wall2_at=pick(['none', 'none', 'ground', 'bands']), wall2=_hex(pick([(170, 164, 156), (214, 206, 196), (120, 116, 112)])),
                 wall2_mat=pick(['stone', 'render', 'tile']), awn=pick([None, None, '#2E7A55', '#8A5A35', '#C9C0A6']))
    elif style == 2:             # recent block
        s.update(kind='block', upper=pick(['CC', 'BWB', 'GW', 'WCC', 'BB', 'CWC']), ground=pick(['SPS', 'VPV', 'GPS', 'SPG', 'XPG']),
                 balc=pick(['continuous', 'individual']), rail=pick(['glass', 'masonry', 'iron', 'panel']),
                 rail_col=pick(['#B8BCBC', '#E8E8E4', '#3A3A3C']), base_h=0.0, win_w=0.55,
                 wall2_at=pick(['none', 'ground', 'balconies', 'strips']), wall2=_hex(pick([(120, 116, 112), (232, 230, 224), (180, 120, 90)])),
                 wall2_mat=pick(['tile', 'render', 'stone']), shut=_hex(pick([(160, 162, 162), (236, 234, 228), (90, 92, 94)])))
    elif style == 3:             # villa / detached house
        s.update(kind='villa', upper=pick(['WW', 'WBW', 'WFW', 'BW']), ground=pick(['DWW', 'WDW', 'GDW', 'WWD']), balc='individual',
                 rail=pick(['iron', 'masonry', 'glass']), rail_col=pick(['#1E1E20', '#E8E8E4']), win_w=0.4,
                 shut=_hex(pick([(236, 234, 228), (92, 120, 84), (115, 84, 61), (204, 189, 158)])), shut_type=pick(['roller', 'louvred']))
    elif style == 4:             # industrial
        s.update(kind='industrial', mat=pick(['metal', 'concrete', 'render', 'corrugated']), upper=pick(['HH', 'H', 'XHX']),
                 ground=pick(['IXP', 'IXI', 'XIX', 'PXI']), shut_type='none', win_w=0.8,
                 wall=_hex(fe[:3]) if fe else _hex(pick([(186, 188, 190), (158, 162, 166), (205, 198, 184), (150, 152, 148)])))
    elif style == 5:             # commercial
        s.update(kind='commercial', mat=pick(['render', 'metal', 'concrete']), upper=pick(['GG', 'HH', 'XX']), ground=pick(['VV', 'VPV', 'SSS']),
                 shut_type='none', win_w=0.8)
    elif style == 7:             # civic / school
        s.update(kind='public', upper=pick(['WWWW', 'HH', 'WWW']), ground=pick(['WPWW', 'WWPW', 'VPV']), win_w=0.6, shut_type=pick(['none', 'roller']))
    else:                        # church
        s.update(kind='church', upper='X', ground='XPX', shut_type='none', mat=pick(['stone', 'render']))
    if s.get('awn'):
        s['awn_style'] = pick(['solid', 'striped', 'striped'])
    s['floors'] = floors
    return s
