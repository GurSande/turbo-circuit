// Phase 8 gameplay QA: driving, steering, braking, drifting, collisions, checkpoints, laps and
// race completion, run on the shared simulation (src/sim.js + src/physics.js) — the exact code
// both the browser and the authoritative server use.
//   node gameplay.mjs
import { Track } from '../../src/track.js';
import { NET, SimCar, RaceProgress, gridFrame, gridBack, collideCars, ZERO_INPUT, buildPickups } from '../../src/sim.js';
import { VehiclePhysics, angleDiff, clamp } from '../../src/physics.js';
import { CAR_TYPES, specFor } from '../../src/car.js';
import { TRACKS } from '../../src/tracks.js';

const track = new Track();
const L = track.length;
const results = [];
function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
const inp = (o = {}) => ({ ...ZERO_INPUT, ...o });
const DT = NET.SUB_DT;
const finite = (p) => [p.x, p.z, p.heading, p.vx, p.vz, p.yawRate].every(Number.isFinite);

/** Same racing-line bot as the multiplayer load test. */
function botInput(sim, lane = 0, grip = 18) {
  const track = sim.track, L = track.length;
  const p = sim.phys, v = Math.hypot(p.vx, p.vz);
  const f = track.frameAt(sim.proj.s + 8 + v * 0.5, lane);
  const d = angleDiff(Math.atan2(f.x - p.x, f.z - p.z), p.heading);
  let maxC = 0;
  for (let s = 0; s < 60 + v; s += 4) maxC = Math.max(maxC, Math.abs(track.curv[Math.floor(((sim.proj.s + s) % L) / track.ds)]));
  const vt = Math.sqrt(grip / Math.max(maxC, 1e-4));
  return inp({ throttle: v < vt ? 1 : 0, brake: v > vt + 5 ? 1 : 0, steer: clamp(d * 2.5, -1, 1) });
}

// ---------------------------------------------------------------- driving
{
  const rows = CAR_TYPES.map((t) => {
    const p = new VehiclePhysics(specFor(t.id));
    let t100 = null, top = 0;
    for (let i = 1; i <= 120 * 45; i++) {
      p.step(DT, inp({ throttle: 1 }), false);
      if (t100 == null && p.forwardSpeed * 3.6 >= 100) t100 = i * DT;
      top = Math.max(top, p.forwardSpeed);
    }
    return { id: t.id, cat: t.category, t100, top, max: specFor(t.id).maxSpeed };
  });
  check('every car accelerates: 0-100 km/h between 2 and 9 s', rows.every((r) => r.t100 > 2 && r.t100 < 9), rows.map((r) => `${r.id} ${r.t100.toFixed(1)}s`).join(', '));
  // air drag means the fastest cars settle a few % under their nominal cap; the garage shows the measured value
  check('every car gets close to (and never exceeds) its top speed', rows.every((r) => r.top > r.max * 0.9 && r.top <= r.max * 1.001), rows.map((r) => `${r.id} ${(r.top * 3.6).toFixed(0)}`).join(', '));
  const avg = (c) => rows.filter((r) => r.cat === c).reduce((a, r) => a + r.top, 0) / rows.filter((r) => r.cat === c).length;
  check('supercars are faster than starter cars', avg('super') > avg('starter'));
  const p = new VehiclePhysics(specFor('vortex'));
  for (let i = 0; i < 600; i++) p.step(DT, inp({ throttle: 1 }), false);
  const v0 = p.forwardSpeed;
  for (let i = 0; i < 600; i++) p.step(DT, inp(), false);
  check('lifting off coasts down gradually (engine braking, no instant stop)', p.forwardSpeed < v0 && p.forwardSpeed > v0 * 0.3, `${v0.toFixed(1)} → ${p.forwardSpeed.toFixed(1)} m/s in 5 s`);
  const off = new VehiclePhysics(specFor('vortex')), on = new VehiclePhysics(specFor('vortex'));
  for (let i = 0; i < 120 * 15; i++) { off.step(DT, inp({ throttle: 1 }), true); on.step(DT, inp({ throttle: 1 }), false); }
  check('off-road (grass/gravel) slows the car down', off.forwardSpeed < on.forwardSpeed * 0.8, `${(off.forwardSpeed * 3.6).toFixed(0)} vs ${(on.forwardSpeed * 3.6).toFixed(0)} km/h`);
}

