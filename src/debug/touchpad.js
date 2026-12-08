// Touch controls for the free-fly camera, so the map can be tried on a phone or tablet.
// Left part of the screen: a virtual stick appears where the finger lands (forward/back, strafe).
// Elsewhere: drag to look. Buttons: up/down (flight), run (×5 in flight, ×4 walking), walk/fly (= G).
// Nothing is shown until the first touch, so a desktop (or a touch laptop used with the mouse) is unchanged.

const R = 60;                    // stick radius, CSS px: full speed at this displacement
const LOOK = 0.0045;             // rad per CSS px of drag

const CSS = `
#touch { position: fixed; inset: 0; z-index: 20; pointer-events: none; display: none; -webkit-user-select: none; user-select: none; }
#touch.on { display: block; }
#touch .ring, #touch .knob { position: absolute; border-radius: 50%; transform: translate(-50%, -50%); display: none; }
#touch .ring { width: ${2 * R}px; height: ${2 * R}px; border: 2px solid rgba(255,255,255,.35); background: rgba(0,0,0,.12); }
#touch .knob { width: 46px; height: 46px; background: rgba(255,255,255,.45); }
#touch .btns { position: absolute; right: max(12px, env(safe-area-inset-right)); bottom: max(64px, env(safe-area-inset-bottom)); display: grid; grid-template-columns: 56px 56px; gap: 10px; }
#touch button { pointer-events: auto; width: 56px; height: 56px; border-radius: 14px; border: 1px solid rgba(255,255,255,.35); background: rgba(10,14,20,.45);
  color: #fff; font: 600 15px system-ui, sans-serif; touch-action: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
#touch button.act { background: rgba(255,182,39,.55); }
`;

export class TouchPad {
  constructor(fly, dom) {
    this.fly = fly; this.dom = dom;
    this.stick = null; this.look = new Map();      // pointerId → {x, y, ...}
    fly.axis = { x: 0, y: 0, z: 0 };
    dom.style.touchAction = 'none';

    const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
    const ui = this.ui = document.createElement('div'); ui.id = 'touch';
    ui.innerHTML = `<div class="ring"></div><div class="knob"></div><div class="btns">
      <button data-k="up">▲</button><button data-k="run">×5</button>
      <button data-k="down">▼</button><button data-k="walk">Andar</button></div>`;
    document.body.appendChild(ui);
    this.ring = ui.querySelector('.ring'); this.knob = ui.querySelector('.knob');

    for (const b of ui.querySelectorAll('button')) {
      const k = b.dataset.k;
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        if (k === 'up' || k === 'down') { fly.axis.z = k === 'up' ? 1 : -1; b.classList.add('act'); try { b.setPointerCapture(e.pointerId); } catch (_) { } }
        else if (k === 'run') { fly.run = !fly.run; b.classList.toggle('act', fly.run); }
        else if (k === 'walk') { fly.walk = !fly.walk; this.syncWalk(); }
      });
      const release = () => { if (k === 'up' || k === 'down') { fly.axis.z = 0; b.classList.remove('act'); } };
      b.addEventListener('pointerup', release); b.addEventListener('pointercancel', release);
      b.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    this.walkBtn = ui.querySelector('[data-k=walk]');
    this.vBtns = [...ui.querySelectorAll('[data-k=up],[data-k=down]')];

    dom.addEventListener('pointerdown', (e) => this.down(e));
    dom.addEventListener('pointermove', (e) => this.move(e));
    dom.addEventListener('pointerup', (e) => this.up(e));
    dom.addEventListener('pointercancel', (e) => this.up(e));
    addEventListener('keydown', (e) => { if (e.code === 'KeyG') setTimeout(() => this.syncWalk()); });
  }

  syncWalk() {
    this.walkBtn.textContent = this.fly.walk ? 'Volar' : 'Andar';
    this.walkBtn.classList.toggle('act', this.fly.walk);
    for (const b of this.vBtns) b.style.visibility = this.fly.walk ? 'hidden' : '';
  }

  down(e) {
    if (e.pointerType !== 'touch') return;
    e.preventDefault();
    if (!this.ui.classList.contains('on')) { this.ui.classList.add('on'); this.syncWalk(); }
    try { this.dom.setPointerCapture(e.pointerId); } catch (_) { }   // keeps receiving moves if the finger leaves the canvas
    if (!this.stick && e.clientX < innerWidth * 0.45) {
      this.stick = { id: e.pointerId, x: e.clientX, y: e.clientY };
      for (const el of [this.ring, this.knob]) { el.style.display = 'block'; el.style.left = e.clientX + 'px'; el.style.top = e.clientY + 'px'; }
    } else {
      this.look.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
  }

  move(e) {
    if (e.pointerType !== 'touch') return;
    const s = this.stick, f = this.fly;
    if (s && s.id === e.pointerId) {
      let dx = e.clientX - s.x, dy = e.clientY - s.y;
      const d = Math.hypot(dx, dy);
      if (d > R) { dx *= R / d; dy *= R / d; }
      this.knob.style.left = s.x + dx + 'px'; this.knob.style.top = s.y + dy + 'px';
      // small dead zone, then a squared response: fine control near the centre, full speed at the rim
      const shape = (v) => { const a = Math.max(0, Math.abs(v) / R - 0.12) / 0.88; return Math.sign(v) * a * a; };
      f.axis.x = shape(dx); f.axis.y = shape(-dy);
      return;
    }
    const l = this.look.get(e.pointerId);
    if (!l) return;
    f.yaw -= (e.clientX - l.x) * LOOK; f.pitch -= (e.clientY - l.y) * LOOK;
    f.pitch = Math.max(-1.55, Math.min(1.55, f.pitch));
    l.x = e.clientX; l.y = e.clientY;
  }

  up(e) {
    if (this.stick && this.stick.id === e.pointerId) {
      this.stick = null; this.fly.axis.x = this.fly.axis.y = 0;
      this.ring.style.display = this.knob.style.display = 'none';
    }
    this.look.delete(e.pointerId);
  }
}
