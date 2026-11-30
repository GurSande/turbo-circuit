// Multiplayer integration / load test. Spawns real Socket.IO clients against a running server.
// Each test client joins through the normal matchmaking / room flow and drives by sending
// inputs only (it steers from the server's snapshots), exactly like a browser would.
//
//   SERVER_URL=http://localhost:3001 node loadtest.mjs [clients=8]
// Start the server with short timers for a quick run:
//   PUBLIC_LAPS=1 MM_WAIT_MS=4000 RESULTS_MS=3000 RECONNECT_GRACE_MS=15000 node server.mjs
import { io } from 'socket.io-client';
import { Track } from '../../src/track.js';
import { encodeInput, NET, SimCar, gridFrame } from '../../src/sim.js';
import { angleDiff, clamp } from '../../src/physics.js';

const URL = process.env.SERVER_URL || 'http://localhost:3001';
const N = Math.max(8, Number(process.argv[2]) || 8);
const track = new Track();
const trackCache = new Map([[track.id, track]]);
const trackFor = (id) => { if (!id) return track; if (!trackCache.has(id)) trackCache.set(id, new Track({ id })); return trackCache.get(id); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
async function waitFor(fn, ms, step = 50) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(step); }
  return null;
}

class TestClient {
  constructor(label, { lane = 0 } = {}) {
    this.label = label;
    this.lane = lane;
    this.seq = 0;
    this.snaps = 0;
    this.notices = [];
    this.laps = [];
    this.finished = [];
    this.kicked = null;
    this.connect();
  }

  connect() {
    this.sock = io(URL, { transports: ['websocket'], reconnection: false, forceNew: true });
    this.sock.on('room', (r) => { this.room = r; });
    this.sock.on('mx', (m) => { this.mx = m; }); // own power-up state, sent only to the owner
    this.sock.on('snap', (s) => { this.snap = s; this.snaps++; this.snapLog?.push(s); });
    this.sock.on('notice', (n) => this.notices.push(n.text));
    this.sock.on('lap', (l) => this.laps.push(l));
    this.sock.on('finished', (f) => this.finished.push(f));
    this.sock.on('results', (r) => { this.results = r.results; });
    this.sock.on('kicked', (k) => { this.kicked = k; });
    this.sock.on('account', (p) => { this.profile = p; this.pushes = (this.pushes || 0) + 1; });
    return new Promise((res, rej) => { this.sock.once('connect', res); this.sock.once('connect_error', rej); });
  }

  async call(ev, data) {
    const r = await this.sock.timeout(5000).emitWithAck(ev, data);
    if (r && r.profile) this.profile = r.profile;
    return r;
  }

  async hello(extra = {}) {
    const r = await this.call('hello', { name: this.label, carType: 'vortex', token: this.token, account: this.account, ...extra });
    this.id = r.id; this.token = r.token;
    if (r.newAccount) this.account = r.newAccount;
    this.profile = r.profile;
    return r;
  }

  /** Own car entry; slot 16 filled from the owner-only 'mx' message of the same tick. */
  me() {
    const c = this.snap && this.snap.c.find((e) => e[0] === this.id);
    if (!c) return c;
    const out = c.slice();
    out[16] = this.mx && this.mx[0] === this.snap.k ? this.mx[1] : null;
    return out;
  }

  drive(mode = 'bot') {
    this.stop();
    const period = mode === 'flood' ? 5 : 1000 / NET.TICK_RATE;
    this.timer = setInterval(() => {
      const c = this.me();
      if (!c || !this.snap || this.snap.st !== 'racing' || this.sock.disconnected) return;
      let inp = { throttle: 1, brake: 0, steer: 0, handbrake: false };
      if (mode === 'bot' || mode === 'flood') {
        const [, x, z, h, vx, vz] = c;
        const v = Math.hypot(vx, vz);
        const trk = trackFor(this.room && this.room.track); // bots drive whichever track the room races on
        const p = trk.project(x, z, -1, {});
        const f = trk.frameAt(p.s + 8 + v * 0.5, this.lane);
        const d = angleDiff(Math.atan2(f.x - x, f.z - z), h);
        let maxC = 0;
        for (let s = 0; s < 60 + v; s += 4) maxC = Math.max(maxC, Math.abs(trk.curv[Math.floor(((p.s + s) % trk.length) / trk.ds)]));
        const vt = Math.sqrt(18 / Math.max(maxC, 1e-4));
        inp = { throttle: v < vt ? 1 : 0, brake: v > vt + 5 ? 1 : 0, steer: clamp(d * 2.5, -1, 1), handbrake: false };
      }
      if (mode === 'nitrospam') inp = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: true };
      if (this.fireNitro) { inp.nitro = true; this.fireNitro = false; }
      this.sock.emit('input', encodeInput(this.seq++, inp));
    }, period);
  }

  stop() { clearInterval(this.timer); this.timer = null; }
  close() { this.stop(); this.sock.disconnect(); }
}

