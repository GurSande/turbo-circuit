// Offline race modes on the shared 30 Hz simulation (same rules as online):
//  - timetrial: N laps against your personal best, checkpoint splits, ghost of your best lap
//  - practice:  free driving, unlimited laps, lap timer and splits, optional power-ups
import * as THREE from 'three';
import { NET, SimCar, RaceProgress, gridFrame, gridBack, ZERO_INPUT, raceRewards } from './sim.js';
import { angleDiff, clamp } from './physics.js';
import { CarModel, carType } from './car.js';

const GHOST_KEY = 'tc-ghost-v1';
// one ghost per track (Turbo Circuit keeps the pre-1.1 key so existing ghosts survive)
const ghostKey = (track) => (track === 'circuit' ? GHOST_KEY : `${GHOST_KEY}:${track}`);
const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full / blocked */ } };

/** Semi-transparent copy of a car used as the time-trial ghost. */
function makeGhost(carTypeId, color) {
  const m = new CarModel(carTypeId, color);
  m.root.traverse((o) => {
    if (!o.isMesh && !o.isSprite) return;
    o.castShadow = false;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const cl = mats.map((mt) => {
      const c = mt.clone();
      c.transparent = true;
      c.opacity = o.isSprite ? 0.15 : 0.32;
      c.depthWrite = false;
      return c;
    });
    o.material = Array.isArray(o.material) ? cl : cl[0];
  });
  return m;
}

export class LocalRace {
  constructor(game) {
    this.game = game;
    this.ui = game.ui;
    this.active = false;
    this.rp = {
      x: 0, z: 0, heading: 0, steer: 0, wheelSpin: 0, rearSpin: 0, latAccel: 0, longAccel: 0, braking: false,
      reversing: false, forwardSpeed: 0, vx: 0, vz: 0, slip: 0, yawRate: 0, drift: 0, boostVis: 0,
      get speed() { return Math.hypot(this.vx, this.vz); },
    };
    this.ghost = null;
  }

  // ------------------------------------------------------------ lifecycle
  start(mode, { laps = 3, powerups = false } = {}) {
    const g = this.game, s = g.settings;
    this.stop();
    this.active = true;
    this.mode = mode;
    this.laps = mode === 'practice' ? Infinity : laps;
    this.powerups = mode === 'timetrial' ? false : !!powerups;
    this.sim = new SimCar(g.track, s.carType, { powerups: this.powerups });
    this.sim.place(gridFrame(g.track, 0));
    this.progress = new RaceProgress(g.track, this.laps, -gridBack(0));
    this.prevState = this.sim.getState();
    this.t = 0;
    this.acc = 0;
    this.countdown = mode === 'practice' ? 1.2 : 3.6;
    this.cdShown = null;
    this.phase = 'countdown';
    this.finishShown = false;
    this.stats = { topSpeed: 0, driftTicks: 0, collisions: 0, hitCool: 0 };
    this.wrongT = 0;
    // time-trial / practice reference: best lap splits + ghost
    const ref = g.rec().tt.bestLap || null;
    this.refSplits = ref ? ref.splits : null;
    this.refLap = ref ? ref.time : null;
    this.sessionBest = null;
    this.lapSamples = [];
    this.ghostData = mode === 'timetrial' ? load(ghostKey(g.track.id)) : null;
    if (this.ghostData && this.ghostData.samples && this.ghostData.samples.length > 10) {
      this.ghost = makeGhost(this.ghostData.car, 0xbfe6ff);
      this.ghost.root.visible = false;
      g.scene.add(this.ghost.root);
    }
    g.fx.clear();
    g.rig.setMode(s.camera || 0);
    g.rig.snap();
    g.track.setStartLights(0);
    g.controls.clear();
    g.pickups.setEnabled(this.powerups);
    this.ui.setRaceMode(mode, this.powerups);
    this.ui.showScreen(null);
    this.ui.setHud(true);
    this.ui.setTouch(g.isTouch);
    this.ui.wrongWay(false);
    g.audio.unlock();
    g.audio.resume();
    g.audio.setTheme('race');
  }

  stop() {
    // practice: claim XP for completed laps when leaving (server checks the claim)
    if (this.active && this.mode === 'practice' && this.progress && this.progress.lapsDone > 0) {
      this.game.account.claimOffline({ mode: 'practice', laps: Math.min(50, this.progress.lapsDone), time: this.progress.lapStart });
    }
    if (this.ghost) { this.ghost.dispose(); this.ghost = null; }
    this.active = false;
    clearTimeout(this._finT);
  }

