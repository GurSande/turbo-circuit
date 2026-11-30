// Shared, deterministic race simulation used by BOTH the browser (single player + online
// prediction) and the Node.js server (authority). Keep this free of DOM / rendering code.
import { VehiclePhysics, collideWalls, collideObstacles, clamp } from './physics.js';
import { specFor, CAR_TYPES, CAR_COLORS } from './car.js';

export const NET = {
  TICK_RATE: 30,            // simulation + input rate (Hz)
  SUBSTEPS: 4,              // physics substeps per tick -> 120 Hz physics
  MAX_PLAYERS: 8,
  MIN_PLAYERS: 2,
  CHECKPOINTS: 8,           // sectors per lap that must be passed in order
  COUNTDOWN_MS: 4000,
  INTERP_DELAY_MS: 110,     // remote cars are rendered this far in the past
};
NET.DT = 1 / NET.TICK_RATE;
NET.SUB_DT = NET.DT / NET.SUBSTEPS;

/** Power-up tuning (ticks at 30 Hz). Boost power p gives +70%·p engine pull and +15%·p top speed. */
export const POWER = {
  NITRO_TICKS: 75,          // 2.5 s at full power
  PAD_TICKS: 36,            // 1.2 s at 0.8
  PAD_POWER: 0.8,
  DRIFT_MIN_TICKS: 18,      // hold a drift for 0.6 s to earn a drift boost
  DRIFT_MAX_TICKS: 45,      // ...worth up to 1.5 s at 0.6
  DRIFT_POWER: 0.6,
  PAD_COOLDOWN: 60,         // per car, per pad
  NITRO_RESPAWN: 300,       // per car, per canister (10 s)
};

export const PLAYER_COLORS = ['#ffcc1a', '#2bd6ff', '#ff4d3a', '#7cff6b', '#c77dff', '#ff8fd0', '#ffffff', '#ff9d1a'];
export const CAR_IDS = CAR_TYPES.map((t) => t.id);
export const PAINTS = CAR_COLORS.map((c) => c.hex);
export const LAP_OPTIONS = [1, 3, 5];

/** Grid slot k (0-based): two columns, 6 m apart, behind the start line. */
export function gridFrame(track, k) {
  const back = 9 + k * 6;
  const lat = k % 2 === 0 ? 3 : -3;
  return track.frameAt(-back, lat);
}
export function gridBack(k) { return 9 + k * 6; }

/** Deterministic pickup layout derived from the track geometry (same on client and server). */
export function buildPickups(track) {
  if (track._pickups) return track._pickups;
  const out = [];
  const L = track.length;
  const straightAt = (s) => {
    for (let d = -30; d <= 30; d += 4) {
      const i = Math.floor((((s + d) % L) + L) % L / track.ds);
      if (Math.abs(track.curv[i]) > 1 / 180) return false;
    }
    return true;
  };
  // boost pads on straight-ish sections (away from the start line), alternating lanes
  let lane = 0;
  for (let s = 140; s < L - 120 && out.filter((p) => p.type === 'pad').length < 4; s += 20) {
    if (!straightAt(s) || out.some((p) => Math.abs(p.s - s) < 200)) continue;
    const f = track.frameAt(s, [-3.5, 3.5][lane++ % 2]);
    out.push({ type: 'pad', s, x: f.x, z: f.z, heading: f.heading, r: 2.4 });
  }
  // nitro canisters: three rows of three across the road
  for (const frac of [0.22, 0.52, 0.8]) {
    let s = L * frac;
    while (out.some((p) => Math.abs(p.s - s) < 60)) s += 25;
    for (const lat of [-4, 0, 4]) {
      const f = track.frameAt(s, lat);
      out.push({ type: 'nitro', s, x: f.x, z: f.z, heading: f.heading, r: 1.9 });
    }
  }
  out.forEach((p, i) => { p.i = i; });
  track._pickups = out;
  return out;
}

/** A simulated car: physics body + track projection + surface state + power-ups. */
export class SimCar {
  constructor(track, carType, { powerups = false } = {}) {
    this.track = track;
    this.phys = new VehiclePhysics(specFor(carType));
    this.proj = { index: -1, s: 0, lateral: 0, tx: 0, tz: 1, nx: 1, nz: 0 };
    this.offroad = false;
    this.impact = 0;
    this.powerups = powerups;
    this.pickups = powerups ? buildPickups(track) : [];
    this.cool = new Int16Array(this.pickups.length);
    this.boostT = 0;
    this.boostP = 0;
    this.nitro = 0;
    this.driftCharge = 0;
    // counters for race statistics (not part of the replayed state)
    this.stats = { nitro: 0, pads: 0, driftBoosts: 0 };
    this.events = 0; // bit flags of power-up events in the last tick: 1 nitro fired, 2 pad, 4 drift boost, 8 nitro collected
  }

