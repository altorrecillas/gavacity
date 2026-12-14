// Free-fly camera for map inspection (WASD + mouse drag/pointer lock, Shift = fast, Q/E = down/up, wheel = speed;
// touch screens: debug/touchpad.js).
// G toggles walk mode: at eye height (see EYE), level moves at walking pace (Shift = run).
// With a ground function it never goes below a person's eye height (see EYE).
// With the statics of world/collision.js it does not go through what is solid: walking, it stops at facades, walls,
// fences, trees, lamp posts, parked cars and street furniture and slides along them (it steps over what is lower
// than a knee); flying, it also lands on roofs instead of sinking into buildings. `collide = false` (?col=0)
// turns that off; a camera that starts inside a building is let out.
import * as THREE from 'three';

// The camera is never lower than a person's eyes: EYE m over the sidewalk, which streets.worker.js raises
// SIDEWALK_H over the terrain the roads lie on (so 1.84 m over the asphalt). Flying stops there too; walking
// keeps exactly that height. ?eye= (main.js) sets EYE.
const EYE = 1.70, SIDEWALK_H = 0.14;
// collision sizes: a walker's radius and the height it steps over; the flying camera's radius (the near plane, 0.25 m,
// must not reach into a wall at the corners of the view)
const WALK_R = 0.35, STEP_H = 0.45, FLY_R = 0.45;

export class FlyCam {
  constructor(camera, dom, ground = null, statics = null) {
    this.camera = camera; this.dom = dom; this.ground = ground;
    this.statics = statics; this.collide = true; this.hit = false;      // hit: something stopped the last move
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
    const px = p.x, py = p.y, pz = p.z;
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
    const st = this.collide ? this.statics : null;
    this.hit = false;
    if (st && (p.x !== px || p.y !== py || p.z !== pz)) {
      if (w) {
        // a person: 35 cm around, from the knee to over the head; inside a building (a camera dropped there) walks out
        const feet = this.ground ? this.ground(px, pz) : py - this.eye;
        if (!(st.roofAt(px, pz, feet + 1) > feet + 1)) this.hit = st.move(px, pz, p, WALK_R, feet + STEP_H, feet + this.eye + 0.15);
      } else if (!(st.roofAt(px, pz, py) > py)) {
        this.hit = st.move(px, pz, p, FLY_R, Math.min(py, p.y) - FLY_R, Math.max(py, p.y) + FLY_R);
        // coming down over a building: it stops on the roof
        const roof = st.roofAt(p.x, p.z, py);
        if (roof > -Infinity && py >= roof + FLY_R - 1e-3 && p.y < roof + FLY_R) { p.y = roof + FLY_R; this.hit = true; }
      }
    }
    if (this.ground) {
      const g = this.ground(p.x, p.z);
      if (w) p.y = g + this.eye;
      else if (p.y < g + this.clear) p.y = g + this.clear;
    }
    this.apply();
  }
}