  restart() { this.start(this.mode, { laps: this.laps === Infinity ? 3 : this.laps, powerups: this.powerups }); }

  respawn() {
    if (this.phase !== 'racing') return;
    const f = this.game.track.frameAt(this.sim.proj.s, 0);
    this.sim.place(f);
    this.prevState = this.sim.getState();
    this.game.fx.forget('me');
    this.game.rig.snap();
    this.ui.toast('RESET');
  }

  // ------------------------------------------------------------ per frame
  _autoInput() {
    const p = this.sim.phys, g = this.game;
    const f = g.track.frameAt(this.sim.proj.s + 16, 0);
    const d = angleDiff(Math.atan2(f.x - p.x, f.z - p.z), p.heading);
    return { throttle: p.forwardSpeed < 15 ? 0.6 : 0, brake: p.forwardSpeed > 24 ? 0.6 : 0, steer: clamp(d * 2.2, -1, 1), handbrake: false, nitro: false };
  }

  update(dt) {
    const g = this.game, sim = this.sim, ui = this.ui;
    // countdown
    if (this.phase === 'countdown') {
      this.countdown -= dt;
      const n = Math.ceil(this.countdown);
      if (this.mode !== 'practice' && n <= 3 && n >= 1 && n !== this.cdShown) {
        this.cdShown = n;
        ui.countdown(String(n));
        g.track.setStartLights(n === 3 ? 2 : n === 2 ? 4 : 5);
        g.audio.countdown(n);
      }
      if (this.countdown <= 0) {
        this.phase = 'racing';
        ui.countdown('GO!');
        g.track.setStartLights(5, true);
        g.audio.countdown(0);
        this.greenT = 2.5;
      }
    } else if (this.greenT > 0 && (this.greenT -= dt) <= 0) g.track.setStartLights(0);

    const live = this.phase === 'racing' || this.phase === 'finished';
    let input = ZERO_INPUT;
    if (live) {
      this.acc += g.rawDt || dt;
      let n = 0;
      while (this.acc >= NET.DT && n < 8) {
        input = this.phase === 'finished' ? this._autoInput() : g.controls.read();
        this.prevState = sim.getState();
        sim.tick(input);
        this._afterTick();
        this.acc -= NET.DT;
        n++;
      }
      if (n === 8) this.acc = 0;
      if (n === 0) input = this.phase === 'finished' ? ZERO_INPUT : g.controls.read();
    }
    this.input = input;

    // render state: interpolate between the last two ticks
    const rp = this.rp, a = this.prevState, b = sim.getState();
    const u = live ? Math.min(1, this.acc / NET.DT) : 1;
    rp.x = a[0] + (b[0] - a[0]) * u;
    rp.z = a[1] + (b[1] - a[1]) * u;
    rp.heading = a[2] + angleDiff(b[2], a[2]) * u;
    const p = sim.phys;
    rp.vx = p.vx; rp.vz = p.vz; rp.steer = p.steer; rp.forwardSpeed = p.forwardSpeed; rp.slip = p.slip;
    rp.latAccel = p.latAccel; rp.longAccel = p.longAccel; rp.braking = p.braking; rp.reversing = p.reversing;
    rp.wheelSpin = p.wheelSpin; rp.rearSpin = p.rearSpin; rp.yawRate = p.yawRate; rp.drift = p.drift;
    rp.boostVis += ((sim.boosting ? sim.boostP : 0) - rp.boostVis) * (1 - Math.exp(-8 * dt));
    g.car.setBoost(rp.boostVis);
    g.pickups.syncCooldowns(sim.cool);
    if (sim.impact > 2) { g.audio.impact(sim.impact); g.rig.addShake(sim.impact / 14); }
    rp.impactFx = sim.impact; rp.hitNx = p.hitNx; rp.hitNz = p.hitNz; rp.offroadFx = sim.offroad;
    sim.impact = 0;

    this._updateGhost();

    // HUD
    const pr = this.progress;
    const raceTime = this.phase === 'finished' ? pr.finishTime : this.phase === 'countdown' ? 0 : this.t;
    const gear = g._gear(input, rp, this.phase === 'countdown');
    ui.updateHUD({
      speedKmh: Math.abs(rp.forwardSpeed) * 3.6, gear: gear.gear, rpm: gear.rpm,
      lap: this.laps === Infinity ? pr.lapsDone + 1 : Math.min(this.laps, pr.lapsDone + 1), laps: this.laps === Infinity ? '∞' : this.laps,
      pos: 1, cars: 1, time: raceTime, lapTime: this.phase === 'finished' ? pr.lapTimes.at(-1) : raceTime - pr.lapStart,
      best: this.sessionBest,
    });
    ui.updatePower({ enabled: this.powerups, nitro: sim.nitro, boost: sim.boosting ? sim.boostT / 75 : 0, drift: sim.driftCharge / 45 });
    ui.drawMinimap(rp.x, rp.z, rp.heading, this.ghost && this.ghost.root.visible ? [{ x: this.ghost.root.position.x, z: this.ghost.root.position.z, color: '#9fd8ff' }] : null);
    if (this.phase === 'racing') {
      const dot = Math.sin(p.heading) * sim.proj.tx + Math.cos(p.heading) * sim.proj.tz;
      this.wrongT = dot < -0.3 && p.speed > 4 ? this.wrongT + dt : 0;
      ui.wrongWay(this.wrongT > 0.8);
    }
    return {
      rp, input, idle: this.phase === 'countdown', offroad: sim.offroad,
      view: this.phase === 'finished' && this.finishShown ? 'finish' : 'race',
    };
  }