  place(frame) {
    this.phys.reset(frame.x, frame.z, frame.heading);
    this.proj.index = -1;
    this.track.project(frame.x, frame.z, -1, this.proj);
    this.offroad = false;
    this.boostT = 0; this.boostP = 0; this.driftCharge = 0;
  }

  /** One physics substep. */
  substep(input) {
    const p = this.phys, t = this.track;
    p.boost = this.boostT > 0 ? this.boostP : 0;
    p.step(NET.SUB_DT, input, this.offroad);
    t.project(p.x, p.z, this.proj.index, this.proj);
    const hit = Math.max(collideWalls(p, this.proj, t, p.spec), collideObstacles(p, t.obstacles, p.spec));
    this.offroad = Math.abs(this.proj.lateral) > t.halfWidth + 0.9;
    if (hit > this.impact) this.impact = hit;
  }

  /** Power-up logic before the physics of a tick. */
  preTick(input) {
    this.events = 0;
    this._x0 = this.phys.x;
    this._z0 = this.phys.z;
    if (!this.powerups) return;
    if (input.nitro && this.nitro > 0) {
      this.nitro = 0;
      this.boostT = Math.max(this.boostT, POWER.NITRO_TICKS);
      this.boostP = 1;
      this.stats.nitro++;
      this.events |= 1;
    }
  }

  /** Power-up logic after the physics of a tick. */
  postTick() {
    if (this.boostT > 0 && --this.boostT === 0) this.boostP = 0;
    if (!this.powerups) return;
    const p = this.phys;
    // test the path swept this tick (up to ~2 m), not just the end point
    const sx = p.x - this._x0, sz = p.z - this._z0, sl = sx * sx + sz * sz || 1e-9;
    for (let i = 0; i < this.pickups.length; i++) {
      if (this.cool[i] > 0) { this.cool[i]--; continue; }
      const k = this.pickups[i];
      const u = Math.max(0, Math.min(1, ((k.x - this._x0) * sx + (k.z - this._z0) * sz) / sl));
      const dx = this._x0 + sx * u - k.x, dz = this._z0 + sz * u - k.z;
      if (dx * dx + dz * dz > k.r * k.r) continue;
      if (k.type === 'pad') {
        this.boostT = Math.max(this.boostT, POWER.PAD_TICKS);
        this.boostP = Math.max(this.boostP, POWER.PAD_POWER);
        this.cool[i] = POWER.PAD_COOLDOWN;
        this.stats.pads++;
        this.events |= 2;
      } else if (k.type === 'nitro' && this.nitro === 0) {
        this.nitro = 1;
        this.cool[i] = POWER.NITRO_RESPAWN;
        this.events |= 8;
      }
    }
    // drift boost: hold a proper drift, then straighten out
    const speed = Math.hypot(p.vx, p.vz);
    if (p.drift > 0.5 && speed > 12) this.driftCharge = Math.min(POWER.DRIFT_MAX_TICKS, this.driftCharge + 1);
    else if (p.drift < 0.25) {
      if (this.driftCharge >= POWER.DRIFT_MIN_TICKS) {
        this.boostT = Math.max(this.boostT, this.driftCharge);
        this.boostP = Math.max(this.boostP, POWER.DRIFT_POWER);
        this.stats.driftBoosts++;
        this.events |= 4;
      }
      this.driftCharge = 0;
    }
  }

  /** One network tick (SUBSTEPS substeps) with a single input. */
  tick(input) {
    this.preTick(input);
    for (let i = 0; i < NET.SUBSTEPS; i++) this.substep(input);
    this.postTick();
  }

  /** Full state needed to reproduce the simulation exactly. */
  getState() {
    const p = this.phys;
    return [p.x, p.z, p.heading, p.vx, p.vz, p.yawRate, p.steer, p.drift, this.offroad ? 1 : 0];
  }

  getExtra() {
    return [this.boostT, this.boostP, this.nitro, this.driftCharge, Array.from(this.cool)];
  }

