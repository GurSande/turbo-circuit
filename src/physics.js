// Arcade vehicle model on the ground plane (x, z).
// Heading h: forward = (sin h, cos h), left = (cos h, -sin h). Positive steer turns left.
// Velocity lives in world space; each step it is split into forward / lateral parts,
// and lateral grip bleeds the sideways part away. Low grip (handbrake / drift) = slides.

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const angleDiff = (a, b) => {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
};

export const CAR_SPEC = {
  maxSpeed: 58,            // m/s  (~209 km/h)
  maxReverse: 11,
  engineAccel: 15,
  reverseAccel: 9,
  brakeDecel: 24,
  handbrakeDecel: 6,
  coastDecel: 2.2,
  rollingResist: 0.05,
  airDrag: 0.0011,
  offroadSpeedFactor: 0.5,
  offroadDrag: 0.45,
  wheelBase: 2.6,
  wheelRadius: 0.36,
  maxSteer: 0.62,          // rad at parking speed
  minSteer: 0.075,         // rad at top speed
  steerFalloffSpeed: 42,
  steerSpeed: 4.2,         // input ramp /s
  steerReturn: 6.5,
  grip: 9.5,
  driftGrip: 2.2,
  driftYawBoost: 0.6,
  maxLatAccel: 24,         // m/s^2 cornering limit (~2.4 g, arcade)
  driftLatBoost: 0.45,     // drifting lets you rotate tighter than grip alone
  driftMomentum: 0.45,     // share of shed lateral speed fed back forward while drifting
  yawResponse: 10,
  yawResponseDrift: 4.5,
  halfWidth: 0.93,
  halfLength: 2.25,
  circleOffset: 1.2,
  circleRadius: 1.0,
};

export class VehiclePhysics {
  constructor(spec = CAR_SPEC) {
    this.spec = spec;
    this.reset(0, 0, 0);
  }

  reset(x, z, heading) {
    this.x = x; this.z = z; this.heading = heading;
    this.vx = 0; this.vz = 0;
    this.yawRate = 0;
    this.steer = 0;
    this.drift = 0;
    this.forwardSpeed = 0;
    this.lateralSpeed = 0;
    this.longAccel = 0;
    this.latAccel = 0;
    this.braking = false;
    this.reversing = false;
    this.slip = 0;
    this.wheelSpin = 0;
    this.rearSpin = 0;
    this.throttle = 0;
    this.boost = 0;
  }

  get speed() { return Math.hypot(this.vx, this.vz); }

  step(dt, input, offroad) {
    const S = this.spec;
    const h = this.heading;
    const fx = Math.sin(h), fz = Math.cos(h);
    const lx = fz, lz = -fx;
    const vF = this.vx * fx + this.vz * fz;
    const vL = this.vx * lx + this.vz * lz;
    const absF = Math.abs(vF);

    // --- steering input ramp
    const target = clamp(input.steer, -1, 1);
    const returning = Math.abs(target) < Math.abs(this.steer) || Math.sign(target) !== Math.sign(this.steer);
    const rate = (returning ? S.steerReturn : S.steerSpeed) * dt;
    this.steer += clamp(target - this.steer, -rate, rate);

    // --- longitudinal
    const thr = input.throttle, brk = input.brake;
    // power-up boost (0..1): +70% engine pull and at most +15% top speed (balance cap)
    const boost = this.boost > 0 ? Math.min(1, this.boost) : 0;
    const vmax = S.maxSpeed * (offroad ? S.offroadSpeedFactor : 1) * (1 + 0.15 * boost);
    let a = 0;
    let braking = false;
    let wantsReverse = false;
    if (thr > 0) {
      if (vF < -0.5) { a += S.brakeDecel * thr; braking = true; }
      else if (vF < vmax) {
        const f = clamp(1 - vF / vmax, 0, 1);
        a += S.engineAccel * thr * (0.4 + 0.6 * f) * (1 + 0.7 * boost);
      }
    }
    if (brk > 0) {
      if (vF > 0.5) { a -= S.brakeDecel * brk; braking = true; }
      else if (thr === 0) { wantsReverse = true; if (vF > -S.maxReverse) a -= S.reverseAccel * brk; }
    }
    if (thr === 0 && brk === 0) a -= Math.sign(vF) * Math.min(S.coastDecel, absF / dt);
    a -= S.rollingResist * vF + S.airDrag * vF * absF;
    if (offroad) a -= S.offroadDrag * vF;
    if (input.handbrake && absF > 0.1) a -= Math.sign(vF) * S.handbrakeDecel;

    let nvF = vF + a * dt;
    if (thr > 0 && vF <= vmax && nvF > vmax) nvF = vmax; // engine can't push past the (boosted) top speed
    if (wantsReverse && vF >= -S.maxReverse && nvF < -S.maxReverse) nvF = -S.maxReverse; // ...nor past the reverse limit
    // braking must stop the car, not flip it into reverse within one step
    if (vF !== 0 && Math.sign(nvF) !== Math.sign(vF) && !wantsReverse && !(thr > 0 && vF < 0 && !braking)) nvF = 0;
    if (braking && Math.sign(nvF) !== Math.sign(vF)) nvF = 0;

    // --- drift state
    let driftTarget = 0;
    if (input.handbrake && absF > 6) driftTarget = 1;
    else if (this.drift > 0.25 && Math.abs(this.steer) > 0.45 && absF > 12 && thr > 0) driftTarget = 0.65;
    const dr = driftTarget > this.drift ? 7 : 1.6;
    this.drift += (driftTarget - this.drift) * (1 - Math.exp(-dr * dt));

    // --- lateral grip
    const grip = lerp(S.grip, S.driftGrip, this.drift) * (offroad ? 0.7 : 1);
    const nvL = vL * Math.exp(-grip * dt);
    if (this.drift > 0.05 && nvF > 0) {
      const shed = Math.abs(vL) - Math.abs(nvL);
      nvF = Math.min(vmax, nvF + shed * S.driftMomentum * this.drift);
    }

    // --- yaw (bicycle model, eased)
    const steerMax = lerp(S.maxSteer, S.minSteer, clamp(absF / S.steerFalloffSpeed, 0, 1));
    const ang = this.steer * steerMax;
    let targetYaw = (nvF / S.wheelBase) * Math.tan(ang);
    targetYaw *= 1 + this.drift * S.driftYawBoost;
    const yawCap = (S.maxLatAccel * (1 + this.drift * S.driftLatBoost)) / Math.max(absF, 1);
    targetYaw = clamp(targetYaw, -yawCap, yawCap);
    const resp = lerp(S.yawResponse, S.yawResponseDrift, this.drift);
    this.yawRate += (targetYaw - this.yawRate) * (1 - Math.exp(-resp * dt));
    this.heading += this.yawRate * dt;

    // --- recompose in the (pre-rotation) frame: velocity is world-space
    this.vx = fx * nvF + lx * nvL;
    this.vz = fz * nvF + lz * nvL;
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // --- telemetry
    const k = 1 - Math.exp(-8 * dt);
    this.longAccel += ((nvF - vF) / dt - this.longAccel) * k;
    this.latAccel += (nvF * this.yawRate - this.latAccel) * k;
    this.forwardSpeed = nvF;
    this.lateralSpeed = nvL;
    this.braking = braking;
    this.reversing = nvF < -0.3;
    this.throttle = thr;
    let slip = clamp((Math.abs(nvL) - 1.8) / 6, 0, 1);
    if (braking && brk > 0.5 && absF > 14) slip = Math.max(slip, 0.35);
    if (input.handbrake && absF > 5) slip = Math.max(slip, 0.6);
    this.slip = slip;
    this.wheelSpin += (nvF / S.wheelRadius) * dt;
    if (!(input.handbrake && absF > 1)) this.rearSpin += (nvF / S.wheelRadius) * dt;
  }
}

