"""Minimal TrueType reader: glyph outlines (simple and composite) as SVG path data, and advance widths.

Enough to turn a few letters of an OFL font (Noto) into vector paths for the logo, so the game needs no font
file. No hinting, no GPOS kerning (the caller kerns by hand).
"""
import struct


class TTFont:
    def __init__(self, path):
        self.b = open(path, 'rb').read()
        n = struct.unpack_from('>H', self.b, 4)[0]
        self.t = {}
        for i in range(n):
            tag, _, off, ln = struct.unpack_from('>4sIII', self.b, 12 + 16 * i)
            self.t[tag.decode('latin1')] = (off, ln)
        if 'glyf' not in self.t:
            raise ValueError('not a glyf (TrueType outline) font')
        head = self.t['head'][0]
        self.upm = struct.unpack_from('>H', self.b, head + 18)[0]
        self.locfmt = struct.unpack_from('>h', self.b, head + 50)[0]
        self.nglyphs = struct.unpack_from('>H', self.b, self.t['maxp'][0] + 4)[0]
        self.nhm = struct.unpack_from('>H', self.b, self.t['hhea'][0] + 34)[0]
        self._cmap()

    def _cmap(self):
        base = self.t['cmap'][0]
        n = struct.unpack_from('>H', self.b, base + 2)[0]
        best = None
        for i in range(n):
            pid, eid, off = struct.unpack_from('>HHI', self.b, base + 4 + 8 * i)
            fmt = struct.unpack_from('>H', self.b, base + off)[0]
            if fmt == 4 and pid in (0, 3) and best is None:
                best = base + off
        if best is None:
            raise ValueError('no format 4 cmap')
        o = best
        segx2 = struct.unpack_from('>H', self.b, o + 6)[0]
        seg = segx2 // 2
        ends = struct.unpack_from('>%dH' % seg, self.b, o + 14)
        starts = struct.unpack_from('>%dH' % seg, self.b, o + 16 + segx2)
        deltas = struct.unpack_from('>%dh' % seg, self.b, o + 16 + 2 * segx2)
        roff_at = o + 16 + 3 * segx2
        roffs = struct.unpack_from('>%dH' % seg, self.b, roff_at)
        self.cmap = {}
        for k in range(seg):
            for c in range(starts[k], ends[k] + 1):
                if c == 0xFFFF:
                    continue
                if roffs[k] == 0:
                    g = (c + deltas[k]) & 0xFFFF
                else:
                    a = roff_at + 2 * k + roffs[k] + 2 * (c - starts[k])
                    g = struct.unpack_from('>H', self.b, a)[0]
                    g = (g + deltas[k]) & 0xFFFF if g else 0
                self.cmap[c] = g

    def advance(self, gid):
        hm = self.t['hmtx'][0]
        i = min(gid, self.nhm - 1)
        return struct.unpack_from('>H', self.b, hm + 4 * i)[0]

    def _loc(self, gid):
        lo = self.t['loca'][0]
        if self.locfmt == 0:
            a, b = struct.unpack_from('>HH', self.b, lo + 2 * gid)
            return 2 * a, 2 * b
        return struct.unpack_from('>II', self.b, lo + 4 * gid)

    def contours(self, gid, m=(1, 0, 0, 1, 0, 0)):
        """List of contours, each a list of (x, y, on_curve), transformed by m = (a, b, c, d, e, f)."""
        a0, a1 = self._loc(gid)
        if a1 <= a0:
            return []
        g = self.t['glyf'][0] + a0
        nc = struct.unpack_from('>h', self.b, g)[0]
        p = g + 10
        out = []
        if nc >= 0:
            ends = struct.unpack_from('>%dH' % nc, self.b, p); p += 2 * nc
            ilen = struct.unpack_from('>H', self.b, p)[0]; p += 2 + ilen
            npt = ends[-1] + 1 if nc else 0
            flags = []
            while len(flags) < npt:
                f = self.b[p]; p += 1
                flags.append(f)
                if f & 8:
                    r = self.b[p]; p += 1
                    flags += [f] * r
            xs, ys = [], []
            for coords, short, same in ((xs, 2, 16), (ys, 4, 32)):
                v = 0
                for f in flags:
                    if f & short:
                        d = self.b[p]; p += 1
                        v += d if f & same else -d
                    elif not f & same:
                        v += struct.unpack_from('>h', self.b, p)[0]; p += 2
                    coords.append(v)
            a, b, c, d, e, f_ = m
            pts = [(a * x + c * y + e, b * x + d * y + f_, fl & 1) for x, y, fl in zip(xs, ys, flags)]
            s = 0
            for en in ends:
                out.append(pts[s:en + 1]); s = en + 1
            return out
        while True:                                     # composite glyph
            fl, cg = struct.unpack_from('>HH', self.b, p); p += 4
            if fl & 1:
                dx, dy = struct.unpack_from('>hh', self.b, p); p += 4
            else:
                dx, dy = struct.unpack_from('>bb', self.b, p); p += 2
            sa, sb, sc, sd = 1.0, 0.0, 0.0, 1.0
            if fl & 8:
                sa = sd = struct.unpack_from('>h', self.b, p)[0] / 16384; p += 2
            elif fl & 0x40:
                sa, sd = (v / 16384 for v in struct.unpack_from('>hh', self.b, p)); p += 4
            elif fl & 0x80:
                sa, sb, sc, sd = (v / 16384 for v in struct.unpack_from('>hhhh', self.b, p)); p += 8
            if not fl & 2:
                dx = dy = 0                             # point matching: not needed for Latin accents
            a, b, c, d, e, f_ = m
            sub = (a * sa + c * sb, b * sa + d * sb, a * sc + c * sd, b * sc + d * sd,
                   a * dx + c * dy + e, b * dx + d * dy + f_)
            out += self.contours(cg, sub)
            if not fl & 0x20:
                return out

    def path(self, ch, x0, y0, size, split=False):
        """SVG path data of one character with its origin (baseline, left) at x0, y0 and the em at size px (y down).
        split=True returns one (path data, top y) per contour instead of one string (to colour an accent apart)."""
        k = size / self.upm
        gid = self.cmap.get(ord(ch), 0)
        cs = self.contours(gid, (k, 0, 0, -k, x0, y0))
        d = []
        parts = []
        f = lambda v: ('%.2f' % v).rstrip('0').rstrip('.')
        for c in cs:
            if not c:
                continue
            if split and d:
                parts.append((''.join(d), top)); d = []
            top = min(p[1] for p in c)
            n = len(c)
            # start on an on-curve point (or the midpoint of two off-curve ones)
            st = next((i for i in range(n) if c[i][2]), None)
            if st is None:
                sx, sy = (c[0][0] + c[1][0]) / 2, (c[0][1] + c[1][1]) / 2
                seq = c + [c[0]]; st_pt = (sx, sy)
            else:
                seq = c[st + 1:] + c[:st + 1]; st_pt = c[st][:2]
            d.append('M%s %s' % (f(st_pt[0]), f(st_pt[1])))
            ctrl = None
            for x, y, on in seq:
                if on:
                    if ctrl:
                        d.append('Q%s %s %s %s' % (f(ctrl[0]), f(ctrl[1]), f(x), f(y))); ctrl = None
                    else:
                        d.append('L%s %s' % (f(x), f(y)))
                else:
                    if ctrl:
                        mx, my = (ctrl[0] + x) / 2, (ctrl[1] + y) / 2
                        d.append('Q%s %s %s %s' % (f(ctrl[0]), f(ctrl[1]), f(mx), f(my)))
                    ctrl = (x, y)
            if ctrl:
                d.append('Q%s %s %s %s' % (f(ctrl[0]), f(ctrl[1]), f(st_pt[0]), f(st_pt[1])))
            d.append('Z')
        if split:
            if d:
                parts.append((''.join(d), top))
            return parts, self.advance(gid) * k
        return ''.join(d), self.advance(gid) * k
