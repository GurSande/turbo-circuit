// Rooms, matchmaking and the authoritative race simulation.
// Clients only ever send INPUTS. Positions, laps, checkpoints, finish order and times are
// all computed here from those inputs with the same physics code the browser uses.
import crypto from 'node:crypto';
import {
  NET, SimCar, collideCars, gridFrame, gridBack, decodeInput, RaceProgress, cleanName,
  CAR_IDS, PLAYER_COLORS, LAP_OPTIONS, ZERO_INPUT, raceRewards,
} from '../../src/sim.js';
import { STARTER_CARS, DEFAULT_LOOK } from '../../src/catalog.js';
import {
  lookFor, publicProfile, buyCar, buyItem, setLoadout, selectCar, claimDaily, creditRace, claimOffline, adOffer, adClaim,
} from './economy.js';
import { verifyCgToken } from './cgauth.js';
import { Track } from '../../src/track.js';
import { TRACK_IDS, DEFAULT_TRACK } from '../../src/tracks.js';

const validTrack = (id) => (TRACK_IDS.includes(id) ? id : null);

const env = (k, d) => (process.env[k] != null && process.env[k] !== '' ? Number(process.env[k]) : d);
export const CFG = {
  MM_WAIT_MS: env('MM_WAIT_MS', 20000),         // public lobby: wait this long for more players once 2 are in
  MM_READY_MS: env('MM_READY_MS', 3000),        // ...or this long once everyone has pressed READY
  PUBLIC_LAPS: env('PUBLIC_LAPS', 3),
  FINISH_TIMEOUT_MS: env('FINISH_TIMEOUT_MS', 30000),
  RESULTS_MS: env('RESULTS_MS', 12000),
  RECONNECT_GRACE_MS: env('RECONNECT_GRACE_MS', 30000),
  MAX_ROOMS: env('MAX_ROOMS', 60),               // 480 racers on one shared vCPU: see DEPLOY.md before raising
  MAX_LAP_SECONDS: env('MAX_LAP_SECONDS', 150),
  AD_BREAK_MAX_MS: 150000,                       // an ad break flag expires after this (client crashed mid-ad)
  EVENTS_PER_SEC: env('EVENTS_PER_SEC', 40),    // non-input socket events per second before a client is cut off
  INPUT_QUEUE_MAX: 8,
  RESPAWN_COOLDOWN_MS: 3000,
};
const BRAKE_INPUT = Object.freeze({ throttle: 0, brake: 0.5, steer: 0, handbrake: false });
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rid = (n) => crypto.randomBytes(n * 2).toString('base64url').replace(/[-_]/g, '').slice(0, n);
const r3 = (v) => Math.round(v * 1000) / 1000;
const r4 = (v) => Math.round(v * 10000) / 10000;

class Player {
  constructor(data, account) {
    this.id = rid(8);
    this.token = rid(32);
    this.account = account; // persistent profile (coins, owned cars/items, looks)
    this.setProfile(data);
    this.socket = null;
    this.room = null;
    this.connected = false;
    this.disconnectedAt = 0;
    this.ready = false;
    this.colorIdx = 0;
    this.slot = 0;
    this.resetNet();
    this.violations = 0;
    this.ops = [];
  }

  resetNet() {
    this.queue = [];
    this.lastInput = ZERO_INPUT;
    this.ack = -1;
    this.starved = 0;
    this.inWindow = 0;
    this.inWindowStart = 0;
    this.floodStrikes = 0;
    this.respawnAt = 0;
  }

  /** Name from the client; car + look only from what the account actually owns. */
  setProfile(p = {}) {
    const cg = this.account && this.account.cg;
    this.name = (cg && cleanName(cg.username)) || cleanName(p.name) || this.name || `Racer${Math.floor(1000 + Math.random() * 9000)}`;
    const acc = this.account;
    const want = CAR_IDS.includes(p.carType) ? p.carType : null;
    if (acc) {
      this.carType = want && acc.cars.includes(want) ? want : acc.selected;
      this.look = lookFor(acc, this.carType);
    } else {
      this.carType = STARTER_CARS[0];
      this.look = { ...DEFAULT_LOOK };
    }
  }

  public() {
    return {
      id: this.id, name: this.name, carType: this.carType, look: this.look,
      color: PLAYER_COLORS[this.colorIdx], ready: this.ready, connected: this.connected, slot: this.slot,
    };
  }

  inAdBreak(now) { return !!this.adBreakAt && now - this.adBreakAt < CFG.AD_BREAK_MAX_MS; }