/** Keep the car inside the barriers. Returns impact speed (0 if none). */
export function collideWalls(body, proj, track, spec = CAR_SPEC) {
  const trackHeading = Math.atan2(proj.tx, proj.tz);
  const rel = body.heading - trackHeading;
  const ext = spec.halfWidth * Math.abs(Math.cos(rel)) + spec.halfLength * Math.abs(Math.sin(rel));
  const limit = track.wallOffset - 0.25 - ext;
  const lat = proj.lateral;
  const side = lat > limit ? 1 : lat < -limit ? -1 : 0;
  if (!side) return 0;
  const pen = Math.abs(lat) - limit;
  const nx = proj.nx * side, nz = proj.nz * side; // outward normal (toward the wall)
  body.x -= nx * pen;
  body.z -= nz * pen;
  const vn = body.vx * nx + body.vz * nz;
  if (vn <= 0) return 0;
  body.hitNx = nx; body.hitNz = nz; // contact direction (effects only)
  const restitution = 0.25;
  body.vx -= nx * vn * (1 + restitution);
  body.vz -= nz * vn * (1 + restitution);
  const scrub = 1 - Math.min(0.4, vn * 0.025);
  body.vx *= scrub;
  body.vz *= scrub;
  body.yawRate *= 0.5;
  // arcade: glance the nose toward the wall direction
  const along = Math.abs(angleDiff(body.heading, trackHeading)) < Math.PI / 2 ? trackHeading : trackHeading + Math.PI;
  body.heading += angleDiff(along, body.heading) * Math.min(0.35, vn * 0.03);
  return vn;
}

/** Circle obstacles (tyre stacks). The car is two circles front/back. */
export function collideObstacles(body, obstacles, spec = CAR_SPEC) {
  const fx = Math.sin(body.heading), fz = Math.cos(body.heading);
  let impact = 0;
  for (const o of obstacles) {
    const qx = body.x - o.x, qz = body.z - o.z;
    if (qx * qx + qz * qz > 81) continue;
    for (const off of [spec.circleOffset, -spec.circleOffset]) {
      const cx = body.x + fx * off, cz = body.z + fz * off;
      const dx = cx - o.x, dz = cz - o.z;
      const d = Math.hypot(dx, dz), min = spec.circleRadius + o.r;
      if (d >= min || d < 1e-5) continue;
      const nx = dx / d, nz = dz / d;
      body.x += nx * (min - d);
      body.z += nz * (min - d);
      const vn = body.vx * nx + body.vz * nz;
      if (vn < 0) {
        body.hitNx = -nx; body.hitNz = -nz;
        body.vx -= nx * vn * 1.3;
        body.vz -= nz * vn * 1.3;
        body.vx *= 0.85;
        body.vz *= 0.85;
        // off-centre hit spins the car a little
        const torque = (fx * nz - fz * nx) * Math.sign(off);
        body.yawRate += torque * -vn * 0.08;
        impact = Math.max(impact, -vn);
      }
    }
  }
  return impact;
}