  setState(s, extra) {
    const p = this.phys;
    [p.x, p.z, p.heading, p.vx, p.vz, p.yawRate, p.steer, p.drift] = s;
    this.offroad = !!s[8];
    if (extra) {
      [this.boostT, this.boostP, this.nitro, this.driftCharge] = extra;
      const c = extra[4] || [];
      for (let i = 0; i < this.cool.length; i++) this.cool[i] = c[i] || 0;
    }
    this.proj.index = -1;
    this.track.project(p.x, p.z, -1, this.proj);
    const fx = Math.sin(p.heading), fz = Math.cos(p.heading);
    p.forwardSpeed = p.vx * fx + p.vz * fz;
    p.lateralSpeed = p.vx * fz - p.vz * fx;
  }

  get boosting() { return this.boostT > 0; }
}

/** Car-vs-car contact: each car is two circles; equal-mass impulse along the contact normal. */
export function collideCars(a, b) {
  const pa = a.phys, pb = b.phys;
  const dx0 = pa.x - pb.x, dz0 = pa.z - pb.z;
  if (dx0 * dx0 + dz0 * dz0 > 49) return 0;
  const ra = pa.spec.circleRadius, rb = pb.spec.circleRadius;
  const fa = [Math.sin(pa.heading), Math.cos(pa.heading)], fb = [Math.sin(pb.heading), Math.cos(pb.heading)];
  let impact = 0;
  for (const oa of [pa.spec.circleOffset, -pa.spec.circleOffset]) {
    for (const ob of [pb.spec.circleOffset, -pb.spec.circleOffset]) {
      const ax = pa.x + fa[0] * oa, az = pa.z + fa[1] * oa;
      const bx = pb.x + fb[0] * ob, bz = pb.z + fb[1] * ob;
      const dx = ax - bx, dz = az - bz;
      const d = Math.hypot(dx, dz), min = ra + rb;
      if (d >= min || d < 1e-5) continue;
      const nx = dx / d, nz = dz / d, pen = (min - d) / 2;
      pa.x += nx * pen; pa.z += nz * pen;
      pb.x -= nx * pen; pb.z -= nz * pen;
      const vrel = (pa.vx - pb.vx) * nx + (pa.vz - pb.vz) * nz;
      if (vrel < 0) {
        pa.hitNx = -nx; pa.hitNz = -nz; pb.hitNx = nx; pb.hitNz = nz;
        const j = (-(1 + 0.3) * vrel) / 2;
        pa.vx += nx * j; pa.vz += nz * j;
        pb.vx -= nx * j; pb.vz -= nz * j;
        impact = Math.max(impact, -vrel);
      }
    }
  }
  return impact;
}

export const ZERO_INPUT = Object.freeze({ throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false });

/** Wire format: [seq, throttle, brake, steer, handbrake, nitro]. Everything is clamped server-side. */
export function encodeInput(seq, i) {
  return [seq, i.throttle ? 1 : 0, i.brake ? 1 : 0, Math.round(clamp(i.steer, -1, 1) * 100) / 100, i.handbrake ? 1 : 0, i.nitro ? 1 : 0];
}
export function decodeInput(a) {
  if (!Array.isArray(a) || (a.length !== 5 && a.length !== 6)) return null;
  const [seq, t, b, s, h, n] = a;
  if (!Number.isInteger(seq) || seq < 0) return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    seq,
    input: { throttle: clamp(num(t), 0, 1), brake: clamp(num(b), 0, 1), steer: clamp(num(s), -1, 1), handbrake: !!h, nitro: !!n },
  };
}

/** Progress / anti-shortcut bookkeeping (server authoritative online, local offline). */
export class RaceProgress {
  constructor(track, laps, startDist) {
    this.track = track;
    this.laps = laps;            // Infinity for practice
    this.dist = startDist;       // unwrapped distance from the start line (negative on the grid)
    this.lastS = null;
    this.lapsDone = 0;
    this.cp = 0;                 // checkpoints passed in the current lap (in order)
    this.lapStart = 0;
    this.lapTimes = [];
    this.splits = [];            // checkpoint times within the current lap
    this.lastSplits = [];        // splits of the lap just completed
    this.best = null;
    this.finished = false;
    this.finishTime = null;
  }

