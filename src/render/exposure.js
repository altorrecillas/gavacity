// Camera-like automatic exposure (eye adaptation).
import { gradeInverse } from './grade.js';
//
// Every few frames the displayed image is resolved and shrunk on the GPU (two framebuffer blits) to 32 x 18 pixels
// and read back; the log-average luminance of its lower 60 % (the street, not the sky: a photographer exposes for
// the scene), with the camera curve of grade.js undone first (a camera meters the light, not its JPEG), is driven
// toward a target calibrated on Street View captures of Gavà. The correction is smoothed like eye adaptation, fast
// while the world is still loading.
// The read-back is asynchronous (WebGL2 pixel-pack buffer + fence, collected a frame or two later): a plain
// readPixels makes the CPU wait for the GPU to finish the whole frame, every fourth frame, which on a phone is an
// uneven frame cadence of its own (the CPU / GPU overlap lost on those frames). Same pixels, same metering.
export class AutoExposure {
  constructor(renderer, opts = {}) {
    this.renderer = renderer;
    this.gl = renderer.getContext();
    this.w = 32; this.h = 18;
    // 0.21: with the camera curve (grade.js, which this meter sees through: ungrade below) the median ground / building
    // luminance lands on Street View's (137 vs 137, 261 poses, 2026-12-08); 0.2 left it at 134
    this.target = opts.target ?? 0.21;
    // multiplies the target (added 2026-12-14 for world/weather.js): a night photo is exposed darker than a day one
    // (the street lit by lamps, not as bright as by day), an overcast one a little. 1 = the calibrated day target
    this.targetMul = 1;
    this.every = opts.every ?? 4;
    this.scale = 1.0;                 // multiplies the base exposure of the sky model
    this.min = 0.3; this.max = 3.0;
    // what is metered, as [x0, y0, x1, y1] in fractions of the canvas from its bottom-left corner; null = the lower
    // 60 % (above). A game sets it when something that is not the scene fills that part of the picture: from the
    // driver's seat the lower half is the dashboard, and the street is what shows through the windscreen
    this.window = null;
    this.enabled = opts.enabled ?? true;
    this.frame = 0;
    this.measured = NaN;
    this.px = new Uint8Array(this.w * this.h * 4);
    this.ungrade = gradeInverse();     // after installGrade(): meter the light before the camera curve (grade.js)
    this._small = this._target(this.w, this.h);
    this._full = null; this._fw = 0; this._fh = 0;
    this._pbo = this._pack(); this._sync = null;
    // A lost WebGL context takes these raw framebuffers with it: three.js restores its own objects, not ours. Without
    // this the blits below fail (INVALID_OPERATION) and readPixels silently reads the 32x18 bottom-left corner of the
    // frame instead, so the exposure follows a patch of road. Seen 2026-12-08 in the headless Vulkan harness, where
    // the context is lost and restored once at boot; any browser can lose it (GPU reset, driver update, mobile).
    const cv = renderer.domElement;
    cv.addEventListener('webglcontextlost', () => { this._lost = true; this._sync = null; });
    cv.addEventListener('webglcontextrestored', () => {
      this._lost = false;
      this._small = this._target(this.w, this.h);
      this._full = null; this._fw = 0; this._fh = 0;
      this._pbo = this._pack(); this._sync = null;
    });
  }

  _pack() {
    const gl = this.gl;
    if (typeof gl.fenceSync !== 'function') return null;          // WebGL 1: synchronous read-back
    const b = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, this.px.byteLength, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return b;
  }

  // the read-back asked for a frame or two ago, if the GPU has got there: true when this.px holds it
  _collect() {
    const gl = this.gl, s = this._sync;
    if (!s) return false;
    const st = gl.getSyncParameter(s, gl.SYNC_STATUS);
    if (st !== gl.SIGNALED) { if (gl.isSync(s)) return false; this._sync = null; return false; }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this._pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.px);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteSync(s); this._sync = null;
    return true;
  }

  _target(w, h) {
    const gl = this.gl;
    const fb = gl.createFramebuffer(), rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    return { fb, rb };
  }

  // call right after rendering the frame to the canvas
  update(dt) {
    if (!this.enabled || this._lost) return;
    if (this._collect()) this._meter(dt);
    if (this.frame++ % this.every || this._sync) return;
    const gl = this.gl;
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    if (!this._full || this._fw !== W || this._fh !== H) {
      if (this._full) { gl.deleteFramebuffer(this._full.fb); gl.deleteRenderbuffer(this._full.rb); }
      this._full = this._target(W, H); this._fw = W; this._fh = H;
    }
    // resolve the multisampled canvas at full size, then shrink with linear filtering
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._full.fb);
    gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this._full.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._small.fb);
    const win = this.window;
    if (win) gl.blitFramebuffer(Math.round(W * win[0]), Math.round(H * win[1]), Math.round(W * win[2]), Math.round(H * win[3]), 0, 0, this.w, this.h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    else gl.blitFramebuffer(0, 0, W, Math.round(H * 0.6), 0, 0, this.w, this.h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this._small.fb);
    let now = !this._pbo;
    if (!now) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this._pbo);
      // (re-specified each time: writing again into the copy Chrome keeps of the last read-back makes it drop that
      // copy, with a performance warning on every read)
      gl.bufferData(gl.PIXEL_PACK_BUFFER, this.px.byteLength, gl.STREAM_READ);
      gl.readPixels(0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this._sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (this._sync) gl.flush(); else now = true;
    }
    if (now) gl.readPixels(0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, this.px);
    // leave both bindings at the canvas, as three.js expects after rendering to it (no resetState: it would also
    // forget the reversed depth buffer setup)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    if (now) this._meter(dt);
  }

  _meter(dt) {
    let s = 0;
    const n = this.w * this.h;
    for (let i = 0; i < n; i++) {
      const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
      const Y = 0.2126 * lin(this.px[i * 4]) + 0.7152 * lin(this.px[i * 4 + 1]) + 0.0722 * lin(this.px[i * 4 + 2]);
      s += Math.log(this.ungrade(Y) + 1e-3);
    }
    const m = Math.exp(s / n);
    this.measured = m;
    // the displayed luminance answers the exposure less than linearly (tone curve): partial steps, faster early on
    const k = this.frame < 200 ? 0.8 : Math.min(1, 0.25 * dt * this.every * 10);
    this.scale = Math.min(this.max, Math.max(this.min, this.scale * Math.pow(this.target * this.targetMul / Math.max(m, 1e-3), k)));
  }
}
