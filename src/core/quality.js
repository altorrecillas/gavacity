// Quality tiers. One is picked before the WebGL context exists (MSAA is a context attribute) from what the
// device reports: GPU name, touch / mobile, memory. ?q=low|medium|high|ultra overrides it.
// 'high' is the reference look (what the review harness renders); lower tiers trade shadow resolution,
// ambient occlusion, grass, near-field ortho detail and view distances for memory and GPU time.
// At run time a governor scales the render resolution to hold the frame rate (dynamic resolution).
//
// ds scales every streaming / LOD distance (trees, cars, props, street geometry, balconies).

//
// px is the tier's pixel budget on small screens (see pixelRatioCap below).

export const TIERS = {
  low:    { prCap: 1.0, prMin: 0.5, px: 0.6e6, msaa: false, shadowSize: 1024, shadowRange: 120, ssao: false, grass: false, hi: false, ds: 0.55 },
  medium: { prCap: 1.0, prMin: 0.6, px: 1.3e6, msaa: true,  shadowSize: 2048, shadowRange: 150, ssao: false, grass: true,  hi: true,  ds: 0.75 },
  high:   { prCap: 1.5, prMin: 0.7, px: 2.3e6, msaa: true,  shadowSize: 4096, shadowRange: 180, ssao: true,  grass: true,  hi: true,  ds: 1.0 },
  ultra:  { prCap: 2.0, prMin: 0.8, px: 3.6e6, msaa: true,  shadowSize: 4096, shadowRange: 180, ssao: true,  grass: true,  hi: true,  ds: 1.25 },
};

// Phones and tablets, from the user agent (iPadOS says it is a Mac, but it has touch points). Known as soon as this
// module loads, whatever the tier and whether or not detectTier runs (a game where the player chose the quality by
// hand does not call it): the memory savings (mobileLite) and the 60 fps cap (frameCap.js) hang on it.
export function isMobileDevice() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /android|iphone|ipad|ipod|mobile/i.test(ua) || (navigator.maxTouchPoints > 1 && /macintosh/i.test(ua));
}

// the live settings, read by the world modules when they are built
export const Q = { tier: 'high', gpu: '', mobile: isMobileDevice(), ...TIERS.high };

// Phones and tablets share their memory between the processor and the graphics, and a tab that takes too much is
// closed without warning (iOS reloads it, Android kills it): there the memory savings apply whatever the tier, and on
// 'low' everywhere. ?lite=0 / ?lite=1 forces it (for comparisons).
export function mobileLite() {
  const f = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('lite') : null;
  if (f === '0' || f === '1') return f === '1';
  return Q.mobile || Q.tier === 'low';
}

export function setTier(name) {
  Object.assign(Q, TIERS[name] || TIERS.high, { tier: TIERS[name] ? name : 'high' });
  return Q;
}

// The highest pixel ratio to render at on this screen. prCap was set on monitors, where a CSS pixel is a real
// one: at 1080p 'medium' draws 2 M pixels. A phone reports some 844×390 CSS pixels and a device ratio of 3;
// held at 1.0 it would draw 0.33 M pixels and stretch them ×3: a blurred picture on the sharpest screen there
// is. So where the screen has few CSS pixels the cap rises until the tier's budget (px) is spent, never past
// the device's own ratio: 844×390 ×3 gives 1.35 on 'low' (1140×527), 1.99 on 'medium' and 2.64 on 'high'.
// Monitors keep prCap. The governor below still steps the resolution down when the GPU cannot hold it.
// Call it again when the window is resized or the device is turned.
export function pixelRatioCap(w = innerWidth, h = innerHeight, dpr = devicePixelRatio) {
  return Math.min(dpr || 1, Math.max(Q.prCap, Math.sqrt((Q.px || 0) / Math.max(1, w * h))));
}

function gpuInfo() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0;
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return { name, maxTex };
  } catch (e) { return null; }
}