async function scenarioPublic() {
  console.log(`\n=== Public matchmaking race with ${N} clients ===`);
  const cs = [];
  for (let i = 0; i < N; i++) cs.push(new TestClient(`Tester${i + 1}`, { lane: ((i % 5) - 2) * 2 }));
  await Promise.all(cs.map((c) => c.sock.connected ? null : new Promise((r) => c.sock.once('connect', r))));
  await Promise.all(cs.map((c) => c.hello()));
  check('every client gets a unique player id', new Set(cs.map((c) => c.id)).size === N);
  for (const c of cs) { const r = await c.call('quickmatch'); c.room = r.room; }
  const codes = new Set(cs.map((c) => c.room.code));
  // with N > 8 the overflow goes to a second public room
  const racers = cs.slice(0, 8);
  check('matchmaking puts the first 8 players in one room', new Set(racers.map((c) => c.room.code)).size === 1, `rooms used: ${codes.size}`);
  if (N > 8) check('9th+ player is placed in a new public room', cs.slice(8).every((c) => c.room.code !== racers[0].room.code));
  const full = await waitFor(() => racers.every((c) => c.room && (c.room.state === 'countdown' || c.room.state === 'racing')), 4000);
  check('a full room (8) starts the countdown immediately', !!full);
  const startAts = new Set(racers.map((c) => c.room.startAt));
  check('all clients receive the same race start time', startAts.size === 1);
  const prog = racers.map((c) => c.drive('bot'));
  const racing = await waitFor(() => racers.every((c) => c.snap && c.snap.st === 'racing'), 8000);
  check('race starts for everyone', !!racing);
  if (!racing) { cs.forEach((c) => c.close()); return; }
  // simultaneous start: first racing tick identical for all clients
  await sleep(1500);
  const counts = racers.map((c) => c.snap.c.length);
  check('every snapshot contains all 8 cars', counts.every((n) => n === 8), counts.join(','));
  // sync: two clients see identical state for the same server tick
  racers[0].snapLog = []; racers[5].snapLog = [];
  await sleep(1000);
  const a = racers[0].snapLog, b = racers[5].snapLog;
  const common = a.find((s) => b.some((t) => t.k === s.k));
  const same = common && JSON.stringify(common.c) === JSON.stringify(b.find((t) => t.k === common.k).c);
  check('clients receive identical world state per tick', !!same);
  const rate = a.length;
  check('snapshot rate ~30 Hz', rate >= 24 && rate <= 34, `${rate}/s`);
  racers[0].snapLog = racers[5].snapLog = null;
  const pos0 = Object.fromEntries(racers.map((c) => [c.id, c.me()]));
  await sleep(2000);
  const moved = racers.filter((c) => { const p = pos0[c.id], q = c.me(); return Math.hypot(q[1] - p[1], q[2] - p[2]) > 10; });
  check('all cars are moving under their own inputs', moved.length === 8, `${moved.length}/8 moved >10 m in 2 s`);
  const ranks = racers[0].snap.c.map((c) => c[13]).sort((x, y) => x - y).join(',');
  check('live race positions are 1..8 and unique', ranks === '1,2,3,4,5,6,7,8', ranks);

  // disconnect + reconnect with the same token
  const dc = racers[7];
  const dcId = dc.id, dcToken = dc.token;
  dc.stop();
  dc.sock.disconnect();
  await sleep(300);
  const flagged = racers[0].snap.c.find((c) => c[0] === dcId);
  check('a disconnected player is flagged to others', !!(flagged && flagged[11] & 8));
  check('others are told about the disconnect', racers[0].notices.some((t) => t.includes('disconnected')));
  await sleep(2500);
  const before = racers[0].snap.c.find((c) => c[0] === dcId);
  dc.snap = null; // only trust snapshots received after reconnecting
  await dc.connect();
  const re = await dc.hello();
  check('reconnect resumes the same player and room', re.resumed && dc.id === dcId && dc.token === dcToken && re.room && re.room.code === racers[0].room.code);
  await waitFor(() => dc.me(), 2000);
  const after = dc.me();
  check('reconnected car continues from where it was', after && Math.hypot(after[1] - before[1], after[2] - before[2]) < 15);
  dc.drive('bot');

  // voluntary leave mid-race
  const leaver = racers[6];
  leaver.stop();
  await leaver.call('leave');
  await sleep(300);
  check('a player who leaves is removed from the race', !racers[0].snap.c.some((c) => c[0] === leaver.id) && !racers[0].room.players.some((p) => p.id === leaver.id));

  // race to the finish
  const done = await waitFor(() => racers[0].results, 180000, 250);
  check('race completes and results are published', !!done);
  if (done) {
    const fin = done.filter((r) => r.rank != null);
    const ranksOk = fin.map((r) => r.rank).join(',') === fin.map((_, i) => i + 1).join(',');
    const timesOk = fin.every((r, i) => i === 0 || r.time >= fin[i - 1].time);
    check('finish positions are 1..n in order of server finish time', ranksOk && timesOk, fin.map((r) => `${r.rank}:${r.name} ${r.time.toFixed(2)}s`).join(' | '));
    check('the reconnected player finished the race', fin.some((r) => r.id === dcId));
    check('the player who left is not in the results', !done.some((r) => r.id === leaver.id));
    const lapEvents = racers[0].laps.filter((l) => fin.some((r) => r.id === l.id));
    check('server sent lap events for finishers', lapEvents.length >= fin.length);
    const sameView = racers.filter((c) => c !== leaver).every((c) => JSON.stringify(c.results) === JSON.stringify(done));
    check('every client received identical results', sameView);
  }
  const back = await waitFor(() => racers[0].room && racers[0].room.state === 'lobby', 20000);
  check('room returns to the lobby after results', !!back);
  cs.forEach((c) => c.close());
}

