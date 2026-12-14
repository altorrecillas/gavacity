// Bridge decks.
//
// The terrain is bare earth: where a road crosses on a bridge, the survey shows what is underneath, so the road
// climbs its embankment, falls into a pit as deep as the bridge is high and climbs out on the other side
// (Avinguda del Mar over the C-31 is a 6.5 m hole, 55 m long). findDecks() looks along every road flagged as a
// bridge for such a gap between its two abutments and returns the deck that spans it: a straight ramp from one
// abutment to the other, as wide as the road.
//
//   const decks = new Decks(findDecks(vpack, (x, z) => terrain.heightAt(x, z)));
//   (each deck carries the class of its road in `cls`: a driving game keeps the ones with cls <= 9, not the footbridges)
//   decks.heightAt(x, z)         top of the deck over (x, z), or -Infinity where there is none (every deck)
//   decks.solidAt(x, z)          the same, only for the decks marked as driven on
//   decks.along(line, stride)    marks as solid the decks a path runs ALONG (not the ones it passes under);
//                                `line` is a flat array with x, z first in every `stride` numbers
//   decks.rails()                the parapets of the solid decks as collision segments [x0, z0, x1, z1, yBase, height]
//
// A deck is one level and the ground below is another, and a height query has no way to say which one it means.
// So a deck only counts as ground when somebody says so (along / setSolid): a racing game marks the bridges its
// track uses; the viaduct that crosses over the track stays overhead. bridgeMeshes.js draws them all.

const REACH = 12;        // m looked beyond each end of the flagged piece for the abutment (the top of the embankment)
const INSIDE = 6;        // m looked inside the piece from each end (the flag often starts a little late)
const STEP = 2;          // m between terrain samples
const MIN_DROP = 1.2;    // m the ground must fall below the deck line to call it a gap
const MIN_SPAN = 6;      // m
const MIN_RATIO = 0.02;   // gap depth / span: a long path flagged as bridge over rolling ground is not one (3 m in 570 m)
const SIDE = 2.5;        // m of deck beyond half the road width (sidewalks, unreliable widths)
const JOIN = 1.5;        // m: bridge pieces whose ends are closer than this are one bridge
const EMBED = 4;         // m the deck runs on into each embankment (the ground there is as high or higher: it wins)
const CELL = 64;

export function findDecks(vectorPack, heightAt) {
  const decks = [];
  if (!vectorPack || !vectorPack.arrays || !vectorPack.arrays.roads) return decks;
  const VP = vectorPack.arrays.pts, R = vectorPack.arrays.roads, nR = R.length / 10;
  // ---- bridge pieces (flag 2, or drawn on an upper layer; never tunnels)
  const pieces = [];
  for (let r = 0; r < nR; r++) {
    const n = R[r * 10 + 1], fl = R[r * 10 + 6];
    if (n < 2 || (fl & 4) || !((fl & 2) || R[r * 10 + 8] > 0)) continue;
    const s = R[r * 10], pts = [];
    for (let k = 0; k < n; k++) pts.push([VP[(s + k) * 2], VP[(s + k) * 2 + 1]]);
    pieces.push({ pts, w: Math.max(2.5, R[r * 10 + 3] / 100), cls: R[r * 10 + 2], used: false });
  }
  // ---- chained end to end: a bridge drawn in several pieces is one deck
  const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < JOIN;
  for (const first of pieces) {
    if (first.used) continue;
    first.used = true;
    const pts = first.pts.slice(); let w = first.w;
    for (let grown = true; grown;) {
      grown = false;
      for (const o of pieces) {
        if (o.used || o.cls !== first.cls) continue;
        const a = o.pts[0], b = o.pts[o.pts.length - 1], head = pts[0], tail = pts[pts.length - 1];
        if (near(tail, a)) pts.push(...o.pts.slice(1));
        else if (near(tail, b)) pts.push(...o.pts.slice(0, -1).reverse());
        else if (near(head, b)) pts.unshift(...o.pts.slice(0, -1));
        else if (near(head, a)) pts.unshift(...o.pts.slice(1).reverse());
        else continue;
        o.used = true; grown = true; w = Math.max(w, o.w);
      }
    }
    const d = deckOf(pts, w, first.cls, heightAt);
    if (d) decks.push(d);
  }
  return decks;
}