// Best guess from what the browser exposes. ?q= forces a tier and is remembered on this device (localStorage),
// ?q=auto forgets it. Phones: flagship GPUs (Adreno 730+, Immortalis, Xclipse 9xx) with ≥8 GB get 'high' —
// a OnePlus 12 holds ~48 fps there, limited by the CPU, not the GPU; other recent ones 'medium'. iPhones
// report only "Apple GPU", so they stay 'medium' (a tab gets ~1.5 GB on iOS before it is killed). Some
// browsers (Brave, privacy modes) hide the GPU name: then a 16k max texture size (recent desktop-class GPUs)
// stands in for it.
const STORE = 'gava.quality';
export function detectTier(params) {
  let forced = params && params.get('q');
  try {
    if (forced === 'auto') { localStorage.removeItem(STORE); forced = null; }
    else if (forced && TIERS[forced]) localStorage.setItem(STORE, forced);
    else forced = localStorage.getItem(STORE);
  } catch (e) { /* storage blocked: only the URL counts */ }
  const info = gpuInfo();
  Q.gpu = info ? info.name : '';
  Q.maxTex = info ? info.maxTex : 4096;
  const mobile = isMobileDevice();
  Q.mobile = mobile;                                    // (phones and tablets: memory savings whatever the tier, mobileLite)
  if (forced && TIERS[forced]) { Q.forced = true; return forced; }
  if (!info) return 'low';                             // no WebGL2: the game will not run well, if at all
  const g = info.name.toLowerCase();
  const known = /adreno|mali|immortalis|xclipse|powervr|apple|nvidia|geforce|rtx|gtx|radeon|intel|iris|uhd|arc/.test(g);
  const mem = navigator.deviceMemory || 8;              // Chromium on https only, rounded and capped at 8
  if (/swiftshader|llvmpipe|softpipe|basic render/.test(g)) return 'low';
  if (mobile) {
    if (mem <= 3) return 'low';
    if (/apple/.test(g)) return 'medium';
    if (/adreno[^0-9]*(7[3-9]\d|8\d\d)|immortalis|xclipse 9\d\d/.test(g)) return mem >= 8 ? 'high' : 'medium';
    if (/adreno[^0-9]*(6[4-9]\d|7\d\d)|mali-g(7[1-9]|[89]\d|[1-9]\d\d)|xclipse/.test(g)) return 'medium';
    if (!known) return info.maxTex >= 16384 ? 'medium' : 'low';
    return 'low';
  }
  if (/rtx|radeon rx|radeon pro|gtx 1(0[6-9]|6)|gtx 9[78]|arc a[57]|apple m\d (pro|max|ultra)/.test(g)) return 'high';
  if (/apple m\d|iris xe|arc|radeon(\(tm\))? (graphics|[6-9][0-9]0m)|gtx|geforce mx|quadro/.test(g)) return 'medium';
  if (/intel|uhd|hd graphics|mali|adreno|powervr/.test(g)) return mem >= 8 ? 'medium' : 'low';
  return mem <= 4 ? 'medium' : 'high';
}