async function scenarioPrivate() {
  console.log('\n=== Private rooms ===');
  const cs = [];
  for (let i = 0; i < 9; i++) cs.push(new TestClient(`Priv${i + 1}`));
  await Promise.all(cs.map((c) => new Promise((r) => (c.sock.connected ? r() : c.sock.once('connect', r)))));
  await Promise.all(cs.map((c) => c.hello()));
  const host = cs[0];
  const created = await host.call('create', { laps: 1 });
  const code = created.room.code;
  check('host creates a private room with a 6-char code', created.ok && /^[A-Z0-9]{6}$/.test(code), code);
  const bad = await cs[1].call('join', { code: 'ZZZZZZ' });
  check('joining a wrong code is rejected', !bad.ok && /not found/i.test(bad.error));
  const qm = await cs[1].call('quickmatch');
  check('private rooms are never used for public matchmaking', qm.room.code !== code);
  await cs[1].call('leave');
  for (let i = 1; i < 8; i++) { const r = await cs[i].call('join', { code: code.toLowerCase() }); if (!r.ok) check(`join ${i}`, false, r.error); }
  await sleep(200);
  check('7 players join by code (case-insensitive)', host.room.players.length === 8);
  const ninth = await cs[8].call('join', { code });
  check('a 9th player is refused (room full)', !ninth.ok && /full/i.test(ninth.error));
  const early = await host.call('start');
  check('host cannot start until everyone is ready', !early.ok);
  const notHost = await cs[1].call('start');
  check('non-host cannot start the race', !notHost.ok);
  const lapsNonHost = await cs[2].call('laps', { laps: 5 });
  check('non-host cannot change laps', !lapsNonHost.ok);
  await cs[7].call('leave');
  await sleep(200);
  check('leaving a lobby updates the player list', host.room.players.length === 7);
  const rejoin = await cs[7].call('join', { code });
  check('a player can rejoin the lobby', rejoin.ok);
  // host leaves: host role moves to the next player
  await host.call('leave');
  await sleep(200);
  check('host migrates when the host leaves', cs[1].room.hostId === cs[1].id);
  const newHost = cs[1];
  for (const c of cs.slice(2, 8)) await c.call('ready', { ready: true });
  await sleep(200);
  const go = await newHost.call('start');
  check('new host starts once everyone is ready', go.ok, go.error || '');
  const counting = await waitFor(() => cs.slice(1, 8).every((c) => c.room.state === 'countdown'), 3000);
  check('countdown reaches every player in the private room', !!counting);
  const late = await cs[8].call('join', { code });
  check('joining after the countdown started is refused', !late.ok);
  cs.forEach((c) => c.close());
}

async function scenarioCheats() {
  console.log('\n=== Anti-cheat ===');
  const legit = new TestClient('Legit'), cheat = new TestClient('Cheater'), bad = new TestClient('Malformed');
  await Promise.all([legit, cheat, bad].map((c) => new Promise((r) => (c.sock.connected ? r() : c.sock.once('connect', r)))));
  await Promise.all([legit, cheat, bad].map((c) => c.hello()));
  const room = (await legit.call('create', { laps: 1 })).room;
  await cheat.call('join', { code: room.code });
  await bad.call('join', { code: room.code });
  await cheat.call('ready', { ready: true });
  await bad.call('ready', { ready: true });
  await legit.call('start');
  await waitFor(() => legit.snap && legit.snap.st === 'racing', 8000);
  // legit sends full throttle at 30 Hz, cheater sends full throttle 200x per second
  legit.drive('straight'); cheat.drive('flood');
  // forged events have no server handler and must change nothing
  cheat.sock.emit('lap', { lap: 99 }); cheat.sock.emit('finished', { rank: 1 }); cheat.sock.emit('results', {});
  await sleep(4000);
  const L = legit.me(), C = cheat.me();
  const dl = Math.hypot(L[4], L[5]), dc = Math.hypot(C[4], C[5]);
  check('input flooding does not make a car faster', dc <= dl * 1.05 + 0.5, `legit ${(dl * 3.6).toFixed(0)} km/h vs flooder ${(dc * 3.6).toFixed(0)} km/h`);
  check('forged lap/finish messages are ignored', C[12] === 0 && !legit.finished.length);
  // malformed inputs: wrong shapes / NaN / huge values
  for (let i = 0; i < 6; i++) bad.sock.emit('input', ['x', NaN, 'a', 1e9]);
  const kicked = await waitFor(() => bad.kicked, 3000);
  check('a client sending malformed inputs is kicked', !!kicked);
  // out-of-range values are clamped rather than trusted
  const extreme = new TestClient('Clamp');
  await new Promise((r) => extreme.sock.once('connect', r));
  await extreme.hello({ name: '<script>x</script>', carType: 'rocket', paint: 123 });
  const prof = await extreme.call('profile', { name: '<b>Hacker</b>\u0000' });
  check('names are sanitised and bad car / paint ids rejected', !/[<>]/.test(prof.name), `name="${prof.name}"`);
  [legit, cheat, bad, extreme].forEach((c) => c.close());
}