// the deck of one bridge line, or null when the ground under it has no gap
function deckOf(line, w, cls, heightAt) {
  // the line, stretched REACH metres past both ends
  const n = line.length, pts = [];
  const dir = (a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
  const d0 = dir(line[1], line[0]), d1 = dir(line[n - 2], line[n - 1]);
  pts.push([line[0][0] + d0[0] * REACH, line[0][1] + d0[1] * REACH], ...line, [line[n - 1][0] + d1[0] * REACH, line[n - 1][1] + d1[1] * REACH]);
  const acc = [0];
  for (let k = 1; k < pts.length; k++) acc.push(acc[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  const total = acc[acc.length - 1], len = total - 2 * REACH;
  if (len < 2) return null;
  const at = (s) => {
    let k = 1; while (k < pts.length - 1 && acc[k] < s) k++;
    const t = (s - acc[k - 1]) / ((acc[k] - acc[k - 1]) || 1);
    return [pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * t, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * t];
  };
  const S = [], H = [];
  for (let s = 0; s <= total + 1e-6; s += STEP) { const p = at(Math.min(s, total)); S.push(Math.min(s, total)); H.push(heightAt(p[0], p[1])); }
  // abutments: the highest ground around each end of the piece (the nearest to the span when it is level)
  let ia = -1, ib = -1;
  for (let i = 0; i < S.length; i++) {
    if (S[i] <= REACH + INSIDE && S[i] <= total / 2 && (ia < 0 || H[i] >= H[ia])) ia = i;
    if (S[i] >= total - REACH - INSIDE && S[i] >= total / 2 && (ib < 0 || H[i] > H[ib])) ib = i;
  }
  if (ia < 0 || ib < 0 || S[ib] - S[ia] < MIN_SPAN) return null;
  const sa = S[ia], sb = S[ib], ha = H[ia], hb = H[ib];
  let drop = 0;
  for (let i = ia + 1; i < ib; i++) drop = Math.max(drop, ha + (hb - ha) * (S[i] - sa) / (sb - sa) - H[i]);
  if (drop < MIN_DROP || drop < MIN_RATIO * (sb - sa)) return null;
  // the deck line: from one abutment to the other
  const out = [at(sa)];
  for (let k = 1; k < pts.length - 1; k++) if (acc[k] > sa + 0.05 && acc[k] < sb - 0.05) out.push(pts[k]);
  out.push(at(sb));
  const arc = [0];
  for (let k = 1; k < out.length; k++) arc.push(arc[k - 1] + Math.hypot(out[k][0] - out[k - 1][0], out[k][1] - out[k - 1][1]));
  return { pts: out, arc, length: arc[arc.length - 1], ha, hb, half: w / 2 + SIDE, w, cls, drop, solid: false };
}

export const DECK_EMBED = EMBED;

export class Decks {
  constructor(list = []) {
    this.list = list;
    this.grid = new Map();
    this.anySolid = false;
    list.forEach((d, i) => {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const p of d.pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
      d.box = [x0 - d.half - EMBED, z0 - d.half - EMBED, x1 + d.half + EMBED, z1 + d.half + EMBED];
      for (let i0 = Math.floor(d.box[0] / CELL); i0 <= Math.floor(d.box[2] / CELL); i0++) for (let j = Math.floor(d.box[1] / CELL); j <= Math.floor(d.box[3] / CELL); j++) {
        const key = i0 * 65536 + j; let l = this.grid.get(key); if (!l) this.grid.set(key, l = []); l.push(i);
      }
    });
  }

  // where (x, z) falls on deck d: arc length along it and signed distance to its axis, or null outside
  _on(d, x, z) {
    const b = d.box;
    if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) return null;
    let best = null, bd = Infinity;
    for (let k = 0; k < d.pts.length - 1; k++) {
      const a = d.pts[k], c = d.pts[k + 1], dx = c[0] - a[0], dz = c[1] - a[1], l2 = dx * dx + dz * dz || 1e-9;
      const t = ((x - a[0]) * dx + (z - a[1]) * dz) / l2, e = EMBED / Math.sqrt(l2);
      if (t < (k === 0 ? -e : -1e-6) || t > (k === d.pts.length - 2 ? 1 + e : 1 + 1e-6)) continue;   // past the abutments (and a little into them)
      const side = ((x - a[0]) * dz - (z - a[1]) * dx) / Math.sqrt(l2);
      if (Math.abs(side) < bd) { bd = Math.abs(side); best = { s: d.arc[k] + t * Math.sqrt(l2), side }; }
    }
    return best && bd <= d.half ? best : null;
  }

  _top(x, z, solidOnly) {
    if (solidOnly && !this.anySolid) return -Infinity;
    const l = this.grid.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL));
    if (!l) return -Infinity;
    let h = -Infinity;
    for (const i of l) {
      const d = this.list[i];
      if (solidOnly && !d.solid) continue;
      const o = this._on(d, x, z);
      if (o) h = Math.max(h, d.ha + (d.hb - d.ha) * o.s / d.length);
    }
    return h;
  }
  heightAt(x, z) { return this._top(x, z, false); }
  solidAt(x, z) { return this._top(x, z, true); }

  setSolid(fn) { this.anySolid = false; for (const d of this.list) { d.solid = !!fn(d); this.anySolid ||= d.solid; } return this; }

  // decks a path runs along: some point of the path is on the deck and heads the way the deck does
  along(line, stride = 2, { keep = false } = {}) {
    const n = Math.floor(line.length / stride), hit = new Set();
    for (let i = 0; i < n; i++) {
      const x = line[i * stride], z = line[i * stride + 1];
      const l = this.grid.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL));
      if (!l) continue;
      const j = i < n - 1 ? i + 1 : i - 1; if (j < 0) continue;
      let tx = line[j * stride] - x, tz = line[j * stride + 1] - z; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      for (const k of l) {
        if (hit.has(k)) continue;
        const d = this.list[k], o = this._on(d, x, z);
        if (!o) continue;
        let q = 1; while (q < d.pts.length - 1 && d.arc[q] < o.s) q++;
        const dx = d.pts[q][0] - d.pts[q - 1][0], dz = d.pts[q][1] - d.pts[q - 1][1], dl = Math.hypot(dx, dz) || 1;
        if (Math.abs(tx * dx + tz * dz) / dl > 0.7) hit.add(k);
      }
    }
    this.list.forEach((d, k) => { d.solid = hit.has(k) || (keep && d.solid); });
    this.anySolid = this.list.some((d) => d.solid);
    return hit.size;
  }

  // parapets of the solid decks: [x0, z0, x1, z1, yBase, height] per segment, both edges
  rails(height = 1.0) {
    const out = [];
    for (const d of this.list) {
      if (!d.solid) continue;
      for (const sgn of [-1, 1]) for (let k = 0; k < d.pts.length - 1; k++) {
        const a = d.pts[k], c = d.pts[k + 1], dx = c[0] - a[0], dz = c[1] - a[1], l = Math.hypot(dx, dz) || 1;
        const ox = dz / l * d.half * sgn, oz = -dx / l * d.half * sgn;
        const ya = d.ha + (d.hb - d.ha) * d.arc[k] / d.length, yc = d.ha + (d.hb - d.ha) * d.arc[k + 1] / d.length;
        out.push([a[0] + ox, a[1] + oz, c[0] + ox, c[1] + oz, Math.min(ya, yc), height + Math.abs(yc - ya)]);
      }
    }
    return out;
  }
}
