"""Per-building facade attributes from the Catastro facade photographs (Dirección General del Catastro).

  fachadas.py fetch   <raw>      download one photo per cadastral parcel in the play area (resumable, 1 req/s)
  fachadas.py analyse <raw>      derive facade attributes → <raw>/fachadas/features.json

The photos are only a local, private cache used to measure each building's facade (wall colour,
exposed brick, ground floor type). They are never copied into the game or the repository: the
game only receives the derived numbers. Source: © Dirección General del Catastro.
"""
import os, sys, time, json, pickle, math
import urllib.request

URL = 'https://ovc.catastro.meh.es/OVCServWeb/OVCWcfLibres/OVCFotoFachada.svc/RecuperarFotoFachadaGet?ReferenciaCatastral='
UA = 'GavaNite-mapbuild/0.1'
PLAY = (-2500, -3000, 2500, 3000)
CENTRE = (-1300, -1650)          # Gavà old town: fetch outward from here


def refs_in_play(raw):
    with open(os.path.join(raw, '_cache', 'catastro.pkl'), 'rb') as fh:
        pieces, binfo = pickle.load(fh)
    best = {}
    for p in pieces:
        c = p['poly'].representative_point()
        if not (PLAY[0] <= c.x <= PLAY[2] and PLAY[1] <= c.y <= PLAY[3]):
            continue
        ref = p['bid'][:14]
        d = math.hypot(c.x - CENTRE[0], c.y - CENTRE[1])
        if ref not in best or d < best[ref]:
            best[ref] = d
    return [r for r, _ in sorted(best.items(), key=lambda kv: kv[1])]


def fetch(raw):
    out = os.path.join(raw, 'fachadas')
    os.makedirs(out, exist_ok=True)
    refs = refs_in_play(raw)
    todo = [r for r in refs if not os.path.exists(os.path.join(out, r + '.jpg')) and not os.path.exists(os.path.join(out, r + '.none'))]
    print('parcels', len(refs), 'to fetch', len(todo), flush=True)
    t_last = 0.0
    ok = miss = err = 0
    for k, ref in enumerate(todo):
        wait = 1.0 - (time.time() - t_last)
        if wait > 0:
            time.sleep(wait)
        t_last = time.time()
        try:
            req = urllib.request.Request(URL + ref, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
                ctype = r.headers.get('Content-Type', '')
            if 'jpeg' in ctype and len(data) > 4000 and data[:2] == b'\xff\xd8':
                with open(os.path.join(out, ref + '.jpg'), 'wb') as fh:
                    fh.write(data)
                ok += 1
            else:
                open(os.path.join(out, ref + '.none'), 'w').close()
                miss += 1
        except Exception as e:                      # network hiccup: retry on the next run
            err += 1
            print('error', ref, type(e).__name__, str(e)[:80], flush=True)
            time.sleep(5)
        if k % 200 == 0:
            print(f'{k}/{len(todo)} ok {ok} none {miss} err {err}', flush=True)
    print(f'done ok {ok} none {miss} err {err}', flush=True)


if __name__ == '__main__':
    cmd, raw = sys.argv[1], sys.argv[2]
    if cmd == 'fetch':
        fetch(raw)
    elif cmd == 'analyse':
        import fachadas_analyse
        fachadas_analyse.run(raw)
