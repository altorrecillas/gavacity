"""Gavá City wordmark as plain SVG paths (no font file in the game).

Letters: Noto Sans Display (SIL Open Font License 1.1, /usr/share/fonts/truetype/noto), drawn as outlines, so
the logo is the same on every device and costs a few KB. Kerning is set by hand for these letters.

  python3 tools/ui/make_logo.py            -> assets/ui/logo.svg, and the same SVG inlined in index.html between
                                              the <!--logo--> markers (no request, no flash at first paint)
"""
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from ttglyphs import TTFont  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
NOTO = '/usr/share/fonts/truetype/noto/'
BOLD = TTFont(NOTO + 'NotoSansDisplay-Bold.ttf')
REG = TTFont(NOTO + 'NotoSansDisplay-Regular.ttf')


def word(font, text, size, x, y, track=0.0, kern=None, accents=None):
    """Paths of a word starting at x on baseline y; track and kern in em. Returns (path data, end x).
    With a list in accents, contours above the cap height (the acute of Á) go there instead."""
    kern = kern or {}
    d = []
    letters = []                                # one path per letter (staggered entrance)
    cap = y - 0.714 * size * 1.02
    for i, ch in enumerate(text):
        parts, adv = font.path(ch, x, y, size, split=True)
        if ch == 'I' and font is REG:
            # this Noto build draws a serifed I; the logo wants the plain sans bar (stem 0.089 em)
            sw, ct = 0.089 * size, y - 0.714 * size
            x0 = x + (adv - sw) / 2
            parts = [('M%.2f %.2fH%.2fV%.2fH%.2fZ' % (x0, ct, x0 + sw, y, x0), ct)]
        mine = []
        for p, top in parts:
            (accents if accents is not None and top < cap else mine).append(p)
        d += mine
        letters.append(''.join(mine))
        x += adv + track * size
        if i + 1 < len(text):
            x += kern.get(ch + text[i + 1], 0.0) * size
    word.letters = letters
    return ''.join(d), x - track * size


def build():
    S = 200                                     # cap height of GAVÁ is ~0.71 em
    # main word: heavy, tight; A-V and V-Á are the classic kerning pairs
    gk = {'AV': -0.075, 'VÁ': -0.075, 'GA': -0.01}
    _, w_main = word(BOLD, 'GAVÁ', S, 0, 0, -0.01, gk)
    top = 0.97 * S                              # room for the acute accent above the caps
    base = top + 0.0 * S
    acc = []
    main, _ = word(BOLD, 'GAVÁ', S, 0, base, -0.01, gk, acc)
    letters = word.letters
    # sub word: light, widely spaced, centred under the main word, between two rules
    s2 = 0.25 * S
    tr = 0.62
    _, w_sub = word(REG, 'CITY', s2, 0, 0, tr)
    gap = 0.20 * S                              # space between the main baseline and the sub cap line
    y2 = base + gap + 0.714 * s2
    x2 = (w_main - w_sub) / 2
    sub, _ = word(REG, 'CITY', s2, x2, y2, tr)
    ry = y2 - 0.714 * s2 / 2                    # rules at mid cap height
    pad = 0.09 * S
    rules = [(0.0, x2 - pad), (x2 + w_sub + pad, w_main)]
    th = 0.018 * S
    W, H = w_main, y2 + 0.02 * S
    f = lambda v: ('%.2f' % v).rstrip('0').rstrip('.')
    rr = ''.join('<rect x="%s" y="%s" width="%s" height="%s"/>' % (f(a), f(ry - th / 2), f(b - a), f(th)) for a, b in rules)
    svg = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="%s %s %s %s" role="img" aria-label="Gavá City">'
           '<defs><linearGradient id="lgFace" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/>'
           '<stop offset="1" stop-color="#efe6d6"/></linearGradient></defs>'
           '<g class="lg-main" fill="url(#lgFace)">%s</g><path class="lg-acc" fill="#f2b33d" d="%s"/>'
           '<path class="lg-sub" fill="#fff" d="%s"/><g class="lg-rule" fill="#f2b33d">%s</g></svg>'
           % (f(-0.02 * S), f(0), f(W + 0.04 * S), f(H),
              ''.join('<path class="lg-l" style="--i:%d" d="%s"/>' % (k, l) for k, l in enumerate(letters)),
              ''.join(acc), sub, rr))
    return svg


if __name__ == '__main__':
    svg = build()
    out = os.path.join(ROOT, 'assets', 'ui', 'logo.svg')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    open(out, 'w').write(svg)
    print(out, len(svg), 'bytes')
    idx = os.path.join(ROOT, 'index.html')
    html = open(idx, encoding='utf-8').read()
    a, b = html.find('<!--logo-->'), html.find('<!--/logo-->')
    if a >= 0 and b > a:
        open(idx, 'w', encoding='utf-8').write(html[:a + len('<!--logo-->')] + svg + html[b:])
        print(idx, 'logo inlined')