// Dynamic resolution: every ~1.5 s the mean frame time is compared with the target and the pixel ratio is
// stepped, and every step is a trial judged by the next windows. Lowering the resolution only helps when the
// GPU is filling pixels: on a phone the frame is often limited by the CPU (JS, draw calls) instead, and then
// fewer pixels just blur the image. So a down-step (×0.85, 28% fewer pixels) that does not cut the frame
// time by ≥7% is undone, and while the frame is known not to depend on the pixel count the resolution is
// raised (×1.15) towards the cap for as long as that costs no frame time. An up-step that costs >6% (and
// drops below ~58 fps) is undone too. Each undone step backs that direction off for 30 s, doubling up to
// 4 min while the answer stays the same, so a settled level is only re-probed now and then. Off with ?pr=.
// Every step re-allocates the canvas and the post-process targets, which on a phone is a hitch of its own: once
// three trials have been judged the governor settles for 20 s, and in that time it only steps down if the frame
// gets 30% slower than when it settled (a heavier scene; not merely "below the target", which a phone that runs at
// 30 fps always is). restart() (a new scene: the game entering a race) lets it move quickly again. relaxed (menus,
// title screens: a steady picture matters more there than a sharp one) never steps up and steps down only below
// ~25 fps, two windows in a row (one with a screen change in it is not a slow device).
// restart() also undoes a trial still being judged: it was measured in the old scene (or behind a loading screen).
// A game made of scenes (races) that remembers its level from one to the next: core/sceneGovernor.js.
export class ResolutionGovernor {
  constructor(renderer, { cap, min, targetFps = 50 }) {
    this.r = renderer; this.cap = cap; this.min = min;
    this.slowMs = 1000 / targetFps; this.fastMs = 1000 / 58;
    this.pr = renderer.getPixelRatio();
    this.acc = 0; this.n = 0; this.good = 0;
    this.trial = null;              // { from, base, down, skip }: a step being judged
    this.noDownUntil = 0; this.noUpUntil = 0; this.downWait = 30000; this.upWait = 30000;
    this.pixelFree = false;         // last trial showed the frame time does not depend on the pixel count
    this.freeMs = 0;                //   ... at this frame time
    this.judged = 0; this.calmUntil = 0; this.settledMs = 0;
    this.relaxed = false; this.slowRun = 0;
  }
  restart() {
    if (this.trial) { const from = Math.min(this.cap, this.trial.from); this.trial = null; if (Math.abs(from - this.pr) > 0.01) this.set(from); }
    this.judged = 0; this.calmUntil = 0; this.settledMs = 0; this.acc = 0; this.n = 0; this.good = 0; this.slowRun = 0;
  }
  set(pr) {
    this.pr = pr;
    this.r.setPixelRatio(pr); this.r.setSize(innerWidth, innerHeight);
  }
  // the window changed size or the device was turned: a new cap (pixelRatioCap()), and back under it if need be
  setCap(cap) {
    this.cap = cap; this.min = Math.min(this.min, cap);
    if (this.trial) this.trial.from = Math.min(cap, this.trial.from);
    if (this.pr > cap + 0.01) { this.trial = null; this.set(cap); }
  }
  update(dtMs, nowMs) {
    if (dtMs > 100) return;                             // tab switch / loading hitch: not a measure of speed
    this.acc += dtMs; this.n++;
    if (this.acc < 1500) return;
    const avg = this.acc / this.n; this.acc = 0; this.n = 0;

    const t = this.trial;
    if (t) {
      if (t.skip-- > 0) return;                         // the window right after a resize carries its hitches
      this.trial = null;
      this.judged++;
      if (t.down) {
        if (avg > t.base * 0.93) {
          this.set(t.from); this.pixelFree = true; this.freeMs = t.base;
          this.noDownUntil = nowMs + this.downWait; this.downWait = Math.min(240000, this.downWait * 2);
        } else { this.pixelFree = false; this.downWait = 30000; }
      } else if (avg > t.base * 1.06 && avg > this.fastMs) {
        this.set(t.from); this.pixelFree = false;
        this.noUpUntil = nowMs + this.upWait; this.upWait = Math.min(240000, this.upWait * 2);
      } else this.upWait = 30000;
      if (this.judged >= 3) { this.calmUntil = nowMs + 20000; this.settledMs = 0; }
      return;
    }

    if (this.pixelFree && avg > this.freeMs * 1.15) {   // the scene got heavier since: the old answer is stale
      this.pixelFree = false; this.noDownUntil = 0; this.downWait = 30000;
    }
    const slowMs = this.relaxed ? Math.max(this.slowMs, 40) : this.slowMs;
    this.slowRun = avg > slowMs ? this.slowRun + 1 : 0;
    if (nowMs < this.calmUntil) {                       // settled: the first window after the last trial is the reference
      if (!this.settledMs) { this.settledMs = avg; return; }
      if (!(avg > Math.max(slowMs, this.settledMs * 1.3) && this.pr > this.min + 0.01 && nowMs > this.noDownUntil)) return;
    }
    if (this.relaxed && this.slowRun < 2) return;
    if (avg > slowMs && this.pr > this.min + 0.01 && nowMs > this.noDownUntil) {
      this.good = 0; this.slowRun = 0;
      this.trial = { from: this.pr, base: avg, down: true, skip: 1 };
      this.set(Math.max(this.min, this.pr * 0.85));
    } else if (!this.relaxed && this.pr < this.cap - 0.01 && nowMs > this.noUpUntil && (avg < this.fastMs || this.pixelFree)) {
      if (++this.good >= 2) {
        this.good = 0;
        this.trial = { from: this.pr, base: avg, down: false, skip: 1 };
        this.set(Math.min(this.cap, this.pr * 1.15));
      }
    } else this.good = 0;
  }
}