  /** Simple sliding-window limit for lobby actions (join/leave/ready/profile...). */
  allowOp(now, max = 15, windowMs = 10000) {
    this.ops = this.ops.filter((t) => now - t < windowMs);
    if (this.ops.length >= max) return false;
    this.ops.push(now);
    return true;
  }
}

class Room {
  constructor(mgr, { isPrivate, laps, powerups = true, track = DEFAULT_TRACK }) {
    this.trackId = validTrack(track) || DEFAULT_TRACK;
    this.mgr = mgr;
    this.code = mgr.newCode();
    this.isPrivate = isPrivate;
    this.laps = laps;
    this.powerups = powerups;
    this.players = new Map();
    this.hostId = null;
    this.state = 'lobby';
    this.mmDeadline = null;
    this.startAt = 0;
    this.cars = new Map();
    this.results = [];
    this.finishDeadline = 0;
    this.resultsUntil = 0;
    this.tickNo = 0;
    this.createdAt = Date.now();
  }

  get ch() { return `room:${this.code}`; }
  /** Gameplay geometry of this room's track (shared, built once per server). */
  get track() { return this.mgr.trackFor(this.trackId); }
  emit(ev, data) { this.mgr.io.to(this.ch).emit(ev, data); }
  connected() { return [...this.players.values()].filter((p) => p.connected); }

  info() {
    return {
      code: this.code, isPrivate: this.isPrivate, state: this.state, hostId: this.hostId, laps: this.laps, track: this.trackId,
      players: [...this.players.values()].sort((a, b) => a.slot - b.slot).map((p) => p.public()),
      mmDeadline: this.mmDeadline, startAt: this.startAt, resultsUntil: this.resultsUntil, powerups: this.powerups,
      again: [...this.players.values()].filter((p) => p.again != null).map((p) => [p.id, p.again]),
      results: this.results, serverNow: Date.now(), max: NET.MAX_PLAYERS, min: NET.MIN_PLAYERS,
    };
  }

  broadcast() { this.emit('room', this.info()); }
  notice(text, except) {
    if (except && except.socket) except.socket.to(this.ch).emit('notice', { text });
    else this.emit('notice', { text });
  }

  canJoin() { return this.state === 'lobby' && this.players.size < NET.MAX_PLAYERS; }
  /** Public rooms for matchmaking: also skip rooms whose countdown is about to fire. */
  canMatch(now) { return !this.isPrivate && this.canJoin() && !(this.mmDeadline && this.mmDeadline - now < 1500); }

  add(player) {
    const used = new Set([...this.players.values()].map((p) => p.colorIdx));
    player.colorIdx = [...Array(PLAYER_COLORS.length).keys()].find((i) => !used.has(i)) ?? 0;
    player.slot = this.players.size;
    player.ready = false;
    player.room = this;
    player.resetNet();
    this.players.set(player.id, player);
    if (!this.hostId) this.hostId = player.id;
    if (player.socket) player.socket.join(this.ch);
    this.notice(`${player.name} joined`, player);
    this.broadcast();
  }

  remove(player, reason = 'left') {
    if (!this.players.has(player.id)) return;
    this.players.delete(player.id);
    player.room = null;
    player.ready = false;
    if (player.socket) player.socket.leave(this.ch);
    const car = this.cars.get(player.id);
    if (car && !car.progress.finished) this.cars.delete(player.id);
    if (this.hostId === player.id) this.hostId = this.players.size ? [...this.players.values()][0].id : null;
    // re-pack slots / colours only while in the lobby (cars keep their grid slot mid-race)
    if (this.state === 'lobby') [...this.players.values()].sort((a, b) => a.slot - b.slot).forEach((p, i) => { p.slot = i; });
    if (!this.players.size) { this.mgr.deleteRoom(this); return; }
    this.notice(`${player.name} ${reason}`);
    this.broadcast();
    if (this.state === 'racing') this.checkRaceEnd(Date.now());
  }

  // ---------------------------------------------------------------- lobby / matchmaking
  updateLobby(now) {
    if (this.isPrivate) return;
    // players watching an ad don't count towards starting (or "everyone is ready")
    const conn = this.connected().filter((p) => !p.inAdBreak(now));
    const prev = this.mmDeadline;
    if (conn.length >= NET.MIN_PLAYERS) {
      if (!this.mmDeadline) this.mmDeadline = now + CFG.MM_WAIT_MS;
      if (conn.every((p) => p.ready)) this.mmDeadline = Math.min(this.mmDeadline, now + CFG.MM_READY_MS);
      if (conn.length >= NET.MAX_PLAYERS || now >= this.mmDeadline) { this.startCountdown(now); return; }
    } else {
      this.mmDeadline = null;
    }
    if (prev !== this.mmDeadline) this.broadcast();
  }

