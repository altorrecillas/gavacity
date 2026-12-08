// Free-fly camera for map inspection (WASD + mouse drag/pointer lock, Shift = fast, Q/E = down/up, wheel = speed;
// touch screens: debug/touchpad.js).
// G toggles walk mode: at eye height (see EYE), level moves at walking pace (Shift = run).
// With a ground function it never goes below a person's eye height (see EYE).
import * as THREE from 'three';

// The camera is never lower than a person's eyes: EYE m over the sidewalk, which streets.worker.js raises
// SIDEWALK_H over the terrain the roads lie on (so 1.84 m over the asphalt). Flying stops there too; walking
// keeps exactly that height. ?eye= (main.js) sets EYE.
const EYE = 1.70, SIDEWALK_H = 0.14;

export class FlyCam {
  constructor(camera, dom, ground = null) {
    this.camera = camera; this.dom = dom; this.ground = ground;
    this.yaw = 0; this.pitch = -0.3; this.keys = new Set(); this.speed = 40;
    this.walk = false; this.walkSpeed = 1.6; this.setEye(EYE);
    addEventListener('keydown', e => {
      this.keys.add(e.code);
      if (e.code === 'KeyG' && !e.repeat) this.walk = !this.walk;
    });
    addEventListener('keyup', e => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());     // no key stuck down after alt-tab
    this.axis = { x: 0, y: 0, z: 0 }; this.run = false; this.touched = false;   // analog input + run toggle (debug/touchpad.js)
    dom.addEventListener('pointerdown', e => { this.touched = e.pointerType !== 'mouse'; });   // no pointer lock from a finger tap
    dom.addEventListener('click', () => { if (!this.touched) dom.requestPointerLock?.()?.catch?.(() => {}); });
    addEventListener('mousemove', e => {
      if (document.pointerLockElement !== dom) return;
      this.yaw -= e.movementX * 0.0022; this.pitch -= e.movementY * 0.0022;
      this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch));
    });
    addEventListener('wheel', e => { this.speed *= e.deltaY > 0 ? 0.8 : 1.25; this.speed = Math.max(2, Math.min(2000, this.speed)); });
  }
  setEye(m) { this.eye = this.clear = m + SIDEWALK_H; }
  set(x, y, z, yaw, pitch) { this.camera.position.set(x, y, z); this.yaw = yaw; this.pitch = pitch; this.apply(); }
  apply() { this.camera.quaternion.setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ')); }
  update(dt) {
    const k = this.keys, w = this.walk, run = this.run || k.has('ShiftLeft') || k.has('ShiftRight');
    const s = (w ? this.walkSpeed * (run ? 4 : 1) : this.speed * (run ? 5 : 1)) * dt;
    const cp = w ? 1 : Math.cos(this.pitch);
    const f = new THREE.Vector3(-Math.sin(this.yaw) * cp, w ? 0 : Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
    const r = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const p = this.camera.position;
    if (k.has('KeyW')) p.addScaledVector(f, s);
    if (k.has('KeyS')) p.addScaledVector(f, -s);
    if (k.has('KeyD')) p.addScaledVector(r, s);
    if (k.has('KeyA')) p.addScaledVector(r, -s);
    if (!w && k.has('KeyE')) p.y += s;
    if (!w && k.has('KeyQ')) p.y -= s;
    const a = this.axis;
    if (a.y) p.addScaledVector(f, s * a.y);
    if (a.x) p.addScaledVector(r, s * a.x);
    if (!w && a.z) p.y += s * a.z;
    if (this.ground) {
      const g = this.ground(p.x, p.z);
      if (w) p.y = g + this.eye;
      else if (p.y < g + this.clear) p.y = g + this.clear;
    }
    this.apply();
  }
}