/**
 * Client-side prediction accuracy: a client predicts its own car with the shared simulation,
 * reconciles against every snapshot (rewind + replay, exactly like src/multiplayer.js) and we
 * measure how far the prediction was off. Runs with artificial one-way latency.
 */
async function scenarioPrediction(latencyMs) {
  console.log(`\n=== Client prediction with ${latencyMs} ms one-way latency ===`);
  const host = new TestClient('PredHost'), me = new TestClient('Predictor');
  await Promise.all([host, me].map((c) => new Promise((r) => (c.sock.connected ? r() : c.sock.once('connect', r)))));
  await Promise.all([host, me].map((c) => c.hello()));
  const room = (await host.call('create', { laps: 1 })).room;
  await me.call('join', { code: room.code });
  await me.call('ready', { ready: true });
  await host.call('start');
  const mine = me.room.players.find((p) => p.id === me.id);
  const slot = mine.slot;
  const sim = new SimCar(track, mine.carType, { powerups: me.room.powerups }); // the car the server assigned
  sim.place(gridFrame(track, slot));
  const pending = [];
  const errs = [];
  let seq = 0, racing = false;
  const later = (fn) => setTimeout(fn, latencyMs);
  let mx = null;
  me.sock.on('mx', (m) => later(() => { mx = m; })); // same pairing as src/multiplayer.js
  me.sock.on('snap', (s) => later(() => {
    racing = s.st === 'racing';
    const c = s.c.find((x) => x[0] === me.id);
    if (!c || !racing) return;
    const bx = sim.phys.x, bz = sim.phys.z;
    while (pending.length && pending[0].seq <= c[10]) pending.shift();
    sim.setState(c.slice(1, 10), mx && mx[0] === s.k ? mx[1] : null);
    for (const p of pending) sim.tick(p.input);
    if (seq > 30) errs.push(Math.hypot(bx - sim.phys.x, bz - sim.phys.z));
  }));
  // fixed 30 Hz input clock with catch-up (like the browser's accumulator)
  let acc = 0, last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    acc += Math.min(0.25, (now - last) / 1000);
    last = now;
    while (acc >= NET.DT) {
      acc -= NET.DT;
      if (!racing) continue;
      const p = sim.phys;
      const f = track.frameAt(sim.proj.s + 8 + Math.hypot(p.vx, p.vz) * 0.5, 0);
      const d = angleDiff(Math.atan2(f.x - p.x, f.z - p.z), p.heading);
      const inp = { throttle: 1, brake: 0, steer: clamp(d * 2.5, -1, 1), handbrake: false };
      seq++;
      const wire = encodeInput(seq, inp);
      later(() => me.sock.emit('input', wire));
      pending.push({ seq, input: { throttle: wire[1], brake: wire[2], steer: wire[3], handbrake: !!wire[4] } });
      sim.tick(pending[pending.length - 1].input);
    }
  }, 5);
  await waitFor(() => racing, 8000);
  await sleep(10000);
  clearInterval(timer);
  const s = [...errs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))] || 0;
  check(`prediction stays accurate (${latencyMs} ms latency): p90 correction < 0.5 m`, s.length > 100 && q(0.9) < 0.5,
    `${s.length} snapshots, median ${q(0.5).toFixed(3)} m, p90 ${q(0.9).toFixed(3)} m, max ${q(1).toFixed(3)} m`);
  host.close(); me.close();
}