  _afterTick() {
    const sim = this.sim, g = this.game, pr = this.progress, st = this.stats;
    if (this.phase === 'racing') this.t += NET.DT;
    const p = sim.phys, v = Math.hypot(p.vx, p.vz);
    if (sim.events & 1) { g.audio.nitroFire(); this.ui.toast('NITRO!', 900); }
    if (sim.events & 2) g.audio.boostPad();
    if (sim.events & 4) { g.audio.driftBoost(); this.ui.toast('DRIFT BOOST', 900); }
    if (sim.events & 8) g.audio.pickup();
    if (this.phase !== 'racing') return;
    if (v > st.topSpeed) st.topSpeed = v;
    if (p.drift > 0.5 && v > 10) st.driftTicks++;
    if (st.hitCool > 0) st.hitCool--;
    else if (sim.impact > 4) { st.collisions++; st.hitCool = 15; }
    // ghost recording (every 2nd tick = 15 Hz) relative to the lap start
    if (this.lapSamples.length < 4000 && Math.round(this.t * NET.TICK_RATE) % 2 === 0) {
      this.lapSamples.push(Math.round((this.t - pr.lapStart) * 1000) / 1000, Math.round(p.x * 100) / 100, Math.round(p.z * 100) / 100, Math.round(p.heading * 1000) / 1000);
    }
    const ev = pr.update(sim.proj.s, this.t);
    if (ev === 'cp') this._split();
    if (ev === 'lap' || ev === 'finish') this._lap();
    if (ev === 'finish') this._finish();
  }

  _split() {
    const pr = this.progress;
    const i = pr.splits.length - 1;
    const t = pr.splits[i];
    const ref = this.refSplits && this.refSplits[i];
    this.ui.split(i + 1, t, ref != null ? t - ref : null);
  }

  _lap() {
    const pr = this.progress, g = this.game, s = g.settings;
    const lt = pr.lapTimes.at(-1);
    const prevBest = this.refLap;
    const pb = prevBest == null || lt < prevBest;
    if (this.sessionBest == null || lt < this.sessionBest) this.sessionBest = lt;
    if (pb && this.mode !== 'practice' || (pb && this.mode === 'practice' && !this.powerups)) {
      // personal best lap (no power-ups) -> new reference splits + ghost
      this.game.rec().tt.bestLap = { time: lt, splits: pr.lastSplits.slice(), car: s.carType };
      this.refSplits = pr.lastSplits.slice();
      this.refLap = lt;
      if (this.lapSamples.length > 40) save(ghostKey(this.game.track.id), { car: s.carType, time: lt, samples: this.lapSamples });
      g.save();
    }
    this.lapSamples = [];
    if (pr.finished) return;
    const delta = prevBest != null ? ` (${lt - prevBest <= 0 ? '-' : '+'}${Math.abs(lt - prevBest).toFixed(2)})` : '';
    if (pb && prevBest != null) this.ui.toast(`BEST LAP ${lt.toFixed(2)}`, 2000);
    else if (this.laps === Infinity) this.ui.toast(`LAP ${lt.toFixed(2)}${delta}`, 2000);
    else this.ui.toast(pr.lapsDone === this.laps - 1 ? 'FINAL LAP' : `LAP ${pr.lapsDone + 1}`);
    // restart the ghost with the new lap
    this.ghostT0 = this.t;
  }

