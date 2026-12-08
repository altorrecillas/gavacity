"""Windowed reads from remote Cloud-Optimized GeoTIFFs (HTTP Range), used for the ICGC LiDAR models (CC BY 4.0).

  cog.py <url> <level> <E0> <N0> <E1> <N1> <out.npy>
"""
import os, sys, math
_libs = os.environ.get('GAVA_PYLIBS')
if _libs:
    sys.path.insert(0, _libs)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import tifffile, urllib.request
from concurrent.futures import ThreadPoolExecutor
from httpfile import HTTPFile


def fetch_range(url, a, n):
    req = urllib.request.Request(url, headers={'Range': f'bytes={a}-{a + n - 1}'})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                return r.read()
        except Exception as e:
            if attempt == 5:
                raise
            import time; time.sleep(2 + attempt * 3)


def read_window(url, level, E0, N0, E1, N1, threads=8, log=print):
    f = HTTPFile(url, block=1 << 18)
    t = tifffile.TiffFile(f)
    p0 = t.pages[0]
    sx, sy = p0.tags['ModelPixelScaleTag'].value[:2]
    tie = p0.tags['ModelTiepointTag'].value
    ox, oy = tie[3], tie[4]
    page = t.pages[level]
    fac = p0.shape[1] / page.shape[1]
    res = sx * fac
    tw, th = page.tilewidth, page.tilelength
    ntx = math.ceil(page.shape[1] / tw)
    eps = 1e-4   # tiepoints carry float noise (e.g. 401999.99999997): snap to the pixel grid
    c0 = int(math.floor((E0 - ox) / res + eps)); c1 = int(math.ceil((E1 - ox) / res - eps))
    r0 = int(math.floor((oy - N1) / res + eps)); r1 = int(math.ceil((oy - N0) / res - eps))
    out = np.full((r1 - r0, c1 - c0), np.nan, np.float32)
    offs, cnts = page.dataoffsets, page.databytecounts
    jobs = []
    for ty in range(r0 // th, (r1 - 1) // th + 1):
        for tx in range(c0 // tw, (c1 - 1) // tw + 1):
            k = ty * ntx + tx
            if cnts[k] > 0:
                jobs.append((ty, tx, k))
    log(f'level {level} res {res:.3f} m  window {out.shape}  tiles {len(jobs)}')
    done = [0, 0]

    def work(job):
        ty, tx, k = job
        raw = fetch_range(url, offs[k], cnts[k])
        tile = page.decode(raw, k)[0]
        tile = np.asarray(tile).reshape(th, tw)
        done[0] += 1; done[1] += len(raw)
        if done[0] % 50 == 0:
            log(f'  {done[0]}/{len(jobs)} tiles  {done[1] / 1e6:.0f} MB')
        return ty, tx, tile

    with ThreadPoolExecutor(threads) as ex:
        for ty, tx, tile in ex.map(work, jobs):
            ya, xa = ty * th, tx * tw
            ys, xs = max(ya, r0), max(xa, c0)
            ye, xe = min(ya + th, r1), min(xa + tw, c1)
            if ys < ye and xs < xe:
                out[ys - r0:ye - r0, xs - c0:xe - c0] = tile[ys - ya:ye - ya, xs - xa:xe - xa]
    out[out < -1000] = np.nan
    # georef of the window (top-left corner, pixel size)
    geo_ = (round(ox + c0 * res, 3), round(oy - r0 * res, 3), round(res, 6))
    log(f'done  {done[1] / 1e6:.0f} MB downloaded')
    return out, geo_


if __name__ == '__main__':
    url, level = sys.argv[1], int(sys.argv[2])
    E0, N0, E1, N1 = map(float, sys.argv[3:7])
    arr, g = read_window(url, level, E0, N0, E1, N1)
    np.save(sys.argv[7], arr)
    with open(sys.argv[7] + '.geo', 'w') as fh:
        fh.write(' '.join(map(str, g)))
    print('saved', sys.argv[7], arr.shape, g, 'nan', int(np.isnan(arr).sum()))
