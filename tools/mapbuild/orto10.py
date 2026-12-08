"""High-resolution orthophoto tiles over the carriageway, for road-marking extraction (tools/mapbuild/marks.py).

ICGC ortofoto 10 cm (2020) through the open WMS (CC BY 4.0, Institut Cartogràfic i Geològic de Catalunya). Only the
100 m tiles that touch the asphalt polygon of the vectors step are fetched, at 1 request per second, into the
private cache <raw>/orto10/<i>_<j>.jpg (tile i covers x in [100 i, 100 i + 100), j covers z likewise). A tile the
10 cm flight does not cover (blank) is fetched again from the 25 cm 2025 layer, upsampled by the server.

    python3 orto10.py <raw>
"""
import os, sys, time, pickle, urllib.request

WMS = 'https://geoserveis.icgc.cat/servei/catalunya/orto-territorial/wms'
UA = 'GavaNite-mapbuild/0.1'
E0, N0 = 417700, 4571600
TILE, PX = 100, 1000
LAYERS = ('ortofoto_10cm_color_2020', 'ortofoto_25cm_color_2025')


def url(layer, i, j):
    e0, e1 = E0 + i * TILE, E0 + i * TILE + TILE
    n1, n0 = N0 - j * TILE, N0 - j * TILE - TILE
    return (f'{WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS={layer}&STYLES=&CRS=EPSG:25831'
            f'&BBOX={e0},{n0},{e1},{n1}&WIDTH={PX}&HEIGHT={PX}&FORMAT=image/jpeg')


def blank(data):
    from PIL import Image
    import io
    import numpy as np
    a = np.asarray(Image.open(io.BytesIO(data)).convert('L').resize((100, 100)))
    return (a > 250).mean() > 0.5


def tiles(raw):
    import shapely
    from shapely.geometry import box
    with open(os.path.join(raw, '_cache', 'vectors_geo.pkl'), 'rb') as fh:
        A = pickle.load(fh)['asphalt']
    A = A.buffer(5)
    shapely.prepare(A)
    return [(i, j) for j in range(-30, 30) for i in range(-25, 25)
            if A.intersects(box(i * TILE, j * TILE, i * TILE + TILE, j * TILE + TILE))]


def run(raw):
    d = os.path.join(raw, 'orto10')
    os.makedirs(d, exist_ok=True)
    todo = tiles(raw)
    print('tiles', len(todo), flush=True)
    got = fb = 0
    for k, (i, j) in enumerate(todo):
        out = os.path.join(d, f'{i}_{j}.jpg')
        if os.path.exists(out):
            continue
        for li, layer in enumerate(LAYERS):
            for attempt in range(4):
                try:
                    req = urllib.request.Request(url(layer, i, j), headers={'User-Agent': UA})
                    data = urllib.request.urlopen(req, timeout=60).read()
                    break
                except Exception as e:
                    print('retry', i, j, e, flush=True)
                    time.sleep(5 * (attempt + 1))
            else:
                data = None
            time.sleep(1.0)
            if data and data[:2] == b'\xff\xd8' and not blank(data):
                fb += li
                with open(out + '.part', 'wb') as fh:
                    fh.write(data)
                os.replace(out + '.part', out)
                got += 1
                break
        if k % 100 == 0:
            print(k, len(todo), 'fetched', got, 'from 25 cm', fb, flush=True)
    print('done fetched', got, 'from 25 cm', fb)


if __name__ == '__main__':
    run(sys.argv[1])