// ---------------------------------------------------------------- steering
{
  const turn = (steer, speedSteps = 360, throttle = 1) => {
    const p = new VehiclePhysics(specFor('vortex'));
    for (let i = 0; i < speedSteps; i++) p.step(DT, inp({ throttle: 1 }), false);
    const h0 = p.heading;
    for (let i = 0; i < 120; i++) p.step(DT, inp({ throttle, steer }), false);
    return angleDiff(p.heading, h0);
  };
  const left = turn(-1), right = turn(1);
  check('steering left and right turn the car in opposite directions', Math.sign(left) === -Math.sign(right) && Math.abs(left) > 0.3 && Math.abs(right) > 0.3,
    `${left.toFixed(2)} / ${right.toFixed(2)} rad in 1 s`);
  check('steering is symmetric', Math.abs(Math.abs(left) - Math.abs(right)) < 0.05);
  check('a stationary car does not spin on the spot', Math.abs(turn(1, 0, 0)) < 0.01);
  const p = new VehiclePhysics(specFor('vortex'));
  for (let i = 0; i < 360; i++) p.step(DT, inp({ throttle: 1 }), false);
  for (let i = 0; i < 60; i++) p.step(DT, inp({ throttle: 1, steer: 1 }), false);
  for (let i = 0; i < 240; i++) p.step(DT, inp({ throttle: 1 }), false);
  check('releasing the wheel straightens the car out', Math.abs(p.yawRate) < 0.05, `yaw rate ${p.yawRate.toFixed(3)}`);
}

// ---------------------------------------------------------------- braking
{
  const p = new VehiclePhysics(specFor('vortex'));
  while (p.forwardSpeed < 30) p.step(DT, inp({ throttle: 1 }), false);
  const x0 = p.x, z0 = p.z;
  let t = 0;
  while (p.forwardSpeed > 0.3 && t < 10) { p.step(DT, inp({ brake: 1 }), false); t += DT; }
  const dist = Math.hypot(p.x - x0, p.z - z0);
  check('braking from 108 km/h stops the car in a short distance', p.forwardSpeed <= 0.3 && dist < 75 && t < 4, `${dist.toFixed(1)} m in ${t.toFixed(2)} s`);
  check('braking hard stops the car, it does not flip into reverse instantly', p.forwardSpeed > -0.5);
  for (let i = 0; i < 120 * 4; i++) p.step(DT, inp({ brake: 1 }), false);
  check('holding brake at a standstill reverses (slowly)', p.forwardSpeed < -1 && p.forwardSpeed >= -specFor('vortex').maxReverse - 0.01, `${(p.forwardSpeed * 3.6).toFixed(0)} km/h`);
  check('braking flag drives the brake lights', p.braking === true || p.reversing === true);
}