  hostStart(player, now) {
    if (!this.isPrivate || this.state !== 'lobby' || player.id !== this.hostId) return 'Only the host can start';
    const conn = this.connected();
    if (conn.length < NET.MIN_PLAYERS) return `Need at least ${NET.MIN_PLAYERS} players`;
    if (!conn.every((p) => p.ready || p.id === this.hostId)) return 'Waiting for everyone to be ready';
    this.startCountdown(now);
    return null;
  }

  startCountdown(now) {
    // drop anyone who is not connected right now; they can't take a grid slot
    for (const p of [...this.players.values()]) if (!p.connected) this.remove(p, 'timed out');
    // never start a race underneath someone who is watching an ad: in a public room they are
    // taken out of this race (their client re-queues after the ad); private rooms can't get here
    // because the host start needs everyone ready, and players in an ad break aren't.
    for (const p of [...this.players.values()]) if (p.inAdBreak(now)) this.remove(p, 'is taking a break');
    if (!this.players.size) return;
    this.state = 'countdown';
    this.mmDeadline = null;
    this.startAt = now + NET.COUNTDOWN_MS;
    this.results = [];
    this.finishDeadline = 0;
    this.finishedCount = 0;
    this.cars.clear();
    const order = [...this.players.values()].sort((a, b) => a.slot - b.slot);
    order.forEach((p, k) => {
      const sim = new SimCar(this.track, p.carType, { powerups: this.powerups });
      sim.place(gridFrame(this.track, k));
      const progress = new RaceProgress(this.track, this.laps, -gridBack(k));
      this.cars.set(p.id, {
        sim, progress, input: ZERO_INPUT, rank: k + 1, name: p.name, carType: p.carType, look: p.look, color: PLAYER_COLORS[p.colorIdx],
        account: p.account,
        stats: { topSpeed: 0, driftTicks: 0, collisions: 0, hitCool: 0 },
      });
      p.resetNet();
    });
    console.log(`[room ${this.code}] countdown with ${order.length} players`);
    this.broadcast();
  }

  // ---------------------------------------------------------------- race
  input(player, raw, now) {
    const d = decodeInput(raw);
    if (!d) { player.violations++; return; }
    // flood detection: a real client sends TICK_RATE inputs per second
    if (now - player.inWindowStart >= 1000) {
      if (player.inWindow > NET.TICK_RATE * 1.6) player.floodStrikes++;
      else player.floodStrikes = Math.max(0, player.floodStrikes - 1);
      player.inWindow = 0;
      player.inWindowStart = now;
      if (player.floodStrikes >= 3) { player.violations++; player.floodStrikes = 0; }
    }
    player.inWindow++;
    if (this.state !== 'racing') { player.ack = Math.max(player.ack, d.seq); return; }
    if (d.seq <= player.ack) return; // replayed / duplicate
    const q = player.queue;
    if (q.length && d.seq <= q[q.length - 1].seq) return;
    q.push(d);
    // a client cannot buy extra simulation time: we consume one input per tick and cap the backlog
    while (q.length > CFG.INPUT_QUEUE_MAX) q.shift();
  }

  respawn(player, now) {
    const car = this.cars.get(player.id);
    if (this.state !== 'racing' || !car || car.progress.finished || now < player.respawnAt) return;
    player.respawnAt = now + CFG.RESPAWN_COOLDOWN_MS;
    car.sim.place(this.track.frameAt(car.sim.proj.s, 0));
  }