/** Power-ups, official stats/rewards and the Play Again flow, all through the real server. */
async function scenarioPowerups() {
  console.log('\n=== Power-ups, race stats, rewards and Play Again (online) ===');
  const host = new TestClient('PwHost'), guest = new TestClient('PwGuest');
  await Promise.all([host, guest].map((c) => new Promise((r) => (c.sock.connected ? r() : c.sock.once('connect', r)))));
  await Promise.all([host, guest].map((c) => c.hello()));
  const room = (await host.call('create', { laps: 1, powerups: false })).room;
  check('private room can be created with power-ups off', room.powerups === false);
  await guest.call('join', { code: room.code });
  const g1 = await guest.call('powerups', { on: true });
  check('only the host can switch power-ups', !g1.ok);
  await host.call('powerups', { on: true });
  await sleep(150);
  check('host switches power-ups on for everyone', guest.room.powerups === true);
  await guest.call('ready', { ready: true });
  await host.call('start');
  await waitFor(() => host.snap && host.snap.st === 'racing', 8000);
  host.drive('bot');
  guest.drive('nitrospam'); // holds nitro the whole race without ever collecting a canister
  // host drives into the first canister row, then fires
  const got = await waitFor(() => { const m = host.me(); return m && m[16] && m[16][2] === 1; }, 30000);
  check('server registers a collected nitro canister', !!got);
  const gm = guest.me();
  check('nitro spam without a canister never boosts', gm && !(gm[11] & 32) && gm[16][0] === 0);
  host.fireNitro = true;
  const boosting = await waitFor(() => { const m = host.me(); return m && (m[11] & 32) && m[16][2] === 0; }, 2000);
  check('firing nitro is applied by the server (boost on, charge used)', !!boosting);
  check('power-up state goes only to its owner (not broadcast to everyone)', host.snap.c.every((e) => e[16] === 0) && !!guest.mx && !!host.mx);
  let maxV = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 2500) { const m = host.me(); if (m) maxV = Math.max(maxV, Math.hypot(m[4], m[5])); await sleep(30); }
  check('boosted speed stays under the +15 % cap', maxV <= 58 * 1.15 + 0.05, `${(maxV * 3.6).toFixed(0)} km/h (cap ${(58 * 1.15 * 3.6).toFixed(0)})`);
  // forged results / rewards from a client are ignored (no handler exists)
  guest.sock.emit('results', { results: [{ id: guest.id, rank: 1, rewards: { coins: 99999 } }] });
  guest.sock.emit('finished', { id: guest.id, rank: 1 });
  const res = await waitFor(() => host.results, 120000, 250);
  check('race ends with official results', !!res);
  if (res) {
    const h = res.find((r) => r.id === host.id), g = res.find((r) => r.id === guest.id);
    check('finisher gets server-side stats', h && h.stats && h.stats.topSpeed > 100 && h.stats.nitro === 1 && h.stats.lapTimes.length === 1,
      h && h.stats ? `top ${h.stats.topSpeed} km/h, nitro ${h.stats.nitro}, pads ${h.stats.pads}, drift ${h.stats.driftSeconds}s` : '');
    check('rewards are computed by the server (winner > DNF, forged values ignored)', h.rewards.coins > g.rewards.coins && g.rewards.coins < 1000 && g.dnf,
      `winner ${h.rewards.coins} coins / ${h.rewards.xp} XP, DNF ${g.rewards.coins} coins`);
    check('final classification places DNFs after finishers', h.place === 1 && g.place === 2 && g.rank == null);
    check('fastest lap of the race is flagged', h.bestOfRace === true);
  }
  // Play Again from the results screen: everyone chose -> straight back to the lobby, already ready
  await host.call('again', { ready: true });
  await sleep(100);
  check('results wait until everyone has chosen', host.room.state === 'results');
  await guest.call('again', { ready: true });
  const lobby = await waitFor(() => host.room.state === 'lobby', 2000);
  check('Play Again returns to the lobby early with everyone ready', !!lobby && host.room.players.every((p) => p.ready));
  host.close(); guest.close();
}