// ---------------------------------------------------------------- drifting
{
  const p = new VehiclePhysics(specFor('vortex'));
  while (p.forwardSpeed < 25) p.step(DT, inp({ throttle: 1 }), false);
  let maxDrift = 0, maxSlip = 0;
  for (let i = 0; i < 120; i++) { p.step(DT, inp({ throttle: 1, steer: 1, handbrake: true }), false); maxDrift = Math.max(maxDrift, p.drift); maxSlip = Math.max(maxSlip, p.slip || 0); }
  check('handbrake + steering at speed starts a drift', maxDrift > 0.5 && maxSlip > 0.2, `drift ${maxDrift.toFixed(2)} slip ${maxSlip.toFixed(2)}`);
  let t = 0;
  while (p.drift > 0.25 && t < 4) { p.step(DT, inp({ throttle: 1 }), false); t += DT; }
  check('the drift recovers after releasing the handbrake', p.drift <= 0.25, `${t.toFixed(2)} s`);
  // drift boost (power-ups on): hold a drift, straighten -> short boost
  const s = new SimCar(track, 'vortex', { powerups: true });
  s.place(gridFrame(track, 0));
  for (let i = 0; i < 90; i++) s.tick(inp({ throttle: 1 }));
  for (let i = 0; i < 40; i++) s.tick(inp({ throttle: 1, steer: 1, handbrake: true }));
  let boosted = false;
  for (let i = 0; i < 90 && !boosted; i++) { s.tick(inp({ throttle: 1 })); boosted = (s.events & 4) !== 0; }
  check('a held drift pays a drift boost when you straighten out', boosted || s.stats.driftBoosts > 0, `drift boosts ${s.stats.driftBoosts}`);
}

// ---------------------------------------------------------------- collisions
{
  // drive flat out into the barrier at an angle: the car must stay inside the track walls
  const s = new SimCar(track, 'nova');
  s.place(gridFrame(track, 0));
  let maxLat = 0, hits = 0, ok = true;
  for (let i = 0; i < NET.TICK_RATE * 12; i++) {
    s.tick(inp({ throttle: 1, steer: i % 120 < 60 ? 0.6 : -0.6 }));
    maxLat = Math.max(maxLat, Math.abs(s.proj.lateral));
    if (s.impact > 0) { hits++; s.impact = 0; }
    ok = ok && finite(s.phys);
  }
  check('cars cannot leave the circuit through the barriers', maxLat <= track.wallOffset + 0.01, `max |lateral| ${maxLat.toFixed(2)} m, wall at ${track.wallOffset.toFixed(2)} m`);
  check('wall hits are detected (for sound, sparks and camera shake)', hits > 0, `${hits} impacts`);
  check('the simulation never produces NaN/Infinity during crashes', ok);
  // car vs car: head-on, overlapping
  const a = new SimCar(track, 'pico'), b = new SimCar(track, 'pico');
  const f = track.frameAt(200, 0);
  a.place({ ...f, x: f.x, z: f.z });
  b.place({ x: f.x + Math.sin(f.heading) * 2.5, z: f.z + Math.cos(f.heading) * 2.5, heading: f.heading + Math.PI });
  a.phys.vx = Math.sin(f.heading) * 20; a.phys.vz = Math.cos(f.heading) * 20;
  b.phys.vx = -a.phys.vx; b.phys.vz = -a.phys.vz;
  const pBefore = [a.phys.vx + b.phys.vx, a.phys.vz + b.phys.vz];
  const imp = collideCars(a, b);
  const pAfter = [a.phys.vx + b.phys.vx, a.phys.vz + b.phys.vz];
  const sep = Math.hypot(a.phys.x - b.phys.x, a.phys.z - b.phys.z);
  check('car-to-car contact is detected with an impact speed', imp > 10, `impact ${imp.toFixed(1)} m/s`);
  check('colliding cars are pushed apart and bounce back', sep > 2.5 && (a.phys.vx * Math.sin(f.heading) + a.phys.vz * Math.cos(f.heading)) < 0);
  check('momentum is conserved in car contacts (no free speed)', Math.hypot(pAfter[0] - pBefore[0], pAfter[1] - pBefore[1]) < 1e-6);
  // tyre stacks
  check('trackside obstacles exist and are solid', Array.isArray(track.obstacles) && track.obstacles.length > 0, `${track.obstacles.length} obstacles`);
}

