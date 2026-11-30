// Visual effects: skid marks (instanced ring buffer) and two GPU particle systems
// (normal-blended smoke/dust/exhaust, additive sparks/embers/flashes) - one draw call each.
// Effects are driven per car from simple state (speed, slip, drift, boost, impact...), so remote
// cars get the same effects from snapshot data the server already sends: no extra network traffic.
import * as THREE from 'three';
import * as TX from './textures.js';

/** Per-quality budgets: particle pool sizes and an emission multiplier. */
export const FX_QUALITY = {
  low: { smoke: 110, glow: 70, skid: 400, rate: 0.35, exhaust: false },
  medium: { smoke: 220, glow: 140, skid: 700, rate: 0.7, exhaust: true },
  high: { smoke: 380, glow: 240, skid: 1000, rate: 1, exhaust: true },
};

export class SkidMarks {
  constructor(scene, max = 900) {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x0d0d0f, transparent: true, opacity: 0.5, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
    this.max = max;
    this.next = 0;
    this.last = new Map();
    this.dummy = new THREE.Object3D();
  }

  /** key identifies one wheel of one car (e.g. "me:0"). */
  add(key, p, active) {
    if (!active) { this.last.delete(key); return; }
    const l = this.last.get(key);
    if (!l) { this.last.set(key, { x: p.x, z: p.z }); return; }
    const dx = p.x - l.x, dz = p.z - l.z, d = Math.hypot(dx, dz);
    if (d < 0.7) return;
    if (d > 6) { l.x = p.x; l.z = p.z; return; }
    const o = this.dummy;
    o.position.set((p.x + l.x) / 2, 0.055, (p.z + l.z) / 2);
    o.rotation.set(0, Math.atan2(dx, dz), 0);
    o.scale.set(0.26, 1, d + 0.06);
    o.updateMatrix();
    this.mesh.setMatrixAt(this.next, o.matrix);
    this.next = (this.next + 1) % this.max;
    this.mesh.count = Math.min(this.mesh.count + 1, this.max);
    this.mesh.instanceMatrix.needsUpdate = true;
    l.x = p.x; l.z = p.z;
  }

  clear() { this.mesh.count = 0; this.next = 0; this.last.clear(); }
}

const VERT = /* glsl */ `
  attribute float aAlpha;
  attribute float aSize;
  attribute vec3 aColor;
  uniform float uScale;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vAlpha = aAlpha;
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = min(512.0, aSize * uScale / max(0.1, -mv.z));
    gl_Position = projectionMatrix * mv;
  }
`;
const FRAG = /* glsl */ `
  uniform sampler2D uMap;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec4 t = texture2D(uMap, gl_PointCoord);
    float a = t.a * vAlpha;
    if (a < 0.008) discard;
    gl_FragColor = vec4(vColor * t.rgb, a);
  }
`;

/** A pool of camera-facing particles with per-particle colour, size and fade. */
export class Particles {
  constructor(scene, max, { additive = false } = {}) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.alpha = new Float32Array(max);
    this.size = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.age = new Float32Array(max);
    this.s0 = new Float32Array(max);
    this.s1 = new Float32Array(max);
    this.a0 = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.next = 0;
    this.alive = 0;
    const g = new THREE.BufferGeometry();
    const attr = (arr, n) => new THREE.BufferAttribute(arr, n).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', attr(this.pos, 3));
    g.setAttribute('aColor', attr(this.col, 3));
    g.setAttribute('aAlpha', attr(this.alpha, 1));
    g.setAttribute('aSize', attr(this.size, 1));
    this.geo = g;
    this.material = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: TX.radialGlow() }, uScale: { value: 400 } },
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 3 : 2;
    scene.add(this.points);
  }

  setViewport(heightPx, fovDeg) {
    this.material.uniforms.uScale.value = heightPx / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
  }

  emit(x, y, z, vx, vy, vz, { life = 1, size0 = 0.5, size1 = 2, color = [1, 1, 1], alpha = 0.4, drag = 1.5, gravity = 0 } = {}) {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    const k = i * 3;
    this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
    this.vel[k] = vx; this.vel[k + 1] = vy; this.vel[k + 2] = vz;
    this.col[k] = color[0]; this.col[k + 1] = color[1]; this.col[k + 2] = color[2];
    this.life[i] = life; this.age[i] = 0;
    this.s0[i] = size0; this.s1[i] = size1; this.size[i] = size0;
    this.a0[i] = alpha; this.alpha[i] = alpha;
    this.drag[i] = drag; this.grav[i] = gravity;
    this.alive = this.max;
  }

  update(dt) {
    if (!this.alive) return;
    let alive = 0;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      this.age[i] += dt;
      const t = this.age[i] / this.life[i];
      if (t >= 1) { this.life[i] = 0; this.alpha[i] = 0; continue; }
      alive++;
      const k = i * 3, dmp = Math.exp(-this.drag[i] * dt);
      this.vel[k] *= dmp; this.vel[k + 2] *= dmp;
      this.vel[k + 1] = this.vel[k + 1] * dmp + this.grav[i] * dt;
      this.pos[k] += this.vel[k] * dt;
      this.pos[k + 1] = Math.max(0.05, this.pos[k + 1] + this.vel[k + 1] * dt);
      this.pos[k + 2] += this.vel[k + 2] * dt;
      this.size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      this.alpha[i] = this.a0[i] * (1 - t) * (t < 0.1 ? t * 10 : 1); // fade in fast, out slow
    }
    this.alive = alive;
    const a = this.geo.attributes;
    a.position.needsUpdate = a.aColor.needsUpdate = a.aAlpha.needsUpdate = a.aSize.needsUpdate = true;
  }

  clear() { this.life.fill(0); this.alpha.fill(0); this.alive = this.max; this.update(0); }

  dispose() { this.points.removeFromParent(); this.geo.dispose(); this.material.dispose(); }
}