/** Accounts, purchases, loadouts, daily + offline rewards and server-paid race rewards. */
async function scenarioEconomy() {
  console.log('\n=== Accounts, economy and rewards (server validated) ===');
  const a = new TestClient('Buyer');
  await new Promise((r) => (a.sock.connected ? r() : a.sock.once('connect', r)));
  const h = await a.hello();
  check('a new player gets an account with 500 coins and the two starter cars', !!h.newAccount && h.profile.coins === 500 && h.profile.cars.join() === 'pico,kestrel');
  const pid = h.profile.id;
  // reconnect with the same credentials from a fresh socket
  a.sock.disconnect();
  await a.connect();
  const h2 = await a.hello();
  check('logging back in restores the same profile (and never re-sends the secret)', h2.profile.id === pid && !h2.newAccount);
  const thief = new TestClient('Thief');
  await new Promise((r) => (thief.sock.connected ? r() : thief.sock.once('connect', r)));
  thief.account = { id: pid, secret: 'guessing' };
  const ht = await thief.hello();
  check('a wrong secret cannot open someone else\'s account', ht.profile.id !== pid && !!ht.newAccount);
  thief.close();
  const lock = await a.call('shop:car', { carId: 'vortex', price: 0 });
  check('cars above your level stay locked (client price ignored)', !lock.ok && /level/i.test(lock.error));
  const b1 = await a.call('shop:item', { itemId: 'c_orange', price: 1 });
  check('buying a colour charges the catalog price', b1.ok && b1.profile.coins === 300 && b1.profile.items.includes('c_orange'));
  const b2 = await a.call('shop:item', { itemId: 'c_orange' });
  check('the same item cannot be bought twice', !b2.ok && a.profile.coins === 300);
  const poor = await a.call('shop:item', { itemId: 'f_chrome' });
  check('purchases you cannot afford are refused', !poor.ok && /more coins/.test(poor.error));
  const l1 = await a.call('loadout', { carId: 'pico', look: { color: 'c_orange', finish: 'f_matte' } });
  check('a loadout using an unowned paint finish is refused', !l1.ok);
  const l2 = await a.call('loadout', { carId: 'pico', look: { color: 'c_orange', finish: 'f_gloss', wheel: 'w_stock', rim: 'r_silver', spoiler: 's_none', decal: 'd_none' } });
  check('a valid loadout is saved on the server', l2.ok && l2.profile.looks.pico.color === 'c_orange');
  const s1 = await a.call('select', { carId: 'zephyr' });
  check('an unowned car cannot be selected', !s1.ok);
  await a.call('profile', { name: 'Buyer', carType: 'nova' });
  // daily + offline
  const d1 = await a.call('daily');
  check('daily reward pays once', d1.ok && d1.coins === 100);
  const d2 = await a.call('daily');
  check('a second daily claim the same day is refused', !d2.ok);
  const o1 = await a.call('offline', { mode: 'timetrial', laps: 1, time: 3 });
  check('an impossible offline time is refused', !o1.ok);
  const o2 = await a.call('offline', { mode: 'timetrial', laps: 1, time: 44.2 });
  check('a plausible offline time trial pays capped coins', o2.ok && o2.coins === 55);
  // the customised car is what other players see, and race rewards are paid by the server
  const g = new TestClient('Rival');
  await new Promise((r) => (g.sock.connected ? r() : g.sock.once('connect', r)));
  await g.hello();
  const room = (await a.call('create', { laps: 1, powerups: false })).room;
  await g.call('join', { code: room.code });
  await sleep(150);
  const seen = g.room.players.find((p) => p.id === a.id);
  check('other players see your server-validated car and look', seen && seen.carType === 'pico' && seen.look.color === 'c_orange',
    seen ? `${seen.carType} / ${seen.look.color}` : '');
  const before = a.profile.coins;
  await g.call('ready', { ready: true });
  await a.call('start');
  await waitFor(() => a.snap && a.snap.st === 'racing', 8000);
  a.drive('bot');
  const res = await waitFor(() => a.results, 120000, 250);
  await waitFor(() => a.pushes, 3000);
  const mineRes = res && res.find((r) => r.id === a.id);
  check('race rewards are paid into the account by the server', mineRes && mineRes.credited && a.profile.coins === before + mineRes.rewards.coins,
    mineRes ? `+${mineRes.rewards.coins} coins (${before} → ${a.profile.coins})` : '');
  check('race stats are recorded on the profile', a.profile.stats.races === 1 && a.profile.stats.wins === 1);
  a.close(); g.close();
}

/** 1.1: multiple tracks — host choice, validation, matchmaking preference, races on every track. */
async function scenarioTracks() {
  console.log('\n=== Tracks ===');
  const open = async (label) => {
    const c = new TestClient(label);
    await new Promise((r) => (c.sock.connected ? r() : c.sock.once('connect', r)));
    await c.hello();
    return c;
  };
  const host = await open('TrackHost'), guest = await open('TrackGuest');
  const created = await host.call('create', { laps: 1, powerups: false, track: 'canyon' });
  check('a private room is created on the host\'s chosen track', created.ok && created.room.track === 'canyon');
  const bogus = await host.call('create', { laps: 1, track: 'moon' });
  check('an unknown track id falls back to the default track', bogus.ok && bogus.room.track === 'circuit');
  await host.call('leave');
  const room = (await host.call('create', { laps: 1, powerups: false, track: 'canyon' })).room;
  await guest.call('join', { code: room.code });
  const g1 = await guest.call('track', { track: 'harbor' });
  check('only the host can change the track', !g1.ok);
  const bad = await host.call('track', { track: 'moon' });
  check('an unknown track is refused', !bad.ok);
  const h1 = await host.call('track', { track: 'alpine' });
  await sleep(150);
  check('the host changes the track for everyone in the lobby', h1.ok && guest.room.track === 'alpine');
  // a full 1-lap race on every track
  for (const id of ['circuit', 'canyon', 'harbor', 'alpine']) {
    await host.call('track', { track: id });
    await sleep(150);
    await guest.call('ready', { ready: true });
    const go = await host.call('start');
    host.results = guest.results = null;
    host.drive('bot'); guest.drive('bot');
    const done = await waitFor(() => host.results && guest.results, 120000, 250);
    const fin = done ? host.results.filter((r) => r.rank != null) : [];
    check(`online race on ${id}: both players finish with valid lap times`, go.ok && fin.length === 2 && fin.every((r) => r.best > 30),
      fin.map((r) => `${r.name} ${r.time.toFixed(1)}s`).join(', '));
    host.stop(); guest.stop();
    await waitFor(() => host.room && host.room.state === 'lobby', 20000);
  }
  host.close(); guest.close();
  // matchmaking prefers your track
  const a = await open('PrefA'), b = await open('PrefB');
  const ra = await a.call('quickmatch', { track: 'harbor' });
  const rb = await b.call('quickmatch', { track: 'harbor' });
  check('public matchmaking opens a room on your preferred track and groups players on it',
    ra.ok && rb.ok && ra.room.track === 'harbor' && rb.room.code === ra.room.code);
  a.close(); b.close();
  // offline time trials use the track's own lap-time floor
  const o = await open('Offline');
  const fast = await o.call('offline', { mode: 'timetrial', laps: 1, time: 45, track: 'harbor' });
  const ok = await o.call('offline', { mode: 'timetrial', laps: 1, time: 59, track: 'harbor' });
  const unknown = await o.call('offline', { mode: 'timetrial', laps: 1, time: 59, track: 'moon' });
  check('offline times below a track\'s floor are refused, plausible ones pay', !fast.ok && ok.ok && !unknown.ok);
  o.close();
}