  simulate(now) {
    const raceTime = (now - this.startAt) / 1000;
    const cars = [...this.cars.entries()];
    for (const [id, car] of cars) {
      const p = this.players.get(id);
      let input = ZERO_INPUT;
      if (car.progress.finished) input = BRAKE_INPUT;
      else if (p && p.connected) {
        const next = p.queue.shift();
        if (next) { input = next.input; p.lastInput = next.input; p.ack = next.seq; p.starved = 0; }
        else { p.starved++; input = p.starved > 10 ? ZERO_INPUT : p.lastInput; } // stalled client coasts to a stop
      }
      car.input = input;
      car.sim.impact = 0;
      car.sim.preTick(input); // nitro activation (only with a collected charge)
    }
    const active = cars.filter(([, c]) => !c.progress.finished).map(([, c]) => c.sim);
    for (let s = 0; s < NET.SUBSTEPS; s++) {
      for (const [, car] of cars) car.sim.substep(car.input);
      for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) {
        const hit = collideCars(active[i], active[j]);
        if (hit) { active[i].impact = Math.max(active[i].impact, hit); active[j].impact = Math.max(active[j].impact, hit); }
      }
    }
    for (const [, car] of cars) car.sim.postTick(); // pickups, boost timers, drift boosts
    for (const [id, car] of cars) {
      if (car.progress.finished) continue;
      // race statistics (server-side, official)
      const st = car.stats, ph = car.sim.phys;
      const v = Math.hypot(ph.vx, ph.vz);
      if (v > st.topSpeed) st.topSpeed = v;
      if (ph.drift > 0.5 && v > 10) st.driftTicks++;
      if (st.hitCool > 0) st.hitCool--;
      else if (car.sim.impact > 4) { st.collisions++; st.hitCool = 15; }
      const ev = car.progress.update(car.sim.proj.s, raceTime);
      if (ev === 'lap' || ev === 'finish') {
        this.emit('lap', { id, lap: car.progress.lapsDone, time: car.progress.lapTimes.at(-1), best: car.progress.best });
      }
      if (ev === 'finish') {
        const rank = ++this.finishedCount;
        this.results.push({ id, name: car.name, carType: car.carType, color: car.color, rank, time: car.progress.finishTime, best: car.progress.best, finished: true });
        this.emit('finished', { id, rank, time: car.progress.finishTime });
        if (rank === 1) this.finishDeadline = now + CFG.FINISH_TIMEOUT_MS;
        console.log(`[room ${this.code}] ${car.name} finished P${rank} in ${car.progress.finishTime.toFixed(3)}s`);
      }
    }
    // live ranking: finishers by time, then everyone else by distance covered
    const order = cars.map(([id, c]) => ({ id, c })).sort((a, b) => {
      const fa = a.c.progress.finished, fb = b.c.progress.finished;
      if (fa && fb) return a.c.progress.finishTime - b.c.progress.finishTime;
      if (fa !== fb) return fa ? -1 : 1;
      return b.c.progress.dist - a.c.progress.dist;
    });
    order.forEach((o, i) => { o.c.rank = i + 1; });
    this.checkRaceEnd(now);
  }

  checkRaceEnd(now) {
    if (this.state !== 'racing') return;
    const all = [...this.cars.values()];
    const allDone = all.length > 0 && all.every((c) => c.progress.finished);
    const overtime = now - this.startAt > (this.laps * CFG.MAX_LAP_SECONDS + 30) * 1000; // nobody can stall a room forever
    if (allDone || overtime || (this.finishDeadline && now >= this.finishDeadline) || !this.connected().length) this.endRace(now);
  }

  endRace(now) {
    for (const [id, car] of this.cars) {
      if (car.progress.finished) continue;
      this.results.push({ id, name: car.name, carType: car.carType, color: car.color, rank: null, time: null, best: car.progress.best, dnf: true, dist: car.progress.dist });
    }
    this.results.sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || (b.dist ?? 0) - (a.dist ?? 0));
    // official statistics + rewards, computed here from the server simulation only
    const L = this.track.length;
    const raceBest = Math.min(...this.results.filter((r) => r.best != null).map((r) => r.best));
    const n = this.results.length;
    this.results.forEach((res, i) => {
      const car = this.cars.get(res.id);
      const st = car ? car.stats : null;
      res.place = i + 1; // final classification incl. DNFs
      res.stats = car ? {
        topSpeed: Math.round(st.topSpeed * 3.6), avgSpeed: res.time ? Math.round(((this.laps * L) / res.time) * 3.6) : null,
        lapTimes: car.progress.lapTimes.map((t) => Math.round(t * 1000) / 1000), best: car.progress.best,
        driftSeconds: Math.round((st.driftTicks / NET.TICK_RATE) * 10) / 10, collisions: st.collisions,
        nitro: car.sim.stats.nitro, pads: car.sim.stats.pads, driftBoosts: car.sim.stats.driftBoosts,
      } : null;
      res.bestOfRace = res.best != null && res.best === raceBest;
      res.rewards = raceRewards({ rank: res.place, players: n, finished: !res.dnf, laps: this.laps, bestOfRace: res.bestOfRace, mode: 'online' });
      // official payout straight into the persistent profile (the client only displays it)
      if (car && car.account) {
        creditRace(car.account, res);
        res.credited = true;
        this.mgr.store.mark();
      }
    });
    for (const p of this.players.values()) if (p.account) this.mgr.pushAccount(p);
    this.state = 'results';
    this.resultsUntil = now + CFG.RESULTS_MS;
    console.log(`[room ${this.code}] race over: ${this.results.map((x) => `${x.rank ?? 'DNF'}:${x.name}`).join(', ')}`);
    for (const p of this.players.values()) p.again = null;
    this.emit('results', { results: this.results, laps: this.laps, powerups: this.powerups });
    this.broadcast();
  }

  /** Results screen choice: Play Again (ready up) or Return to Lobby. Everyone chose -> lobby now. */
  again(player, ready) {
    if (this.state !== 'results') return 'The race is not over yet';
    player.again = !!ready;
    const conn = this.connected();
    if (conn.every((p) => p.again != null)) this.backToLobby();
    else this.broadcast();
    return null;
  }

  backToLobby() {
    this.state = 'lobby';
    this.cars.clear();
    this.results = [];
    this.resultsUntil = 0;
    for (const p of [...this.players.values()]) {
      if (!p.connected) { this.remove(p, 'timed out'); continue; }
      p.ready = !!p.again; // "Play Again" carries straight into the next race's ready state
      p.again = null;
      p.resetNet();
    }
    if (this.players.size) this.broadcast();
  }

  snapshot(now) {
    const c = [];
    for (const [id, car] of this.cars) {
      const p = car.sim.phys, pl = this.players.get(id);
      const flags = (p.braking ? 1 : 0) | (p.reversing ? 2 : 0) | (car.progress.finished ? 4 : 0) |
        (!pl || !pl.connected ? 8 : 0) | (car.sim.offroad ? 16 : 0) | (car.sim.boosting ? 32 : 0);
      c.push([
        id, r3(p.x), r3(p.z), r4(p.heading), r3(p.vx), r3(p.vz), r4(p.yawRate), r3(p.steer), r3(p.drift),
        car.sim.offroad ? 1 : 0, pl ? pl.ack : -1, flags, car.progress.lapsDone, car.rank, r3(p.slip),
        Math.round(car.sim.impact * 10) / 10,
        0,                                        // 16: (power-up state now goes only to its owner: 'mx')
        Math.round(car.progress.dist * 10) / 10,  // 17: distance covered (leaderboard gaps)
        car.progress.cp,                          // 18: checkpoints passed this lap
        car.sim.events,                           // 19: power-up events this tick (effects)
      ]);
    }
    return { t: now, k: this.tickNo, st: this.state, s0: this.startAt, c };
  }

  update(now) {
    this.tickNo++;
    if (this.state === 'lobby') { this.updateLobby(now); return; }
    if (this.state === 'countdown' && now >= this.startAt) {
      this.state = 'racing';
      this.broadcast();
    }
    if (this.state === 'racing') this.simulate(now);
    if (this.state === 'results' && now >= this.resultsUntil) { this.backToLobby(); return; }
    if (this.state !== 'lobby') {
      // each car's power-up state (pickup cooldowns, nitro, boost timers) is only needed by its
      // owner for prediction: send it to that player alone, just before the shared snapshot
      // (same socket, so it always arrives first). Saves ~25% of snapshot traffic.
      if (this.powerups) {
        for (const [id, car] of this.cars) {
          const p = this.players.get(id);
          if (p && p.socket) p.socket.emit('mx', [this.tickNo, car.sim.getExtra()]);
        }
      }
      this.emit('snap', this.snapshot(now));
    }
  }
}