const rnd = (a = 1) => (Math.random() - 0.5) * 2 * a;
const SMOKE = [0.86, 0.87, 0.9], EXHAUST = [0.36, 0.37, 0.4], DUST = [0.64, 0.54, 0.39];
const SPARK = [1, 0.62, 0.22], EMBER_BLUE = [0.45, 0.72, 1], EMBER_HOT = [1, 0.55, 0.2], FLASH = [1, 0.7, 0.35];

/** Emits all per-car effects for any number of cars. */
export class EffectsManager {
  constructor(scene, quality = 'high') {
    this.scene = scene;
    this.setQuality(quality);
    this.state = new Map();
    this._wp = [new THREE.Vector3(), new THREE.Vector3()];
  }

  setQuality(q) {
    const Q = FX_QUALITY[q] || FX_QUALITY.high;
    if (this.Q === Q) return;
    this.Q = Q;
    if (this.smoke) { this.smoke.dispose(); this.glow.dispose(); this.skid.mesh.removeFromParent(); }
    this.smoke = new Particles(this.scene, Q.smoke);
    this.glow = new Particles(this.scene, Q.glow, { additive: true });
    this.skid = new SkidMarks(this.scene, Q.skid);
  }

  clear() { this.smoke.clear(); this.glow.clear(); this.skid.clear(); this.state.clear(); }

  setViewport(h, fov) { this.smoke.setViewport(h, fov); this.glow.setViewport(h, fov); }

  /** Emit `rate` particles per second on average (fractional rates accumulate). */
  _count(st, key, rate, dt) {
    st[key] = (st[key] || 0) + rate * dt;
    const n = Math.floor(st[key]);
    st[key] -= n;
    return Math.min(n, 8);
  }

