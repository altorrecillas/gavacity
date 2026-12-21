// Frame cap: at most 60 frames a second on phones and tablets (a computer draws as fast as its screen asks).
// Phones with 90, 120, 144 Hz screens call requestAnimationFrame that often, and drawing every call heats them and
// drains the battery for a smoothness hardly seen in a city this heavy. So some calls are skipped:
// the time since the previous call goes into a budget, and a frame is drawn once a frame's worth has gathered (less a
// little slack, for timestamps that jitter); what is left over carries to the next one. A 60 Hz screen never skips a
// call, 120 Hz draws every second one, 90 Hz two of every three and 144 Hz alternates two and three apart: 60 a
// second in all of them. The carry is capped at half a frame, so after a hitch it does not catch up with a burst.
// ?fps=N sets the cap on any device (?fps=30 for a cool phone, ?fps=60 on a computer), ?fps=0 lifts it (the
// measuring tools that run unthrottled).
// (src/ui/loadingGL.js carries its own copy of the same few lines: it runs as a plain script, in a worker.)
import { isMobileDevice } from './quality.js';

export const MOBILE_FPS = 60;

export function maxFps() {
  const p = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('fps') : null;
  if (p === null || p === '') return isMobileDevice() ? MOBILE_FPS : 0;
  const n = Number(p);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// A gate for one requestAnimationFrame loop: call it with the callback's timestamp (ms) first thing, and draw only
// when it says true. Each loop needs its own gate.
export function frameCap(fps = maxFps()) {
  if (!(fps > 0)) return () => true;
  const step = 1000 / fps, slack = Math.min(3, step * 0.2);
  let last = -1, budget = 0;
  return (now) => {
    const d = now - last;
    if (last < 0 || d < 0 || d > 1000) { last = now; budget = 0; return true; }   // first call, clock jump, back from a hidden tab
    last = now; budget += d;
    if (budget < step - slack) return false;
    budget = Math.min(budget - step, step * 0.5);
    return true;
  };
}