export class RoomManager {
  constructor(io, store) {
    this.io = io;
    this.tracks = new Map();
    this.store = store;
    this.players = new Map();
    this.byToken = new Map();
    this.rooms = new Map();
  }

  trackFor(id) {
    if (!this.tracks.has(id)) this.tracks.set(id, new Track({ id }));
    return this.tracks.get(id);
  }

  newCode() {
    for (;;) {
      let s = '';
      const bytes = crypto.randomBytes(6);
      for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
      if (!this.rooms.has(s)) return s;
    }
  }

  createRoom(opts) {
    if (this.rooms.size >= CFG.MAX_ROOMS) return null;
    const room = new Room(this, opts);
    this.rooms.set(room.code, room);
    console.log(`[room ${room.code}] created (${opts.isPrivate ? 'private' : 'public'})`);
    return room;
  }

  /** Send a player their updated profile (after race payouts). */
  pushAccount(player) {
    if (player.socket && player.account) player.socket.emit('account', publicProfile(player.account));
  }

  deleteRoom(room) {
    this.rooms.delete(room.code);
    console.log(`[room ${room.code}] closed`);
  }

  stats() {
    let connected = 0, racing = 0;
    for (const p of this.players.values()) if (p.connected) connected++;
    for (const r of this.rooms.values()) if (r.state === 'racing' || r.state === 'countdown') racing++;
    return { rooms: this.rooms.size, racing, players: this.players.size, connected };
  }

