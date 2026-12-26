import { Q, ResolutionGovernor } from './quality.js';

// Dynamic resolution for a game made of scenes (a race each, with a loading screen in front). On a phone every change of
// resolution is a hitch the player sees, and what a few seconds say is not to be trusted: a race starts slow with all the
// cars together, another program takes the GPU for a while, the phone saves battery at 30 fps. So it learns from one
// scene to the next: the level is chosen at restart(), behind the loading screen, from how the whole last scene ran, and
// holds through the scene. A level is a fraction of the cap (each step ×0.85, 28% fewer pixels; none below 0.6 nor `min`).
//
// Between scenes (_decide), one step at a time and each one checked with the next scene:
//   - Slower than 50 fps: a step lower. If that was not ≥7% faster, the pixels were not the reason: back, and left alone.
//   - ~55 fps or more, or the pixels do not matter: a step higher. If it does not hold that, back, and left alone.
//   - Left alone (`up`, for each level apart, and `down`): 10 min the first time, ×6 each time it fails again, up to 7
//     days. What works most of the times slowly wears that off. A level that failed before has to hold ~55 fps to stay.
//   - Slow at a level when a lower one was at ~55 fps the last time (`good`): straight back to it, to see.
//   - On a screen faster than 60 Hz the frame time shows the room there is: straight to the level it proves.
// Within a scene:
//   - The first one ever (nothing kept) looks for its level on the spot, only downwards.
//   - After that only an emergency: past the first 18 s (the intro and the start), 4.5 s in a row under 45 fps and 30%
//     slower than usual: a step lower, judged 3 s later. If it did not help it goes back, and the same stretch is not tried
//     again for as long as `down` says. If the next emergency, a step lower, is as slow as the one before, the first only
//     seemed to help because the stretch ended there: no lower, and the next scene starts back up.
//   - And up, where the frame time proves the room (a PC whose GPU has just been set free).
// Kept in localStorage under `memoria`, for one tier; it follows the cap when that moves a little (the browser's bar).
// relaxed (menus, title screens) behaves as in ResolutionGovernor.
const STEP = 0.85, LOWEST = 0.6;
const START = 12, BLOCK = 12;                           // windows (1.5 s each): not counted at the start; enough to judge a scene
const WAIT = 600000, DAY = 86400000;
const waitOf = (n) => (n > 0 ? Math.min(7 * DAY, WAIT * 6 ** (n - 1)) : 0);
const passed = (x, ms) => { const d = Date.now() - x.t; return d < 0 || d >= ms; };     // (negative: the clock was put back)
const failed = (x, o) => ({ ...o, n: (x ? x.n : 0) + 1, t: Date.now() });
// `up`: the levels known to be too slow, from the lowest up; what is too slow at one level is too slow above it
const tooSlow = (up, o) => { const x = up.find((e) => Math.abs(e.f / o.f - 1) < 0.05); return [...up.filter((e) => e !== x), failed(x, o)].sort((a, b) => a.f - b.f).slice(0, 8); };
const under = (up, f) => up.filter((e) => e.f * 0.95 < f);
const SMOOTH = 1000 / 55;
const num = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;