  /**
   * id: car key, model: CarModel, s: { vx, vz, speed, slip, drift, offroad, braking, throttle,
   * boost 0..1, impact, hitNx, hitNz, backfire }
   */
  car(dt, id, model, s) {
    const st = this.state.get(id) || {};
    this.state.set(id, st);
    const R = this.Q.rate, sp = s.speed;
    const root = model.root, h = root.rotation.y, x = root.position.x, z = root.position.z;
    const fx = Math.sin(h), fz = Math.cos(h);
    const wheels = model.rearWheelWorld(this._wp);

    // skid marks + tyre / drift smoke
    const sliding = s.slip > 0.22 && !s.offroad && sp > 3;
    this.skid.add(id + ':0', wheels[0], sliding);
    this.skid.add(id + ':1', wheels[1], sliding);
    if (s.slip > 0.35 && sp > 4 && !s.offroad) {
      const n = this._count(st, 'smk', (s.slip * 40 + s.drift * 30) * R, dt);
      for (let k = 0; k < n; k++) {
        const w = wheels[k % 2];
        this.smoke.emit(w.x + rnd(0.2), 0.25, w.z + rnd(0.2), s.vx * 0.2 + rnd(1.2), 0.6 + Math.random() * 0.9, s.vz * 0.2 + rnd(1.2),
          { life: 1.2 + Math.random() * 0.9, size0: 0.8, size1: 4.6 + s.drift * 1.5, color: SMOKE, alpha: 0.32 + s.drift * 0.08, drag: 1.8 });
      }
    }
    // dust off the track
    if (s.offroad && sp > 3) {
      const n = this._count(st, 'dust', Math.min(1, sp / 25) * 38 * R, dt);
      for (let k = 0; k < n; k++) {
        const w = wheels[k % 2];
        this.smoke.emit(w.x + rnd(0.3), 0.2, w.z + rnd(0.3), s.vx * 0.15 - fx * 1.5 + rnd(1.5), 0.8 + Math.random(), s.vz * 0.15 - fz * 1.5 + rnd(1.5),
          { life: 1.4 + Math.random() * 0.8, size0: 1, size1: 5.5, color: DUST, alpha: 0.38, drag: 2 });
      }
    }
    // exhaust puffs (idle burble and under load), nitro embers, backfire flashes
    const pipes = model.exhaustWorld();
    if (this.Q.exhaust && pipes.length) {
      const rate = (sp < 8 ? 7 : 3) + (s.throttle || 0) * 10;
      const n = this._count(st, 'exh', rate * R, dt);
      for (let k = 0; k < n; k++) {
        const p = pipes[k % pipes.length];
        this.smoke.emit(p.x, p.y, p.z, s.vx * 0.85 - fx * 2 + rnd(0.3), 0.35 + Math.random() * 0.3, s.vz * 0.85 - fz * 2 + rnd(0.3),
          { life: 0.7 + Math.random() * 0.5, size0: 0.22, size1: 1.3, color: EXHAUST, alpha: 0.22, drag: 2.5 });
      }
    }
    if (s.boost > 0.08 && pipes.length) {
      const n = this._count(st, 'emb', 70 * s.boost * R, dt);
      for (let k = 0; k < n; k++) {
        const p = pipes[k % pipes.length];
        const hot = Math.random() < 0.3;
        this.glow.emit(p.x + rnd(0.05), p.y + rnd(0.05), p.z + rnd(0.05), s.vx * 0.7 - fx * (6 + Math.random() * 4) + rnd(0.8), rnd(0.6), s.vz * 0.7 - fz * (6 + Math.random() * 4) + rnd(0.8),
          { life: 0.18 + Math.random() * 0.15, size0: 0.55, size1: 0.1, color: hot ? EMBER_HOT : EMBER_BLUE, alpha: 0.9, drag: 3 });
      }
    }
    if (s.backfire && pipes.length) {
      for (const p of pipes) {
        this.glow.emit(p.x, p.y, p.z, s.vx - fx * 3, 0, s.vz - fz * 3, { life: 0.09, size0: 1.3, size1: 0.6, color: FLASH, alpha: 1, drag: 0 });
        for (let k = 0; k < 3 * R + 1; k++) this.glow.emit(p.x, p.y, p.z, s.vx - fx * 5 + rnd(2), Math.random() * 2, s.vz - fz * 5 + rnd(2), { life: 0.25, size0: 0.2, size1: 0.05, color: SPARK, alpha: 1, gravity: -9, drag: 0.5 });
      }
    }
    // collision sparks at the contact side
    st.sparkCool = Math.max(0, (st.sparkCool || 0) - dt);
    if (s.impact > 3 && st.sparkCool === 0) {
      st.sparkCool = 0.12;
      const nx = s.hitNx ?? rnd(1), nz = s.hitNz ?? rnd(1), nl = Math.hypot(nx, nz) || 1;
      const cx = x + (nx / nl) * 1.0, cz = z + (nz / nl) * 1.0;
      const n = Math.min(40, Math.round(s.impact * 2.2 * R) + 4);
      for (let k = 0; k < n; k++) {
        const v = 4 + Math.random() * 6;
        this.glow.emit(cx + rnd(0.4), 0.45 + Math.random() * 0.4, cz + rnd(0.4),
          s.vx * 0.5 - (nx / nl) * v * 0.4 + rnd(v * 0.6), 1.5 + Math.random() * 4, s.vz * 0.5 - (nz / nl) * v * 0.4 + rnd(v * 0.6),
          { life: 0.35 + Math.random() * 0.4, size0: 0.28, size1: 0.06, color: SPARK, alpha: 1, gravity: -12, drag: 0.6 });
      }
      for (let k = 0; k < Math.round(4 * R); k++) {
        this.smoke.emit(cx, 0.5, cz, rnd(1), 0.6, rnd(1), { life: 0.8, size0: 0.8, size1: 3, color: EXHAUST, alpha: 0.25, drag: 2 });
      }
    }
  }

  forget(id) {
    this.state.delete(id);
    this.skid.last.delete(id + ':0');
    this.skid.last.delete(id + ':1');
  }

  update(dt) { this.smoke.update(dt); this.glow.update(dt); }
}