  handleConnection(socket) {
    // every handler answers: errors become a polite { ok:false } instead of a hung client
    const fault = (ev, err, ack) => {
      if (!err.soft) console.error(`[socket ${socket.id}] ${ev} failed:`, err);
      if (ack) ack({ ok: false, error: err.soft ? 'Start an online session first' : 'Server error, please try again' });
    };
    const on = (ev, fn) => socket.on(ev, (...args) => {
      const ack = typeof args[args.length - 1] === 'function' ? args.pop() : null;
      try {
        const res = fn(args[0], socket.data.player, Date.now());
        if (res && typeof res.then === 'function') res.then((v) => ack && ack(v ?? { ok: true }), (err) => fault(ev, err, ack));
        else if (ack) ack(res ?? { ok: true });
      } catch (err) {
        fault(ev, err, ack);
      }
    });
    // flood guard for everything except the 30 Hz input stream (which has its own checks)
    let evWindow = 0, evCount = 0;
    socket.onAny((ev) => {
      if (ev === 'input') return;
      const now = Date.now();
      if (now - evWindow >= 1000) { evWindow = now; evCount = 0; }
      if (++evCount > CFG.EVENTS_PER_SEC) {
        console.warn(`[flood] disconnecting ${socket.id}: more than ${CFG.EVENTS_PER_SEC} events/s`);
        socket.emit('server_error', { code: 'flood', message: 'Too many requests. Please reload the game.' });
        socket.disconnect(true);
      }
    });
    const need = (player) => {
      if (!player) throw Object.assign(new Error('no session'), { soft: true });
      return player;
    };

    on('hello', (data = {}, _p, now) => {
      // persistent account: authenticate, or create a fresh one (its secret is returned once)
      const acc = data && data.account;
      let account = acc ? this.store.auth(acc.id, acc.secret) : null;
      let newAccount = null;
      if (!account) {
        const c = this.store.create();
        account = c.profile;
        newAccount = { id: c.profile.id, secret: c.secret };
      }
      let player = data && typeof data.token === 'string' ? this.byToken.get(data.token) : null;
      // a session token proves the same browser session; a CrazyGames-linked session keeps its linked profile
      if (player && player.account && player.account.id !== account.id && !player.account.cg) player = null; // session belongs to someone else
      let resumed = false;
      if (player) {
        if (player.socket && player.socket.id !== socket.id) player.socket.disconnect(true);
        resumed = !!player.room;
      } else {
        player = new Player(data, account);
        this.players.set(player.id, player);
        this.byToken.set(player.token, player);
      }
      if (!(player.account && player.account.cg)) player.account = account;
      if (!resumed) player.setProfile(data);
      player.socket = socket;
      player.connected = true;
      player.disconnectedAt = 0;
      socket.data.player = player;
      if (player.room) {
        socket.join(player.room.ch);
        player.room.notice(`${player.name} reconnected`, player);
        player.room.broadcast();
      }
      return {
        ok: true, id: player.id, token: player.token, resumed, name: player.name, room: player.room ? player.room.info() : null,
        serverNow: now, profile: publicProfile(player.account, now), newAccount,
      };
    });

    // ------------------------------------------------------------ economy (all validated here)
    const econ = (fn) => (data, player, now) => {
      need(player);
      if (!player.account) return { ok: false, error: 'No account' };
      if (!player.allowOp(now, 40)) return { ok: false, error: 'Slow down' };
      const r = fn(player.account, data || {}, now, player);
      if (r.ok) {
        this.store.mark();
        r.profile = publicProfile(player.account, now);
      }
      return r;
    };
    on('account', econ((acc) => ({ ok: true })));
    on('shop:car', econ((acc, d) => buyCar(acc, d.carId)));
    on('shop:item', econ((acc, d) => buyItem(acc, d.itemId)));
    on('loadout', econ((acc, d, now, player) => {
      const r = setLoadout(acc, d.carId, d.look);
      if (r.ok && player.carType === d.carId && (!player.room || player.room.state === 'lobby')) {
        player.look = lookFor(acc, d.carId);
        if (player.room) player.room.broadcast();
      }
      return r;
    }));
    on('select', econ((acc, d, now, player) => {
      const r = selectCar(acc, d.carId);
      if (r.ok && (!player.room || player.room.state === 'lobby')) {
        player.setProfile({ name: player.name, carType: d.carId });
        if (player.room) player.room.broadcast();
      }
      return r;
    }));
    on('daily', econ((acc, d, now) => claimDaily(acc, now)));
    on('offline', econ((acc, d, now) => claimOffline(acc, d, now)));
    // rewarded ads: offer before the ad, claim after adFinished (see economy.js for the checks)
    on('ad:offer', econ((acc, d, now) => adOffer(acc, d, now)));
    on('ad:claim', econ((acc, d, now) => adClaim(acc, d, now)));

    // the client is showing an ad: a public race must not start underneath it
    on('adbreak', (data, player, now) => {
      need(player);
      player.adBreakAt = data && data.on ? now : 0;
      if (player.adBreakAt && player.ready && player.room && player.room.state === 'lobby') { player.ready = false; player.room.broadcast(); }
      return { ok: true };
    });

    // CrazyGames login: verify the SDK token, then use (or create) the profile tied to that user
    on('link', async (data, player) => {
      need(player);
      if (!player.allowOp(Date.now(), 10, 60000)) return { ok: false, error: 'Slow down' };
      if (player.room && player.room.state !== 'lobby') return { ok: false, error: 'Finish the race first', retry: true };
      const cg = await verifyCgToken(data && data.token);
      if (cg.error) return { ok: false, error: cg.error };
      let acc = this.store.forCgUser(cg.userId);
      if (!acc) {
        // first login: keep the progress made as a guest on this device, unless that guest
        // profile already belongs to a different CrazyGames user (shared computer)
        acc = player.account && !player.account.cg ? player.account : this.store.create().profile;
        this.store.linkCg(acc, cg);
      } else if (acc.cg.username !== cg.username) {
        acc.cg.username = cg.username;
        this.store.mark();
      }
      player.account = acc;
      player.setProfile({ carType: acc.selected });
      if (player.room) player.room.broadcast();
      return { ok: true, name: player.name, profile: publicProfile(acc) };
    });

    on('ping', (data) => ({ c: data && data.c, s: Date.now() }));

    on('profile', (data, player, now) => {
      need(player);
      if (!player.allowOp(now, 30)) return { ok: false, error: 'Slow down' };
      if (player.room && player.room.state !== 'lobby') return { ok: false, error: 'Race in progress' };
      player.setProfile(data || {});
      if (player.room) player.room.broadcast();
      return { ok: true, name: player.name };
    });

    on('quickmatch', (data, player, now) => {
      need(player);
      if (!player.allowOp(now)) return { ok: false, error: 'Slow down' };
      if (player.room) player.room.remove(player);
      const want = validTrack(data && data.track);
      let room = [...this.rooms.values()]
        .filter((r) => r.canMatch(now))
        .sort((a, b) => ((b.trackId === want) - (a.trackId === want)) || b.players.size - a.players.size)[0];
      if (!room) room = this.createRoom({ isPrivate: false, laps: CFG.PUBLIC_LAPS, track: want || TRACK_IDS[Math.floor(Math.random() * TRACK_IDS.length)] });
      if (!room) return { ok: false, error: 'Server is full, try again soon' };
      room.add(player);
      return { ok: true, room: room.info() };
    });

    on('create', (data, player, now) => {
      need(player);
      if (!player.allowOp(now)) return { ok: false, error: 'Slow down' };
      if (player.room) player.room.remove(player);
      const laps = LAP_OPTIONS.includes(data && data.laps) ? data.laps : 3;
      const room = this.createRoom({ isPrivate: true, laps, powerups: !(data && data.powerups === false), track: validTrack(data && data.track) || DEFAULT_TRACK });
      if (!room) return { ok: false, error: 'Server is full, try again soon' };
      room.add(player);
      return { ok: true, room: room.info() };
    });

    on('join', (data, player, now) => {
      need(player);
      if (!player.allowOp(now)) return { ok: false, error: 'Slow down' };
      const code = typeof data?.code === 'string' ? data.code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) : '';
      const room = this.rooms.get(code);
      if (!room) return { ok: false, error: 'Room not found' };
      if (room === player.room) return { ok: true, room: room.info() };
      if (room.state !== 'lobby') return { ok: false, error: 'That race has already started' };
      if (room.players.size >= NET.MAX_PLAYERS) return { ok: false, error: 'Room is full' };
      if (player.room) player.room.remove(player);
      room.add(player);
      return { ok: true, room: room.info() };
    });