export class SceneGovernor extends ResolutionGovernor {
  constructor(renderer, { memoria, ...o }) {
    super(renderer, o);
    this.memoria = memoria;
    this.min0 = this.min;           // (setCap)
    this.mem = null;                // { f, ms, from, up, down, run }: see _decide
    this.rest = false;              // relaxed until now
    this._scene(true);
  }
  _scene(search) {
    this.search = search;           // nothing kept yet: this scene looks for its level
    this.w = 0; this.long = 0;      // windows seen in this scene; frames of more than 100 ms in a row
    this.step = null;               // { from, base, skip }: a step down being judged
    this.slow = 0; this.room = 0; this.roomMs = 0; this.fell = false; this.over = false;
    this._tally();
  }
  _tally() { this.sum = 0; this.cnt = 0; }
  get f() { return this.pr / this.cap; }
  get floor() { return Math.min(1, Math.max(LOWEST, this.min / this.cap)); }
  _go(f) {
    const pr = Math.min(this.cap, Math.max(this.min, this.cap * f));
    if (Math.abs(pr - this.pr) > 0.01) this.set(pr);
  }
  restart() {
    if (this.step) this._go(this.step.from);            // (cut short: not judged)
    super.restart(); this.rest = false;
    let m = this._read();
    if (m && m.run) { m = this._decide(m); this._keep(m); }
    this.mem = m;
    this._scene(!m);
    if (m) this._go(m.f);
  }
  setCap(cap) {                                         // (the canvas is being resized anyway: the same level of the new cap)
    const f = this.f;
    this.cap = cap; this.min = Math.min(this.min0, cap); this.trial = null;
    const pr = Math.min(cap, Math.max(this.min, cap * f));
    if (Math.abs(pr - this.pr) > 1e-4) this.set(pr);
  }
  // what the last scene says of the level it ran at. f: the level; ms: its usual frame time; from: { f, ms }, the level
  // before, when f is being tried; up: [{ f, n, t, at }], the levels that were too slow (at: in the middle of a scene);
  // down: { n, t, at }, a step lower did not help (forgotten when one does); good: the level of the last scene that ran at ~55 fps; run: { f, ms, n },
  // the last scene
  _decide(m) {
    const { run, from } = m; m = { ...m, run: null, from: null };
    if (Math.abs(run.f - m.f) > 0.01) return m;
    const ms = run.ms;
    if (from && m.f > from.f) {
      if (ms > Math.max(SMOOTH, from.ms * 1.06)) return { ...m, f: from.f, ms: from.ms, up: tooSlow(m.up, { f: m.f }) };
      if (ms > SMOOTH && ms < from.ms * 1.03 && !m.down) m.down = failed(null, { at: ms });       // (38% more pixels for nothing)
    } else if (from) {
      if (ms > from.ms * 0.93) return { ...m, f: from.f, ms: from.ms, down: failed(m.down, { at: from.ms }) };
      m.up = tooSlow(m.up, { f: from.f }); m.down = null;
    }
    m.ms = ms;
    const again = under(m.up, m.f).length > 0;                        // at a level that has failed before
    if (again && ms <= SMOOTH) m.up = m.up.map((e) => (e.f * 0.95 < m.f ? { ...e, n: e.n - 0.1 } : e)).filter((e) => e.n > 0.05);
    // fewer pixels: known not to help. (Learnt at 30 fps, saving battery, it says nothing of a faster frame at a level that
    // had already been too slow)
    const useless = m.down && !passed(m.down, waitOf(m.down.n)) && !(again && ms > this.slowMs * 1.1 && ms < m.down.at * 0.9);
    const trying = { from: { f: m.f, ms } };
    if (ms <= SMOOTH) m.good = m.f;
    else if (m.good && m.good < m.f * 0.95) return { ...m, ...trying, f: Math.max(this.floor, m.good), good: 0 };       // (one look: is it still?)
    if (ms > (again ? SMOOTH : this.slowMs) && m.f * STEP > this.floor * 0.98 && !useless) {
      // (each time it did not help, a step further: on a screen that only goes from 30 to 60 one may not be enough)
      return { ...m, ...trying, f: Math.max(this.floor, m.f * STEP ** (1 + Math.min(2, Math.floor(m.down ? m.down.n : 0)))) };
    }
    if (m.f > 0.99) return m;
    const room = this._room(ms), proven = room * STEP >= 1, f = Math.min(1, m.f * Math.max(1 / STEP, room));
    if (!under(m.up, f).every((e) => passed(e, proven ? waitOf(e.n - 1) : ms <= SMOOTH || useless ? waitOf(e.n) : Math.max(DAY, waitOf(e.n))))) return m;
    return { ...m, ...trying, f: f > 0.97 ? 1 : f };
  }
  // how much the pixel ratio can grow and still hold ~58 fps with 20% to spare, if every pixel were GPU time
  _room(ms) { return Math.sqrt(0.8 * this.fastMs / ms); }