  _finish() {
    const g = this.game, s = g.settings, pr = this.progress;
    this.phase = 'finished';
    this.ui.wrongWay(false);
    this.ui.setTouch(false);
    const total = pr.finishTime;
    // local time-trial leaderboard (top 5 per lap count)
    const tt = g.rec().tt; // per-track leaderboard
    const board = (tt[this.laps] = tt[this.laps] || []);
    const prevBest = board.length ? board[0].time : null;
    const entry = { time: total, best: pr.best, car: s.carType, date: new Date().toISOString().slice(0, 10) };
    board.push(entry);
    board.sort((a, b) => a.time - b.time);
    board.splice(5);
    const record = prevBest == null || total < prevBest;
    const place = board.indexOf(entry) + 1 || null;
    // rewards come from the server (plausibility-checked and capped per day for offline play)
    const rewards = { coins: '…', xp: '…' };
    const claim = g.account.claimOffline({ mode: 'timetrial', laps: this.laps, time: total, track: g.track.id });
    g.save();
    this.ui.toast('FINISH!', 2000);
    g.audio.victory(record);
    g.ads.raceFinished();
    if (record && prevBest != null) g.platform.happytime(); // a real personal best, not the first-ever run
    g.audio.setTheme('menu');
    const st = this.stats;
    const stats = {
      topSpeed: Math.round(st.topSpeed * 3.6), avgSpeed: Math.round(((this.laps * g.track.length) / total) * 3.6),
      lapTimes: pr.lapTimes, best: pr.best, driftSeconds: Math.round((st.driftTicks / NET.TICK_RATE) * 10) / 10,
      collisions: st.collisions, nitro: this.sim.stats.nitro, pads: this.sim.stats.pads, driftBoosts: this.sim.stats.driftBoosts,
    };
    this._finT = setTimeout(() => {
      if (!this.active || this.phase !== 'finished') return;
      this.finishShown = true;
      this.ui.setHud(false);
      this.ui.showResults({
        mode: 'timetrial', title: record ? 'NEW RECORD!' : 'TIME TRIAL COMPLETE',
        sub: `${this.laps} lap${this.laps > 1 ? 's' : ''} · ${g.track.def.name} · ${g.car.type.name}`,
        place: place ? `#${place}` : '—', placeLabel: 'Leaderboard', time: total, stats, rewards, record,
        rows: board.map((b, i) => ({ rank: i + 1, name: `${b.date} · ${carType(b.car).name}`, time: b.time, best: b.best, me: b === entry })),
        primary: 'PLAY AGAIN', secondary: 'MAIN MENU',
      });
      g.updateResultBonus();
      claim.then((r) => {
        if (r.ok) this.ui.setRewards({ coins: r.coins, xp: r.xp }, r.capped ? 'Daily offline coin limit reached' : '');
        else this.ui.setRewards({ coins: 0, xp: 0 }, r.queued ? 'Offline: rewards will be claimed when you reconnect' : r.error);
      });
    }, 2200);
  }

  _updateGhost() {
    const gh = this.ghost, d = this.ghostData;
    if (!gh || this.phase !== 'racing') { if (gh) gh.root.visible = false; return; }
    const lapT = this.t - this.progress.lapStart;
    const S = d.samples;
    // samples: [t, x, z, h, t, x, z, h, ...]
    let i = this._gi || 0;
    if (i * 4 >= S.length || S[i * 4] > lapT) i = 0;
    while ((i + 1) * 4 < S.length && S[(i + 1) * 4] <= lapT) i++;
    this._gi = i;
    const j = Math.min(i + 1, S.length / 4 - 1);
    const t0 = S[i * 4], t1 = S[j * 4];
    if (lapT > S[S.length - 4] + 0.5) { gh.root.visible = false; return; }
    const u = t1 > t0 ? clamp((lapT - t0) / (t1 - t0), 0, 1) : 0;
    gh.root.visible = true;
    gh.root.position.set(S[i * 4 + 1] + (S[j * 4 + 1] - S[i * 4 + 1]) * u, 0, S[i * 4 + 2] + (S[j * 4 + 2] - S[i * 4 + 2]) * u);
    gh.root.rotation.y = S[i * 4 + 3] + angleDiff(S[j * 4 + 3], S[i * 4 + 3]) * u;
  }
}

export { THREE };