    on('leave', (_d, player) => {
      need(player);
      if (player.room) player.room.remove(player);
      return { ok: true };
    });

    on('ready', (data, player, now) => {
      need(player);
      if (!player.allowOp(now, 30)) return { ok: false, error: 'Slow down' };
      const room = player.room;
      if (!room || room.state !== 'lobby') return { ok: false, error: 'Not in a lobby' };
      player.ready = !!(data && data.ready);
      room.broadcast();
      return { ok: true };
    });

    on('powerups', (data, player) => {
      need(player);
      const room = player.room;
      if (!room || !room.isPrivate || room.hostId !== player.id || room.state !== 'lobby') return { ok: false, error: 'Only the host can change power-ups' };
      room.powerups = !!(data && data.on);
      room.broadcast();
      return { ok: true };
    });

    on('again', (data, player, now) => {
      need(player);
      if (!player.allowOp(now, 30)) return { ok: false, error: 'Slow down' };
      if (!player.room) return { ok: false, error: 'Not in a room' };
      const err = player.room.again(player, data && data.ready);
      return err ? { ok: false, error: err } : { ok: true };
    });

    on('track', (data, player) => {
      need(player);
      const room = player.room;
      if (!room || !room.isPrivate || room.hostId !== player.id || room.state !== 'lobby') return { ok: false, error: 'Only the host can change the track' };
      const id = validTrack(data && data.track);
      if (!id) return { ok: false, error: 'Unknown track' };
      room.trackId = id;
      room.broadcast();
      return { ok: true };
    });