  update(dtMs, nowMs) {
    if (this.relaxed) { this.rest = true; super.update(dtMs, nowMs); return; }
    if (this.rest) { this.rest = false; super.restart(); }               // (back from the pause: a trial begun there is undone)
    this.long = dtMs > 100 ? this.long + 1 : 0;
    if (this.long && this.long < 5) return;             // tab switch / loading hitch: not a measure of speed (five in a row are)
    this.acc += dtMs; this.n++;
    if (this.acc < 1500) return;
    const avg = this.acc / this.n; this.acc = 0; this.n = 0;
    this.w++;
    if (this.step) this._judge(avg);
    else if (!this.over) this._window(avg);
  }
  _judge(avg) {
    const s = this.step, m = this.mem || { up: [], down: null };
    if (s.skip-- > 0) return;                           // the window right after a resize carries its hitches
    this.step = null; this.slow = 0; this._tally();
    if (avg > s.base * 0.93) {
      this._go(s.from); this.search = false;
      this.mem = { ms: s.base, ...m, f: s.from, run: null, down: failed(m.down, { at: s.base }) };
    } else {
      this.mem = { ms: 0, ...m, f: this.f, run: null, from: null, up: tooSlow(m.up, { f: s.from, at: s.base }) };
      this.fell = true;
    }
    this._keep(this.mem);
  }
  _window(avg) {
    const m = this.mem;
    if (this.search) {
      this.slow = avg > this.slowMs ? this.slow + 1 : 0;
      if (this.slow >= 2 && this._down(avg)) return;
    } else {
      if (this.w > 4 && this._up(avg)) return;
      const tried = m.down && !passed(m.down, waitOf(m.down.n)) ? m.down.at * 1.15 : 0;
      this.slow = this.w > START && avg > Math.max(this.slowMs * 1.1, m.ms * 1.3, tried) ? this.slow + 1 : 0;
      if (this.slow >= 3 && (this._same(avg) || this._down(avg))) return;
    }
    if (this.w <= START) return;
    this.sum += avg; this.cnt++;
    if (this.cnt % BLOCK) return;
    const ms = this.sum / this.cnt;
    this.search = false;
    this.mem = { ms, up: [], down: null, ...m, f: this.f, run: { f: this.f, ms, n: this.cnt } };
    this._keep(this.mem);
  }
  _down(avg) {
    if (this.f * STEP < this.floor * 0.98) return false;
    this.step = { from: this.f, base: avg, skip: 1 };
    this._go(Math.max(this.floor, this.f * STEP));
    return true;
  }
  // as slow as when it stepped down from a higher level: fewer pixels did not help then either (not while trying this level
  // from a lower one that ran better: a screen that only gives 60, 30 or 20 fps shows the same time at two levels)
  _same(avg) {
    const m = this.mem, u = m.up.find((e) => e.f * 0.95 > this.f);
    if (this.fell || !u || !u.at || (m.from && m.from.f < this.f) || Math.abs(avg / u.at - 1) > 0.06) return false;
    this.over = true;
    this.mem = { ...m, f: u.f, run: null, from: null, up: m.up.map((e) => (e === u ? { ...u, n: u.n - 1, at: 0 } : e)).filter((e) => e.n > 0.05), down: failed(m.down, { at: avg }) };
    this._keep(this.mem);
    return true;
  }
  _up(avg) {
    const room = this._room(avg), f = this.f;
    if (f > 0.99 || f * room < Math.min(1, f / STEP)) { this.room = 0; this.roomMs = 0; return false; }
    this.roomMs = Math.max(this.roomMs, avg);
    if (++this.room < 3) return false;
    const to = Math.min(1, f * this._room(this.roomMs));
    if (!under(this.mem.up, to).every((e) => passed(e, waitOf(e.n - 1)))) return false;
    this._go(to); this._tally();
    this.mem = { ...this.mem, f: this.f, run: null, from: null };
    this._keep(this.mem);
    return true;
  }

  _read() {
    if (!this.memoria) return this.mem;
    let m = null;
    try { m = JSON.parse(localStorage.getItem(this.memoria) || 'null'); } catch (_) { /* blocked */ }
    if (!m && this.mem) m = { ...this.mem, pr: this.mem.f * this.cap, cap: this.cap };
    if (!m || !num(m.pr, 0.01, 99) || !num(m.cap, 0.01, 99) || (m.q && m.q !== Q.tier)) return null;      // (no q: kept before 2026-12-26)
    if (Math.abs(this.cap / m.cap - 1) > 0.2) return null;                                       // another screen or window
    const level = (x) => x && num(x.f, 0.05, 1) && num(x.ms, 1, 1000), fail = (x) => x && num(x.n, 0, 99) && num(x.t, 0, 1e15);
    return {
      f: Math.min(1, Math.max(this.min / this.cap, m.pr / m.cap)), ms: num(m.ms, 0, 1000) ? m.ms : 0,
      from: level(m.from) ? m.from : null, run: level(m.run) && num(m.run.n, BLOCK, 1e9) ? m.run : null,
      up: Array.isArray(m.up) ? m.up.filter((x) => fail(x) && num(x.f, 0.05, 1)).slice(0, 8) : [], down: fail(m.down) && num(m.down.at, 1, 1000) ? m.down : null, good: num(m.good, 0.05, 1) ? m.good : 0,
    };
  }
  _keep(m) {
    if (!this.memoria) return;
    const r = (x) => (typeof x === 'number' && x < 1e9 ? +x.toFixed(3) : x);
    const o = (x) => (Array.isArray(x) ? x.map(o) : x ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, r(v)])) : undefined);
    try {
      localStorage.setItem(this.memoria, JSON.stringify({ pr: r(m.f * this.cap), cap: r(this.cap), q: Q.tier, ms: r(m.ms), from: o(m.from), up: o(m.up), down: o(m.down), good: r(m.good) || undefined, run: o(m.run) }));
    } catch (_) {                                       // full or blocked: it lasts as long as the page (_read)
      try { localStorage.removeItem(this.memoria); } catch (_) { /* blocked */ }
    }
  }
}
