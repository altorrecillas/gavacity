"""Parser for Spanish Cadastre (Dirección General del Catastro) INSPIRE Buildings GML.

Produces building parts with exact footprints (EPSG:25831) and floors above ground,
joined with the parent building's current use and construction year.
Source: © Dirección General del Catastro — https://www.catastro.hacienda.gob.es/
"""
import xml.etree.ElementTree as ET

NS = {
    'gml': 'http://www.opengis.net/gml/3.2',
    'bu-ext2d': 'http://inspire.jrc.ec.europa.eu/schemas/bu-ext2d/2.0',
    'bu-core2d': 'http://inspire.jrc.ec.europa.eu/schemas/bu-core2d/2.0',
    'base': 'urn:x-inspire:specification:gmlas:BaseTypes:3.2',
}
GML = '{http://www.opengis.net/gml/3.2}'


def _poslist(el):
    vals = [float(v) for v in el.text.split()]
    return [(vals[i], vals[i + 1]) for i in range(0, len(vals), 2)]


def _polygons(feature):
    """Return list of (exterior, [holes]) rings found in the feature."""
    polys = []
    for patch in feature.iter(GML + 'PolygonPatch'):
        ext = patch.find(GML + 'exterior')
        if ext is None:
            continue
        pl = ext.find('.//' + GML + 'posList')
        if pl is None:
            continue
        holes = []
        for interior in patch.findall(GML + 'interior'):
            hp = interior.find('.//' + GML + 'posList')
            if hp is not None:
                holes.append(_poslist(hp))
        polys.append((_poslist(pl), holes))
    return polys


def _local_tag(el):
    return el.tag.split('}', 1)[-1]


def parse_buildings(path):
    """Map building id -> dict(use, year, dwellings, condition)."""
    out = {}
    for ev, el in ET.iterparse(path, events=('end',)):
        if _local_tag(el) != 'Building':
            continue
        bid = el.get(GML + 'id', '').replace('ES.SDGC.BU.', '')
        info = {'use': None, 'year': None, 'dwellings': 0, 'condition': None, 'polys': _polygons(el)}
        for child in el.iter():
            t = _local_tag(child)
            if t == 'currentUse' and child.text:
                info['use'] = child.text.strip()
            elif t == 'beginning' and child.text and info['year'] is None:
                try:
                    info['year'] = int(child.text[:4])
                except ValueError:
                    pass
            elif t == 'numberOfDwellings' and child.text:
                try:
                    info['dwellings'] = int(child.text)
                except ValueError:
                    pass
            elif t == 'conditionOfConstruction' and child.text:
                info['condition'] = child.text.strip()
        out[bid] = info
        el.clear()
    return out


def parse_parts(path):
    """Yield building parts: dict(id, building, floors, below, polys)."""
    for ev, el in ET.iterparse(path, events=('end',)):
        if _local_tag(el) != 'BuildingPart':
            continue
        pid = el.get(GML + 'id', '').replace('ES.SDGC.BU.', '')
        floors = 0
        below = 0
        for child in el.iter():
            t = _local_tag(child)
            if t == 'numberOfFloorsAboveGround' and child.text:
                try:
                    floors = int(child.text)
                except ValueError:
                    floors = 0
            elif t == 'numberOfFloorsBelowGround' and child.text:
                try:
                    below = int(child.text)
                except ValueError:
                    below = 0
        yield {'id': pid, 'building': pid.split('_part')[0], 'floors': floors,
               'below': below, 'polys': _polygons(el)}
        el.clear()


def parse_other(path):
    """Yield other constructions (pools etc.): dict(id, nature, polys)."""
    for ev, el in ET.iterparse(path, events=('end',)):
        if _local_tag(el) != 'OtherConstruction':
            continue
        nature = None
        for child in el.iter():
            if _local_tag(child) == 'constructionNature' and child.text:
                nature = child.text.strip()
        yield {'id': el.get(GML + 'id', ''), 'nature': nature, 'polys': _polygons(el)}
        el.clear()


def parse_zoning(path):
    """Cadastral zoning: yields (zone id, kind, polys); kind 'block' = urban manzana, 'rural' = polígono."""
    for ev, el in ET.iterparse(path, events=('end',)):
        if _local_tag(el) != 'CadastralZoning':
            continue
        zid = el.get(GML + 'id', '').replace('ES.SDGC.CP.Z.', '')
        kind = 'rural' if len(zid) > 5 and zid[5] == 'A' else 'block'
        yield zid, kind, _polygons(el)
        el.clear()


def parse_parcels(path):
    """Cadastral parcels: yields (parcel ref, polys)."""
    for ev, el in ET.iterparse(path, events=('end',)):
        if _local_tag(el) != 'CadastralParcel':
            continue
        ref = el.get(GML + 'id', '').replace('ES.SDGC.CP.', '')
        yield ref, _polygons(el)
        el.clear()