    on('laps', (data, player) => {
      need(player);
      const room = player.room;
      if (!room || !room.isPrivate || room.hostId !== player.id || room.state !== 'lobby') return { ok: false, error: 'Only the host can change laps' };
      if (!LAP_OPTIONS.includes(data && data.laps)) return { ok: false, error: 'Invalid lap count' };
      room.laps = data.laps;
      room.broadcast();
      return { ok: true };
    });

    on('start', (_d, player, now) => {
      need(player);
      if (!player.room) return { ok: false, error: 'Not in a room' };
      const err = player.room.hostStart(player, now);
      return err ? { ok: false, error: err } : { ok: true };
    });

    // high-frequency: no ack, no allocations beyond the queue entry
    socket.on('input', (raw) => {
      const player = socket.data.player;
      if (!player || !player.room) return;
      player.room.input(player, raw, Date.now());
      if (player.violations >= 5) {
        console.warn(`[anti-cheat] kicking ${player.name} (${player.id}): ${player.violations} violations`);
        socket.emit('kicked', { reason: 'Invalid or excessive input' });
        if (player.room) player.room.remove(player, 'was removed');
        socket.disconnect(true);
      }
    });

    on('respawn', (_d, player, now) => {
      need(player);
      if (player.room) player.room.respawn(player, now);
      return { ok: true };
    });

    socket.on('disconnect', () => {
      const player = socket.data.player;
      if (!player || player.socket !== socket) return;
      player.connected = false;
      player.disconnectedAt = Date.now();
      player.socket = null;
      const room = player.room;
      if (!room) return;
      // a public lobby must not hold seats for people who left: matchmaking would stall.
      // Private lobbies and running races keep the seat for the reconnect grace period.
      if (!room.isPrivate && room.state === 'lobby') { room.remove(player, 'left'); return; }
      room.notice(`${player.name} disconnected`);
      room.broadcast();
    });
  }

  tick(now) {
    for (const room of [...this.rooms.values()]) {
      try {
        room.update(now);
      } catch (err) {
        // one broken room must never take the whole server down: close it and tell its players
        console.error(`[room ${room.code}] crashed, closing it:`, err);
        room.emit('server_error', { code: 'room', message: 'This race hit a server problem and was closed. Sorry!' });
        for (const p of [...room.players.values()]) {
          room.players.delete(p.id);
          p.room = null;
          p.ready = false;
          if (p.socket) p.socket.leave(room.ch);
        }
        this.deleteRoom(room);
      }
    }
    // forget players whose reconnect window has expired
    for (const p of [...this.players.values()]) {
      if (p.connected || now - p.disconnectedAt < CFG.RECONNECT_GRACE_MS) continue;
      if (p.room) p.room.remove(p, 'timed out');
      this.players.delete(p.id);
      this.byToken.delete(p.token);
    }
  }
}