// ---------------------------------------------------------------- checkpoints, laps, completion
{
  const pr = new RaceProgress(track, 1, 0);
  pr.update(0, 0);
  // cut the track: jump straight from the start to just before the line
  for (let s = 0; s < 40; s += 2) pr.update(s, 0);
  for (let s = L - 40; s <= L; s += 2) pr.update(s % L, 1);
  check('cutting the circuit does not count a lap', pr.lapsDone === 0 && !pr.finished);
  const back = new RaceProgress(track, 1, 0);
  back.update(5, 0);
  for (let s = 5; s > -L * 1.1; s -= 2) back.update(((s % L) + L) % L, 1);
  check('driving the wrong way round does not count laps', back.lapsDone === 0 && !back.finished && back.dist < 0);
  const tele = new RaceProgress(track, 1, 0);
  tele.update(0, 0);
  tele.update(L * 0.5, 0.1);
  check('teleporting along the track gains no distance', Math.abs(tele.dist) < 11);
}
// every track: all 8 cars race 3 laps with the bot driver
for (const def of TRACKS) {
  const trk = new Track({ id: def.id });
  const LAPS = 3;
  const rows = [];
  let allFinished = true, cpOk = true, nan = false, maxLat = 0;
  for (const t of CAR_TYPES) {
    const sim = new SimCar(trk, t.id);
    sim.place(gridFrame(trk, 0));
    const pr = new RaceProgress(trk, LAPS, -gridBack(0));
    let time = 0, cps = 0;
    for (let i = 0; i < NET.TICK_RATE * 400 && !pr.finished; i++) {
      sim.tick(botInput(sim));
      time += 1 / NET.TICK_RATE;
      if (pr.update(sim.proj.s, time) === 'cp') cps++;
      maxLat = Math.max(maxLat, Math.abs(sim.proj.lateral));
      if (!finite(sim.phys)) { nan = true; break; }
    }
    allFinished = allFinished && pr.finished && pr.lapsDone === LAPS;
    cpOk = cpOk && cps === LAPS * (NET.CHECKPOINTS - 1);
    rows.push({ id: t.id, total: pr.finishTime, best: pr.best, laps: pr.lapTimes });
  }
  const bests = rows.map((r) => r.best).filter((x) => x != null);
  const fastest = Math.min(...bests), slowest = Math.max(...bests);
  console.log(`  [${def.id}] ${(trk.length / 1000).toFixed(2)} km, best laps ${fastest.toFixed(2)}–${slowest.toFixed(2)} s, floor ${def.minLap} s`);
  check(`${def.name}: every car completes a 3-lap race`, allFinished && !nan, rows.map((r) => `${r.id} ${r.total != null ? r.total.toFixed(1) + 's' : 'DNF'}`).join(', '));
  check(`${def.name}: every checkpoint is passed in order on every lap`, cpOk);
  check(`${def.name}: cars stay inside the barriers`, maxLat <= trk.wallOffset + 0.01, `max |lateral| ${maxLat.toFixed(2)} m`);
  check(`${def.name}: the lap-time floor (${def.minLap} s) is below every real lap`, rows.every((r) => r.laps.every((lt) => lt > def.minLap)) && def.minLap >= fastest * 0.7,
    `floor = ${(def.minLap / fastest * 100).toFixed(0)}% of the fastest lap`);
  check(`${def.name}: car balance, all best laps within 5 s`, slowest - fastest < 5, `spread ${(slowest - fastest).toFixed(2)} s`);
  check(`${def.name}: power-up pickups are laid out on the track`, buildPickups(trk).length >= 6, `${buildPickups(trk).length} pickups`);
}

// ---------------------------------------------------------------- determinism (needed for prediction + replays)
{
  const run = () => {
    const s = new SimCar(track, 'bandit', { powerups: true });
    s.place(gridFrame(track, 3));
    for (let i = 0; i < NET.TICK_RATE * 30; i++) s.tick(i % 200 < 40 ? inp({ throttle: 1, steer: 0.8, handbrake: true }) : botInput(s));
    return s.getState().join(',');
  };
  check('the simulation is deterministic (same inputs, same result) for client prediction', run() === run());
}

const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} gameplay checks passed`);
process.exit(failed ? 1 : 0);