/** Phase 8: complete private-room races with 2, 4 and 8 players, all driven to the finish. */
async function scenarioMatrix() {
  for (const n of [2, 4, 8]) {
    console.log(`\n=== ${n}-player race (private room, 1 lap, every player finishes) ===`);
    const cs = [];
    for (let i = 0; i < n; i++) cs.push(new TestClient(`M${n}_${i + 1}`, { lane: ((i % 5) - 2) * 2 }));
    await Promise.all(cs.map((c) => new Promise((r) => (c.sock.connected ? r() : c.sock.once('connect', r)))));
    await Promise.all(cs.map((c) => c.hello()));
    const code = (await cs[0].call('create', { laps: 1, powerups: true })).room.code;
    for (const c of cs.slice(1)) { await c.call('join', { code }); await c.call('ready', { ready: true }); }
    const go = await cs[0].call('start');
    cs.forEach((c) => c.drive('bot'));
    const racing = await waitFor(() => cs.every((c) => c.snap && c.snap.st === 'racing'), 8000);
    check(`${n} players: the race starts for everyone`, go.ok && !!racing);
    await sleep(1000);
    check(`${n} players: every snapshot has all ${n} cars`, cs.every((c) => c.snap.c.length === n));
    const t0 = Date.now();
    const done = await waitFor(() => cs.every((c) => c.results), 150000, 250);
    const fin = done ? cs[0].results.filter((r) => r.rank != null) : [];
    check(`${n} players: everyone finishes and gets results`, !!done && fin.length === n, done ? `${((Date.now() - t0) / 1000).toFixed(0)} s` : 'timed out');
    if (done) {
      check(`${n} players: positions 1..${n} unique and ordered by finish time`, fin.map((r) => r.rank).join() === fin.map((_, i) => i + 1).join() && fin.every((r, i) => i === 0 || r.time >= fin[i - 1].time));
      check(`${n} players: rewards credited to every account`, cs[0].results.every((r) => r.credited && r.rewards.coins > 0));
      check(`${n} players: all clients agree on the results`, cs.every((c) => JSON.stringify(c.results) === JSON.stringify(cs[0].results)));
    }
    cs.forEach((c) => c.close());
  }
}

async function scenarioAds() {
  console.log('\n=== Ads: rewarded claims, ad breaks in public lobbies, server errors (Phase 7) ===');
  const open = async (label) => {
    const c = new TestClient(label);
    await new Promise((r) => (c.sock.connected ? r() : c.sock.once('connect', r)));
    c.serverErrors = [];
    c.sock.on('server_error', (e) => c.serverErrors.push(e));
    await c.hello();
    return c;
  };
  // --- rewarded "double coins" over the wire
  const a = await open('Watcher');
  const forged = await a.call('ad:claim', { offerId: 'forged' });
  check('a forged ad claim is refused', !forged.ok);
  const race = await a.call('offline', { mode: 'timetrial', laps: 1, time: 45 });
  check('the profile offers to double a fresh reward', race.ok && a.profile.ads && a.profile.ads.double === race.coins, JSON.stringify(a.profile.ads));
  const o1 = await a.call('ad:offer', { kind: 'double' });
  const quick = await a.call('ad:claim', { offerId: o1.offerId });
  check('claiming instantly (no ad could have played) pays nothing', o1.ok && !quick.ok && a.profile.coins === race.profile.coins);
  const coins0 = a.profile.coins;
  const o2 = await a.call('ad:offer', { kind: 'double' });
  await sleep(4200);
  const paid = await a.call('ad:claim', { offerId: o2.offerId, coins: 99999 });
  check('a claim after a full ad pays the server-decided amount (client amount ignored)', paid.ok && paid.coins === race.coins && a.profile.coins === coins0 + race.coins,
    `+${paid.coins}`);
  check('the same race cannot be doubled again', !(await a.call('ad:offer', { kind: 'double' })).ok);
  const feat = a.profile.ads.featured;
  const co = await a.call('ad:offer', { kind: 'cosmetic', itemId: feat[0] });
  check('cosmetic offers respect the cooldown between bonuses', !co.ok);
  // --- linking without a configured game id fails politely
  const link = await a.call('link', { token: 'x.y.z' });
  check('CrazyGames login fails gracefully when the token is invalid or linking is not configured', !link.ok && typeof link.error === 'string', link.error);
  a.close();

  // --- a public race never starts on top of someone watching an ad
  const p1 = await open('AdViewer');
  const p2 = await open('Ready1');
  const p3 = await open('Ready2');
  for (const c of [p1, p2, p3]) await c.call('quickmatch');
  await sleep(200);
  const code = p1.room && p1.room.code;
  check('three players matched into one public lobby', code && p2.room.code === code && p3.room.code === code);
  await p1.call('adbreak', { on: true });
  await p2.call('ready', { ready: true });
  await p3.call('ready', { ready: true });
  const started = await waitFor(() => p2.snap && (p2.snap.st === 'countdown' || p2.snap.st === 'racing'), 30000, 100);
  await sleep(300);
  const inRace = started && p2.snap.c.some((c) => c[0] === p1.id);
  check('the ready players start without waiting for the one in an ad', !!started);
  check('the player in an ad break is NOT put into the race', started && !inRace && !p1.snap);
  await p1.call('adbreak', { on: false });
  const again = await p1.call('quickmatch');
  check('after the ad, that player can simply find the next race', again.ok && again.room && again.room.code !== code);
  for (const c of [p1, p2, p3]) c.close();

  // --- flood protection replies with a reason before disconnecting
  const f = await open('Flooder');
  for (let i = 0; i < 80; i++) f.sock.emit('ping', { c: i });
  await waitFor(() => f.sock.disconnected, 3000);
  check('an event flood is cut off with an explanation', f.sock.disconnected && f.serverErrors.some((e) => e.code === 'flood'));
  f.close();
}

