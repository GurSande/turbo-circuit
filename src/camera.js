// Third-person follow camera with several views, zoom, speed FOV and impact shake.
import * as THREE from 'three';
import { angleDiff, clamp } from './physics.js';

export const CAMERA_MODES = [
  { name: 'Chase', dist: 6.6, height: 2.3, look: 3.5, lookH: 1.15, fov: 62, lag: 5.5 },
  { name: 'Far Chase', dist: 10.5, height: 3.6, look: 4.5, lookH: 1.0, fov: 58, lag: 4.5 },
  { name: 'Hood', hood: true, fov: 72 },
  { name: 'Top Down', top: true, fov: 50 },
];

export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.mode = 0;
    this.zoom = 1;
    this.yaw = 0;
    this.height = 2;
    this.shake = 0;
    this.orbit = 0;
    this.ready = false;
    this.aspect = camera.aspect;
    this._look = new THREE.Vector3();
    this._fov = camera.fov;
  }

  get modeName() { return CAMERA_MODES[this.mode].name; }

  cycle() {
    this.mode = (this.mode + 1) % CAMERA_MODES.length;
    this.ready = false;
    return this.modeName;
  }

  setMode(i) { this.mode = ((i % CAMERA_MODES.length) + CAMERA_MODES.length) % CAMERA_MODES.length; this.ready = false; }

  adjustZoom(d) { this.zoom = clamp(this.zoom + d, 0.65, 1.8); }

  addShake(a) { if (this.shakeEnabled === false) return; this.shake = Math.max(this.shake, Math.min(1, a)); }

  snap() { this.ready = false; }

  setAspect(aspect) { this.aspect = aspect; }

  /** Keeps horizontal FOV sensible on portrait screens. */
  _fovFor(base) {
    const hBase = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(base) / 2) * 1.6);
    const v = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(hBase / 2) / this.aspect));
    return clamp(Math.max(base, v), base, 100);
  }

  _applyFov(fov) {
    if (Math.abs(fov - this._fov) > 0.02) {
      this._fov = fov;
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  _shakeOffset(dt) {
    this.shake *= Math.exp(-5 * dt);
    if (this.shake < 0.01) return 0;
    return this.shake;
  }

  update(dt, phys, view = 'race', opts = {}) {
    const cam = this.camera;
    const x = phys.x, z = phys.z;
    const speed = Math.hypot(phys.vx, phys.vz);
    const s = this._shakeOffset(dt);
    const jx = s ? (Math.random() - 0.5) * s * 0.35 : 0;
    const jy = s ? (Math.random() - 0.5) * s * 0.25 : 0;

    if (view === 'orbit' || view === 'finish') {
      this.orbit += dt * (view === 'orbit' ? 0.14 : 0.25);
      const r = view === 'orbit' ? (this.aspect < 0.9 ? 10.5 : 8.2) : 11;
      const t = this.orbit;
      cam.position.set(x + Math.sin(t) * r, view === 'orbit' ? 2.1 : 3.6, z + Math.cos(t) * r);
      // menu framing: car to the right of the menu on wide screens, above the buttons on tall ones
      this._shift = (this._shift ?? 0) + ((opts.shift || 0) - (this._shift ?? 0)) * (1 - Math.exp(-4 * dt));
      const side = this.aspect > 1.1 ? 2.6 * this._shift : 0;
      const drop = this.aspect <= 1.1 ? 2.6 * this._shift : 0;
      this._look.set(x - Math.cos(t) * side, 0.7 - drop, z + Math.sin(t) * side);
      cam.lookAt(this._look);
      this._applyFov(this._fovFor(50));
      this.ready = false;
      return;
    }

    const m = CAMERA_MODES[this.mode];
    const h = phys.heading;

    if (m.hood) {
      const fx = Math.sin(h), fz = Math.cos(h);
      cam.position.set(x + fx * 0.35 + jx, 1.22 + jy, z + fz * 0.35);
      this._look.set(x + fx * 25, 0.9, z + fz * 25);
      cam.lookAt(this._look);
      this._applyFov(this._fovFor(m.fov + clamp(speed / 58, 0, 1) * 8));
      this.yaw = h;
      this.ready = true;
      return;
    }

    // desired yaw: car heading, nudged toward the velocity direction while sliding
    let desired = h;
    if (phys.forwardSpeed > 5) {
      const vh = Math.atan2(phys.vx, phys.vz);
      desired = h + angleDiff(vh, h) * 0.4;
    }
    if (!this.ready) {
      this.yaw = desired;
      this.height = m.top ? 40 : m.height;
      this.ready = true;
    }
    this.yaw += angleDiff(desired, this.yaw) * (1 - Math.exp(-(m.lag || 6) * dt));

    const dx = Math.sin(this.yaw), dz = Math.cos(this.yaw);
    if (m.top) {
      const hgt = 38 * this.zoom;
      this.height += (hgt - this.height) * (1 - Math.exp(-4 * dt));
      cam.position.set(x - dx * 12 * this.zoom + jx, this.height, z - dz * 12 * this.zoom);
      cam.lookAt(x + dx * 4, 0, z + dz * 4);
      this._applyFov(this._fovFor(m.fov));
      return;
    }

    const dist = m.dist * this.zoom * (1 + clamp(speed / 58, 0, 1) * 0.08);
    const hgt = m.height * Math.pow(this.zoom, 0.8);
    this.height += (hgt - this.height) * (1 - Math.exp(-6 * dt));
    cam.position.set(x - dx * dist + jx, this.height + jy, z - dz * dist);
    this._look.set(x + dx * m.look, m.lookH, z + dz * m.look);
    cam.lookAt(this._look);
    this._applyFov(this._fovFor(m.fov + clamp(speed / 58, 0, 1) * 11 + (phys.boostVis || 0) * 7));
  }
}