  /** Feed the projected track position; returns 'finish' | 'lap' | 'cp' | null. */
  update(s, raceTime) {
    const L = this.track.length;
    if (this.lastS == null) { this.lastS = s; return null; }
    let d = s - this.lastS;
    if (d > L / 2) d -= L; else if (d < -L / 2) d += L;
    // a car cannot legitimately move more than ~10 m along the track in one tick (~300 m/s)
    if (Math.abs(d) > 10) d = 0;
    this.lastS = s;
    this.dist += d;
    const K = NET.CHECKPOINTS;
    const lapDist = this.dist - this.lapsDone * L;
    let ev = null;
    // checkpoints 1..K-1 must be crossed in order inside the lap
    while (this.cp < K - 1 && lapDist >= ((this.cp + 1) * L) / K) {
      this.cp++;
      this.splits.push(raceTime - this.lapStart);
      ev = 'cp';
    }
    if (lapDist >= L && this.cp >= K - 1) {
      this.lapsDone++;
      this.cp = 0;
      const lt = raceTime - this.lapStart;
      this.lapStart = raceTime;
      this.lapTimes.push(lt);
      this.lastSplits = this.splits;
      this.splits = [];
      if (this.best == null || lt < this.best) this.best = lt;
      if (this.lapsDone >= this.laps) {
        this.finished = true;
        this.finishTime = raceTime;
        return 'finish';
      }
      return 'lap';
    }
    return ev;
  }
}

/** Sanitise a display name: printable, no markup, 2-16 chars. */
export function cleanName(raw) {
  let s = typeof raw === 'string' ? raw : '';
  s = s.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f<>&"'`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
  if (s.length < 2 || isProfane(s)) return null; // rejected names fall back to a generated "RacerNNNN"
  return s;
}

// Minimal profanity filter for player-chosen names (the only user-generated text in the game;
// there is no chat). Matches through common letter swaps (sh1t, f.u.c.k, a$$) and repeats.
// Substrings that are never part of an innocent name...
const BAD_ANYWHERE = ['fuck', 'shit', 'cunt', 'bitch', 'nigg', 'whore', 'slut', 'pussy', 'penis', 'vagina', 'rapist', 'nazi',
  'hitler', 'porn', 'wank', 'twat', 'bollock', 'motherf', 'retard', 'tranny', 'dildo', 'jizz', 'faggot', 'asshole'];
// ...and short words that are only bad on their own ("Dickens", "Cucumber", "Grapes" stay allowed).
const BAD_WORD = ['ass', 'arse', 'fag', 'sex', 'tits', 'boob', 'boobs', 'nig', 'niga', 'nigga', 'hoe', 'piss', 'kys', 'kkk',
  'cum', 'rape', 'cock', 'dick', 'dik', 'fuk', 'fck', 'stfu', 'gtfo'];
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '!': 'i', '|': 'l', '+': 't' };
const squash = (t) => t.replace(/[^a-z]/g, '').replace(/(.)\1+/g, '$1');
const BAD_SQUASHED = BAD_ANYWHERE.filter((w) => squash(w) === w); // repeat-collapse only where it can't shorten the word
export function isProfane(name) {
  const lower = String(name).toLowerCase().replace(/[0-9@$!|+]/g, (c) => LEET[c] || c);
  const raw = lower.replace(/[^a-z]/g, '');   // "f.u.c.k" -> "fuck"
  const sq = squash(lower);                    // "fuuuck" -> "fuck"
  if (BAD_ANYWHERE.some((w) => raw.includes(w)) || BAD_SQUASHED.some((w) => sq.includes(w))) return true;
  const words = lower.split(/[^a-z]+/).filter(Boolean);
  return words.some((w) => BAD_WORD.includes(w) || BAD_WORD.includes(squash(w)));
}

/** Reward table shared by offline modes and the server (server values are the official ones online). */
export function raceRewards({ rank, players, finished, laps, bestOfRace, mode }) {
  if (mode === 'practice') return { coins: 0, xp: 10 * Math.min(laps, 10) };
  if (!finished) return { coins: 10, xp: 20 };
  let coins = 40 + 15 * laps;
  if (mode === 'online') {
    const table = [150, 110, 85, 70, 60, 50, 45, 40];
    coins = Math.round(table[Math.min(7, rank - 1)] * (0.6 + 0.4 * Math.min(players, 8) / 8) + 10 * laps);
    if (bestOfRace) coins += 25;
  }
  const xp = 50 + 20 * laps + (mode === 'online' ? Math.max(0, (players - rank) * 15) : 0);
  return { coins, xp };
}