/** --join CODE [--count n]: put n scripted test drivers into an existing room (manual testing). */
async function joinMode(code, count) {
  const cs = [];
  for (let i = 0; i < count; i++) {
    const c = new TestClient(`TestDriver${i + 1}`, { lane: ((i % 3) - 1) * 3 });
    await new Promise((r) => (c.sock.connected ? r() : c.sock.once('connect', r)));
    await c.hello({ carType: ['vortex', 'brute', 'zephyr', 'kestrel'][i % 4], paint: [0xf5c21b, 0x55c23a, 0xff6a13, 0x7b3fe4][i % 4] });
    const r = await c.call('join', { code });
    if (!r.ok) { console.error(`join failed: ${r.error}`); process.exit(1); }
    await c.call('ready', { ready: true });
    c.drive('bot');
    // like a player: press "Play Again" on the results screen
    c.sock.on('results', () => setTimeout(() => c.call('again', { ready: true }), 800 + i * 300));
    cs.push(c);
  }
  console.log(`${count} test drivers joined ${code} and are ready; they drive whenever the race runs. Ctrl+C to stop.`);
  setInterval(() => {
    const s = cs[0].snap;
    if (s) console.log(`state=${s.st} cars=${s.c.length} ` + s.c.map((c) => `${c[0].slice(0, 4)}:P${c[13]} L${c[12]}`).join(' '));
  }, 5000);
}

(async () => {
  const ji = process.argv.indexOf('--join');
  if (ji > 0) {
    const ci = process.argv.indexOf('--count');
    await joinMode(process.argv[ji + 1], ci > 0 ? Number(process.argv[ci + 1]) : 3);
    return;
  }
  try {
    const h = await fetch(URL + '/health').then((r) => r.json());
    console.log(`server ok: ${JSON.stringify(h)}`);
  } catch (e) {
    console.error(`Cannot reach ${URL}/health — is the server running?`);
    process.exit(2);
  }
  if (process.argv.includes('--prediction')) {
    await scenarioPrediction(0);
    await scenarioPrediction(60);
    await scenarioPrediction(120);
    const failed = results.filter((r) => !r.ok);
    process.exit(failed.length ? 1 : 0);
  }
  if (process.argv.includes('--economy')) {
    await scenarioEconomy();
    process.exit(results.some((r) => !r.ok) ? 1 : 0);
  }
  if (process.argv.includes('--tracks')) {
    await scenarioTracks();
    const failed = results.filter((r) => !r.ok);
    console.log(`${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
  }
  if (process.argv.includes('--matrix')) {
    await scenarioMatrix();
    const failed = results.filter((r) => !r.ok);
    console.log(`${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
  }
  if (process.argv.includes('--ads')) {
    await scenarioAds();
    const failed = results.filter((r) => !r.ok);
    console.log(`
${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
  }
  if (process.argv.includes('--powerups')) {
    await scenarioPowerups();
    process.exit(results.some((r) => !r.ok) ? 1 : 0);
  }
  await scenarioPrivate();
  await scenarioCheats();
  await scenarioPrediction(60);
  await scenarioPowerups();
  await scenarioEconomy();
  await scenarioPublic();
  await scenarioAds();
  await scenarioTracks();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
