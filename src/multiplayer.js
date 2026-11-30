// Client side of online races.
//  - Own car: client-side prediction with the shared simulation (sim.js). Every input tick is
//    sent to the server with a sequence number; when a snapshot arrives we rewind to the server's
//    authoritative state for the last acknowledged input and replay the inputs it hasn't seen yet.
//    Small corrections are blended out visually, big ones snap.
//  - Other cars: snapshot interpolation, rendered NET.INTERP_DELAY_MS in the past.
//  - The client never reports positions, laps or results; it only displays what the server says.
import * as THREE from 'three';
import { NetClient } from './net.js';
import { SERVER_URL, INSECURE_SERVER } from './config.js';
import { NET, SimCar, gridFrame, encodeInput, ZERO_INPUT } from './sim.js';
import { TRACK_IDS, trackDef } from './tracks.js';
import { CarModel, carType } from './car.js';
import { angleDiff } from './physics.js';

const ordinal = (n) => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10]}`;
const TOKEN_KEY = 'tc-mp-token';
const ROOM_KEY = 'tc-mp-room';
const ss = {
  get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* blocked */ } },
  del: (k) => { try { sessionStorage.removeItem(k); } catch { /* blocked */ } },
};

function makeTag(name, color) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 112;
  const g = c.getContext('2d');
  g.font = '700 54px Rajdhani, "Segoe UI", system-ui, Arial, sans-serif';
  const w = Math.min(500, g.measureText(name).width + 70);
  const x0 = (512 - w) / 2;
  g.fillStyle = 'rgba(8,11,19,0.78)';
  g.beginPath();
  g.roundRect(x0, 14, w, 84, 18);
  g.fill();
  g.fillStyle = color;
  g.fillRect(x0 + 14, 30, 10, 52);
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.fillText(name, x0 + 38, 58, w - 50);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sp.scale.set(3.6, 0.79, 1);
  sp.position.y = 2.45;
  sp.renderOrder = 20;
  return sp;
}

class RemoteCar {
  constructor(scene, info) {
    this.id = info.id;
    this.info = info;
    this.model = new CarModel(info.carType, info.look);
    this.tag = makeTag(info.name, info.color);
    this.model.root.add(this.tag);
    scene.add(this.model.root);
    this.p = {
      x: 0, z: 0, heading: 0, steer: 0, wheelSpin: 0, rearSpin: 0, latAccel: 0, longAccel: 0,
      braking: false, reversing: false, forwardSpeed: 0, vx: 0, vz: 0, slip: 0,
    };
    this.seen = false;
  }
  dispose() {
    this.tag.material.map.dispose();
    this.tag.material.dispose();
    this.model.dispose();
  }
}

export class Multiplayer {
  constructor(game) {
    this.game = game;
    this.ui = game.ui;
    this.net = null;
    this.myId = null;
    this.room = null;
    this.phase = 'off'; // off | hub | lobby | race | results
    this.remotes = new Map();
    this.snaps = [];
    this.pending = [];
    this.seq = 0;
    this.acc = 0;
    this.sim = null;
    this.input = { ...ZERO_INPUT };
    this.rp = {
      x: 0, z: 0, heading: 0, steer: 0, wheelSpin: 0, rearSpin: 0, latAccel: 0, longAccel: 0, braking: false,
      reversing: false, forwardSpeed: 0, vx: 0, vz: 0, slip: 0, yawRate: 0, drift: 0, get speed() { return Math.hypot(this.vx, this.vz); },
    };
    this.off = { x: 0, z: 0, h: 0 };
    this.menuOpen = false;
    this._others = [];
  }

  // ================================================================== connection / session
  get connected() { return !!(this.net && this.net.socket && this.net.socket.connected); }

  _profile() {
    const s = this.game.settings;
    return { name: s.name || '', carType: s.carType };
  }

  /** Public: the account service shares this connection. */
  ensureSession() { return this._ensureSession(); }

  async _ensureSession() {
    if (!this.net) {
      const net = (this.net = new NetClient(SERVER_URL));
      net.on('status', (st, detail) => this._onStatus(st, detail));
      net.on('connect', () => this._hello());
      net.on('room', (r) => this._onRoom(r));
      net.on('mx', (m) => { this._mx = m; }); // own power-up state for the next snapshot
      net.on('snap', (s) => this._onSnap(s));
      net.on('notice', (n) => this._notice(n.text));
      net.on('lap', (l) => this._onLap(l));
      net.on('finished', (f) => this._onFinished(f));
      net.on('results', (r) => this._onResults(r));
      net.on('ping', (ms) => this.ui.setPing(ms));
      net.on('kicked', (k) => { this._leaveLocal(); this.ui.mpMessage(`Removed from the room: ${k.reason}`); });
      // graceful server errors: full server, restart, a crashed room, flood protection
      net.on('server_error', (e) => {
        const msg = (e && e.message) || 'Server problem. Please try again.';
        if (e && e.code === 'room') { this._leaveLocal(); this.ui.mpMessage(msg); return; }
        if (this.phase === 'race') this.ui.netBanner(msg);
        else this.ui.mpMessage(msg);
      });
      net.on('account', (p) => this.game.account.setProfile(p)); // server-side payouts after races
      net.connect();
    }
    if (!(await this.net.waitOnline(8000))) return false;
    if (!this.myId) await this._helloPromise;
    return !!this.myId;
  }

  _hello() {
    this._helloPromise = (async () => {
      const r = await this.net.call('hello', { ...this._profile(), token: ss.get(TOKEN_KEY), account: this.game.account.creds });
      if (!r || !r.ok) { this.ui.mpMessage('Could not start an online session.'); return; }
      this.myId = r.id;
      this.game.account.onHello(r);
      ss.set(TOKEN_KEY, r.token);
      if (r.name && r.name !== this.game.settings.name) { this.game.settings.name = r.name; this.ui.setMpName(r.name); this.game.save(); }
      if (r.room) this._onRoom(r.room);
      else if (this.phase === 'lobby' || this.phase === 'race' || this.phase === 'results') {
        // the server no longer knows our room (it ended or we timed out)
        this._leaveLocal();
        this.ui.mpMessage('Your previous race is no longer available.');
      }
    })();
    return this._helloPromise;
  }

  _onStatus(st, detail) {
    this.ui.setNetStatus(st, SERVER_URL);
    const racing = this.phase === 'race' || this.phase === 'lobby' || this.phase === 'results';
    this.ui.netBanner(racing && (st === 'reconnecting' || st === 'error') ? 'Connection lost — reconnecting…' : null);
    if (st === 'error' && this.phase === 'hub') this.ui.mpMessage(`Can't reach the game server (${SERVER_URL}). ${detail || ''}`);
  }

  /** Called on page load: if this tab was in a room, try to get back into it. */
  async tryResume() {
    if (!ss.get(TOKEN_KEY) || !ss.get(ROOM_KEY)) return;
    this.phase = 'hub';
    const ok = await this._ensureSession();
    if (this._deferredRoom && this.game.ready) { const r = this._deferredRoom; this._deferredRoom = null; this._onRoom(r); }
    if (!ok || !this.room) { ss.del(ROOM_KEY); if (this.phase === 'hub') this.phase = 'off'; }
  }

  /** Called as soon as the page starts loading: reconnect immediately so the server keeps our seat. */
  earlyReconnect() {
    if (!ss.get(TOKEN_KEY) || !ss.get(ROOM_KEY)) return null;
    this.phase = 'hub';
    this._early = this._ensureSession();
    return this._early;
  }

  async open({ thenQuick = false } = {}) {
    this.phase = 'hub';
    this.ui.setMpName(this.game.settings.name || '');
    this.ui.setMpCar(carType(this.game.settings.carType).name);
    this.ui.mpMessage('');
    this.ui.showScreen('mp');
    this.ui.setNetStatus(this.net ? this.net.status : 'connecting', SERVER_URL);
    const ok = await this._ensureSession();
    if (!ok) this.ui.mpMessage(INSECURE_SERVER ? 'Online play is misconfigured in this build (insecure server address).' : `Can't reach the game server at ${SERVER_URL}. Check your connection and try again.`);
    else if (thenQuick && !this.room) this.quickMatch();
  }

  async togglePowerups() {
    if (!this.room) return;
    const r = await this.net.call('powerups', { on: !this.room.powerups });
    if (!r.ok) this.ui.lobbyNotice(r.error);
  }

  /** Results screen: Play Again (ready for the next race) or Return to Lobby. */
  async again(ready) {
    if (!this.room) return;
    if (this.room.state === 'lobby') {
      // the results timer already sent everyone back: just apply the choice in the lobby
      const me = this._me();
      if (ready && me && !me.ready) await this.net.call('ready', { ready: true });
      this.ui.showScreen('lobby');
      return;
    }
    this.ui.resultsChoice(ready);
    const wasPublic = !this.room.isPrivate;
    const r = await this.net.call('again', { ready });
    if (!r.ok && r.error === 'Not in a room') {
      // the public room started its next race while we were in an ad break: find a new race
      this._leaveLocal(true);
      if (ready && wasPublic) { this.ui.showScreen('mp'); this.quickMatch(); } else this.ui.showScreen('mp');
      return;
    }
    if (!r.ok && this.room && this.room.state !== 'lobby') this.ui.lobbyNotice(r.error);
  }

  /** Back to the main menu: leave any room but keep the connection (the account uses it too). */
  close() {
    if (this.room && this.net) this.net.call('leave');
    this._leaveLocal(true);
    this.phase = 'off';
  }

  async setName(name) {
    this.game.settings.name = name;
    this.game.save();
    if (this.connected) {
      const r = await this.net.call('profile', this._profile());
      if (r.ok && r.name) { this.game.settings.name = r.name; this.ui.setMpName(r.name); }
      else if (!r.ok) this.ui.mpMessage(r.error);
    }
  }

  async _roomCall(ev, data) {
    if (!(await this._ensureSession())) { this.ui.mpMessage(`Can't reach the game server at ${SERVER_URL}.`); return; }
    await this.net.call('profile', this._profile());
    this.ui.mpBusy(true);
    const r = await this.net.call(ev, data);
    this.ui.mpBusy(false);
    if (!r.ok) { this.ui.mpMessage(r.error || 'Something went wrong'); return; }
    this._onRoom(r.room);
  }

  // public races prefer the track you last drove; private rooms start on it (the host can change it)
  quickMatch() { return this._roomCall('quickmatch', { track: this.game.track.id }); }
  createRoom() { return this._roomCall('create', { laps: this.game.settings.laps, powerups: this.game.settings.powerups, track: this.game.track.id }); }

  async cycleTrack(d) {
    if (!this.room) return;
    const i = TRACK_IDS.indexOf(this.room.track);
    const r = await this.net.call('track', { track: TRACK_IDS[(i + d + TRACK_IDS.length) % TRACK_IDS.length] });
    if (!r.ok) this.ui.lobbyNotice(r.error);
  }
  joinRoom(code) {
    const c = (code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (c.length !== 6) { this.ui.mpMessage('Room codes are 6 letters / numbers.'); return; }
    return this._roomCall('join', { code: c });
  }

  async leave() {
    if (this.net) await this.net.call('leave');
    this._leaveLocal();
    this.ui.showScreen('mp');
  }

  _leaveLocal(silent) {
    if (this.phase === 'race' || this.phase === 'results') this.exitRace();
    if (this.room) { this.game.platform.leftRoom(); this._cgRoomKey = null; }
    this.room = null;
    ss.del(ROOM_KEY);
    clearInterval(this._lobbyT);
    this.phase = 'hub';
    this.ui.netBanner(null);
    if (!silent && this.ui.current !== 'menu') this.ui.showScreen('mp');
  }

  async toggleReady() {
    const me = this._me();
    if (!me) return;
    const r = await this.net.call('ready', { ready: !me.ready });
    if (!r.ok) this.ui.lobbyNotice(r.error);
  }

  async start() {
    const r = await this.net.call('start');
    if (!r.ok) this.ui.lobbyNotice(r.error);
  }

  async setLaps(n) {
    const r = await this.net.call('laps', { laps: n });
    if (!r.ok) this.ui.lobbyNotice(r.error);
  }

  respawn() { if (this.phase === 'race') this.net.call('respawn'); }

  _me() { return this.room && this.room.players.find((p) => p.id === this.myId); }
  _player(id) { return this.room && this.room.players.find((p) => p.id === id); }

  // ================================================================== server events
  _onRoom(info) {
    if (!info) return;
    // during page load we reconnect early (to keep our seat) but can't build the race yet
    if (!this.game.ready) { this._deferredRoom = info; return; }
    this.room = info;
    ss.set(ROOM_KEY, info.code);
    const me = this._me();
    if (!me) { this._leaveLocal(); return; }
    info.trackName = trackDef(info.track).name;
    if (info.track && this.game.track.id !== info.track && !(this.phase === 'race' || this.phase === 'results')) {
      // build the room's track now (in the lobby, well before the start); then re-apply the latest room state
      this.game.loadTrack(info.track).then(() => { if (this.room) this._onRoom(this.room); });
      return;
    }
    // CrazyGames room data: friends can join a private lobby through the platform's invite UI
    const joinable = info.isPrivate && info.state === 'lobby' && info.players.length < info.max;
    const key = `${info.code}:${joinable}`;
    if (this._cgRoomKey !== key) { this._cgRoomKey = key; this.game.platform.updateRoom(info.isPrivate ? info.code : null, joinable); }
    if (info.state === 'lobby') {
      if (this.phase === 'race' || this.phase === 'results') this.exitRace();
      if (this.phase !== 'lobby') {
        this.phase = 'lobby';
        clearInterval(this._lobbyT);
        this._lobbyT = setInterval(() => this._renderLobby(), 250);
      }
      if (!['settings', 'garage'].includes(this.ui.current)) this.ui.showScreen('lobby');
      this._renderLobby();
    } else {
      clearInterval(this._lobbyT);
      if (this.phase !== 'race' && this.phase !== 'results') this.enterRace(info);
      for (const r of this.remotes.values()) {
        const p = this._player(r.id);
        if (p) r.tag.material.opacity = p.connected ? 1 : 0.45;
      }
    }
  }

  _renderLobby() {
    if (this.phase !== 'lobby' || !this.room) return;
    const room = { ...this.room, players: this.room.players.map((p) => ({ ...p, carName: carType(p.carType).name })) };
    this.ui.renderLobby(room, this.myId, this.net ? this.net.serverNow() : Date.now());
  }

  _notice(text) {
    if (this.phase === 'race') this.ui.toast(text.toUpperCase(), 1800);
    else this.ui.lobbyNotice(text);
  }

  _onLap(l) {
    if (l.id !== this.myId || this.phase !== 'race') return;
    this.lapEnd += l.time;
    this.best = l.best;
    if (this.curSplits.length && (this.bestLapTime == null || l.time < this.bestLapTime)) {
      this.bestLapTime = l.time;
      this.bestSplits = this.curSplits.slice();
    }
    this.curSplits = [];
    this.lastCp = 0;
    if (l.lap < this.laps) this.ui.toast(l.lap === this.laps - 1 ? 'FINAL LAP' : `LAP ${l.lap + 1}`);
  }

  _onFinished(f) {
    if (this.phase !== 'race') return;
    if (f.id === this.myId) {
      this.myFinish = f.time;
      this.ui.toast(`FINISHED P${f.rank}`, 2500);
      this.game.audio.victory(f.rank === 1);
      if (f.rank === 1) this.game.platform.happytime();
      this.game.audio.setTheme('menu');
    } else {
      const p = this._player(f.id);
      if (p) this.ui.toast(`${p.name.toUpperCase()} FINISHED P${f.rank}`, 1600);
    }
  }

  _onResults(r) {
    if (this.phase !== 'race') return;
    this.phase = 'results';
    this.game.ads.raceFinished();
    const mine = r.results.find((x) => x.id === this.myId);
    // the server's numbers are official; the wallet itself is local to this browser
    // rewards were already paid into the server profile; the 'account' push updates the wallet
    clearTimeout(this._resT);
    this._resT = setTimeout(() => {
      if (this.phase !== 'results') return;
      this.ui.setHud(false);
      this.ui.setTouch(false);
      this.menuOpen = false;
      const lead = r.results.find((x) => x.place === 1);
      this.ui.showResults({
        mode: 'online', title: mine && mine.place === 1 && !mine.dnf ? 'VICTORY!' : 'RACE RESULTS',
        sub: `${r.laps} lap${r.laps > 1 ? 's' : ''} · Turbo Circuit · ${this.room && this.room.isPrivate ? 'Private room' : 'Quick race'}${r.powerups ? ' · power-ups' : ''}`,
        place: mine ? (mine.dnf ? 'DNF' : ordinal(mine.place)) : '—', placeLabel: 'Final position',
        time: mine ? mine.time : null, stats: mine && mine.stats, rewards: mine && mine.rewards, record: false,
        rows: r.results.map((x) => ({
          rank: x.dnf ? '—' : x.place, name: x.name, color: x.color, me: x.id === this.myId, dnf: x.dnf,
          time: x.time, gap: x.dnf || x.place === 1 || !lead ? null : x.time - lead.time, best: x.best, bestOfRace: x.bestOfRace,
        })),
        primary: 'PLAY AGAIN', secondary: 'RETURN TO LOBBY', resultsUntil: this.room && this.room.resultsUntil,
      });
      this.game.updateResultBonus();
    }, 1800);
  }

  _onSnap(s) {
    if (this.phase !== 'race' && this.phase !== 'results') return;
    this.snaps.push(s);
    while (this.snaps.length > 45) this.snaps.shift();
    this.carCount = s.c.length;
    const ids = new Set();
    for (const c of s.c) {
      const id = c[0];
      ids.add(id);
      if (id === this.myId) {
        this.rank = c[13];
        this.lapsDone = c[12];
        // checkpoint splits (server-validated checkpoint count)
        if (c[18] > this.lastCp && this.phase === 'race') {
          const now = this.net.serverNow();
          const t = (now - this.startAt) / 1000 - this.lapEnd;
          this.curSplits.push(t);
          const ref = this.bestSplits && this.bestSplits[this.curSplits.length - 1];
          this.ui.split(this.curSplits.length, t, ref != null ? t - ref : null);
        }
        this.lastCp = c[18];
        if (c[15] > 3) this._serverImpact = Math.max(this._serverImpact || 0, c[15]);
        if (c[11] & 4) this.ownFromServer = true;
        else this._reconcile(c, this._mx && this._mx[0] === s.k ? this._mx[1] : null);
        continue;
      }
      if (!this.remotes.has(id)) {
        const p = this._player(id);
        if (p) this.remotes.set(id, new RemoteCar(this.game.scene, p));
      }
      // one-off remote events, once per snapshot: hit sparks/sound and nitro whoosh nearby
      const r = this.remotes.get(id);
      if (r) {
        const d = Math.hypot(c[1] - this.rp.x, c[2] - this.rp.z);
        const near = Math.max(0, 1 - d / 90);
        if (c[15] > 3) { r.pendingImpact = Math.max(r.pendingImpact || 0, c[15]); if (near > 0) this.game.audio.impact(c[15], near); }
        if ((c[19] & 1) && near > 0) this.game.audio.nitroFire(near * 0.7);
      }
    }
    for (const [id, r] of this.remotes) if (!ids.has(id)) { r.dispose(); this.remotes.delete(id); this.game.fx.forget(id); }
  }

  /** Rewind to the authoritative state and replay the inputs the server hasn't processed yet. */
  _reconcile(c, extra) {
    const sim = this.sim;
    if (!sim) return;
    const ack = c[10];
    const before = { x: this.rp.x, z: this.rp.z, h: this.rp.heading };
    this.pending = this.pending.filter((p) => p.seq > ack);
    sim.setState(c.slice(1, 10), extra);
    for (const p of this.pending) sim.tick(p.input);
    sim.impact = 0;
    this.prevState = sim.getState();
    const ex = before.x - sim.phys.x, ez = before.z - sim.phys.z;
    if (!this._hasRendered || Math.hypot(ex, ez) > 6) {
      this.off.x = this.off.z = this.off.h = 0; // teleport (respawn / big desync): snap
    } else {
      this.off.x = ex; this.off.z = ez; this.off.h = angleDiff(before.h, sim.phys.heading);
    }
    this.lastError = Math.hypot(ex, ez);
  }

  // ================================================================== race lifecycle
  enterRace(info) {
    const g = this.game;
    const me = this._me();
    this.phase = 'race';
    g.markRaceStart();
    g.mode = 'mp';
    g.state = 'mp';
    document.body.classList.add('mode-mp');
    g.applyCar(me.carType, me.look); // exactly what the server validated for this race
    this.powerups = !!info.powerups;
    this.sim = new SimCar(g.track, me.carType, { powerups: this.powerups });
    this.sim.place(gridFrame(g.track, me.slot));
    g.pickups.setEnabled(this.powerups);
    this.ui.setRaceMode('online', this.powerups);
    this.curSplits = [];
    this.bestSplits = null;
    this.bestLapTime = null;
    this.lastCp = 0;
    this.prevState = this.sim.getState();
    this.pending = [];
    this.acc = 0;
    this.off.x = this.off.z = this.off.h = 0;
    this._hasRendered = false;
    this.startAt = info.startAt;
    this.laps = info.laps;
    this.lapEnd = 0;
    this.best = null;
    this.myFinish = null;
    this.ownFromServer = false;
    this.rank = me.slot + 1;
    this.carCount = info.players.length;
    this.lapsDone = 0;
    this.snaps = [];
    this.cdShown = null;
    this.greenUntil = 0;
    this.menuOpen = false;
    g.fx.clear();
    g.rig.setMode(g.settings.camera || 0);
    g.rig.snap();
    g.track.setStartLights(0);
    g.controls.clear();
    this.ui.showScreen(null);
    this.ui.setHud(true);
    this.ui.setTouch(g.isTouch);
    this.ui.wrongWay(false);
    this.ui.countdown(null);
    g.audio.unlock();
    g.audio.resume();
    g.audio.setTheme('race');
  }

  exitRace() {
    this.game.audio.setTheme('menu');
    const g = this.game;
    for (const r of this.remotes.values()) { r.dispose(); g.fx.forget(r.id); }
    this.remotes.clear();
    this.sim = null;
    this.snaps = [];
    this.pending = [];
    this.menuOpen = false;
    clearTimeout(this._resT);
    document.body.classList.remove('mode-mp');
    g.pickups.setEnabled(false);
    g.car.setBoost(0);
    g.mode = 'sp';
    g.state = 'menu';
    g._placeOnGrid();
    g.track.setStartLights(0);
    this.ui.setHud(false);
    this.ui.setTouch(false);
    this.ui.countdown(null);
    this.ui.wrongWay(false);
  }

  toggleMenu(open = !this.menuOpen) {
    if (this.phase !== 'race') return;
    this.menuOpen = open;
    this.game.controls.clear();
    this.ui.showScreen(open ? 'pause' : null);
    this.ui.setTouch(!open && this.game.isTouch);
  }

  // ================================================================== per-frame
  _sampleState(id, t, out) {
    const S = this.snaps;
    if (!S.length) return false;
    let a = null, b = null;
    for (let i = S.length - 1; i >= 0; i--) {
      if (S[i].t <= t) { a = S[i]; b = S[i + 1] || null; break; }
    }
    const find = (s) => s && s.c.find((c) => c[0] === id);
    let ca = find(a), cb = find(b);
    if (!ca) { ca = find(S[0]); cb = null; a = S[0]; if (!ca) return false; }
    if (ca && cb) {
      const u = Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t || 1)));
      out.x = ca[1] + (cb[1] - ca[1]) * u;
      out.z = ca[2] + (cb[2] - ca[2]) * u;
      out.heading = ca[3] + angleDiff(cb[3], ca[3]) * u;
      out.vx = ca[4] + (cb[4] - ca[4]) * u;
      out.vz = ca[5] + (cb[5] - ca[5]) * u;
      out.yawRate = cb[6];
      out.steer = ca[7] + (cb[7] - ca[7]) * u;
      out.flags = cb[11];
      out.slip = cb[14];
      out.drift = cb[8];
    } else {
      // no newer snapshot yet: extrapolate briefly along the velocity
      const e = Math.min(0.25, Math.max(0, (t - a.t) / 1000));
      out.x = ca[1] + ca[4] * e;
      out.z = ca[2] + ca[5] * e;
      out.heading = ca[3] + ca[6] * e;
      out.vx = ca[4]; out.vz = ca[5]; out.yawRate = ca[6]; out.steer = ca[7]; out.flags = ca[11]; out.slip = ca[14]; out.drift = ca[8];
    }
    return true;
  }

  _applyPseudo(p, s, dt) {
    p.x = s.x; p.z = s.z; p.heading = s.heading; p.vx = s.vx; p.vz = s.vz; p.steer = s.steer; p.slip = s.slip || 0;
    p.forwardSpeed = s.vx * Math.sin(s.heading) + s.vz * Math.cos(s.heading);
    p.latAccel = p.forwardSpeed * (s.yawRate || 0);
    p.longAccel = 0;
    p.braking = !!(s.flags & 1);
    p.reversing = !!(s.flags & 2);
    p.wheelSpin += (p.forwardSpeed / 0.36) * dt;
    p.rearSpin = p.wheelSpin;
  }

  update(dt) {
    const g = this.game, net = this.net, sim = this.sim;
    const now = net ? net.serverNow() : Date.now();
    const st = this.room ? this.room.state : 'lobby';

    // countdown + start lights from the server clock
    const left = this.startAt - now;
    if (left > 0) {
      const n = Math.ceil(left / 1000);
      if (n <= 3 && n !== this.cdShown) {
        this.cdShown = n;
        this.ui.countdown(String(n));
        g.track.setStartLights(n === 3 ? 2 : n === 2 ? 4 : 5);
        g.audio.countdown(n);
      }
    } else if (this.cdShown !== 0) {
      this.cdShown = 0;
      this.ui.countdown('GO!');
      g.track.setStartLights(5, true);
      g.audio.countdown(0);
      this.greenUntil = now + 2500;
    } else if (this.greenUntil && now > this.greenUntil) {
      this.greenUntil = 0;
      g.track.setStartLights(0);
    }

    const racing = sim && left <= 0 && st !== 'lobby' && this.phase === 'race' && !this.myFinish && !this.ownFromServer;
    const inp = racing && !this.menuOpen ? g.controls.read() : ZERO_INPUT;
    this.input = inp;
    if (racing) {
      this.acc += g.rawDt || dt; // real elapsed time: a slow frame must still produce its inputs
      let n = 0;
      while (this.acc >= NET.DT && n < 8) {
        this.prevState = sim.getState();
        const i = { throttle: inp.throttle, brake: inp.brake, steer: inp.steer, handbrake: inp.handbrake, nitro: !!inp.nitro };
        this.seq++;
        net.send('input', encodeInput(this.seq, i));
        this.pending.push({ seq: this.seq, input: i });
        sim.tick(i);
        // predicted power-up feedback (the server confirms through the next snapshot)
        if (sim.events & 1) { g.audio.nitroFire(); this.ui.toast('NITRO!', 900); }
        if (sim.events & 2) g.audio.boostPad();
        if (sim.events & 4) { g.audio.driftBoost(); this.ui.toast('DRIFT BOOST', 900); }
        if (sim.events & 8) g.audio.pickup();
        this.acc -= NET.DT;
        n++;
      }
      if (n === 8) this.acc = 0;
      if (this.pending.length > 120) this.pending.splice(0, this.pending.length - 120);
    } else {
      this.acc = 0;
    }

    // own car render state
    const rp = this.rp;
    if (this.ownFromServer || !sim) {
      if (this._sampleState(this.myId, now - NET.INTERP_DELAY_MS, this._tmp || (this._tmp = {}))) this._applyPseudo(rp, this._tmp, dt);
    } else {
      const a = this.prevState, b = sim.getState();
      const u = racing ? this.acc / NET.DT : 1;
      const k = Math.exp(-10 * dt);
      this.off.x *= k; this.off.z *= k; this.off.h *= k;
      rp.x = a[0] + (b[0] - a[0]) * u + this.off.x;
      rp.z = a[1] + (b[1] - a[1]) * u + this.off.z;
      rp.heading = a[2] + angleDiff(b[2], a[2]) * u + this.off.h;
      const p = sim.phys;
      rp.vx = p.vx; rp.vz = p.vz; rp.steer = p.steer; rp.forwardSpeed = p.forwardSpeed; rp.slip = p.slip;
      rp.latAccel = p.latAccel; rp.longAccel = p.longAccel; rp.braking = p.braking; rp.reversing = p.reversing;
      rp.wheelSpin = p.wheelSpin; rp.rearSpin = p.rearSpin; rp.yawRate = p.yawRate; rp.drift = p.drift;
      rp.boostVis = (rp.boostVis || 0) + ((sim.boosting ? sim.boostP : 0) - (rp.boostVis || 0)) * (1 - Math.exp(-8 * dt));
      g.car.setBoost(rp.boostVis);
      g.pickups.syncCooldowns(sim.cool);
      this._hasRendered = true;
      const hit = Math.max(sim.impact, this._serverImpact || 0);
      if (hit > 2) { g.audio.impact(hit); g.rig.addShake(hit / 14); }
      rp.impactFx = hit;
      rp.hitNx = p.hitNx; rp.hitNz = p.hitNz;
      rp.offroadFx = sim.offroad;
      sim.impact = 0;
      this._serverImpact = 0;
    }

    // remote cars
    const others = this._others;
    others.length = 0;
    const t = now - NET.INTERP_DELAY_MS;
    for (const r of this.remotes.values()) {
      const s = r._s || (r._s = {});
      if (!this._sampleState(r.id, t, s)) { r.model.root.visible = false; continue; }
      r.model.root.visible = true;
      this._applyPseudo(r.p, s, dt);
      r.model.update(dt, r.p);
      r.boost = (r.boost || 0) + ((s.flags & 32 ? 1 : 0) - (r.boost || 0)) * (1 - Math.exp(-8 * dt));
      r.model.setBoost(r.boost);
      // remote effects come from fields already in the 30 Hz snapshot (drift, slip, boost flag,
      // off-road flag, impact): no extra network messages for visuals
      g.fx.car(dt, r.id, r.model, {
        vx: r.p.vx, vz: r.p.vz, speed: Math.hypot(r.p.vx, r.p.vz), slip: s.slip || 0, drift: s.drift || 0,
        offroad: !!(s.flags & 16), braking: !!(s.flags & 1), throttle: 0.6, boost: r.boost,
        impact: r.pendingImpact || 0,
      });
      r.pendingImpact = 0;
      const p = this._player(r.id);
      others.push({ x: r.p.x, z: r.p.z, color: p ? p.color : '#fff' });
    }

    // HUD
    const raceTime = this.myFinish != null ? this.myFinish : Math.max(0, (now - this.startAt) / 1000);
    const gear = g._gear(inp, rp, left > 0);
    this.ui.updateHUD({
      speedKmh: Math.abs(rp.forwardSpeed) * 3.6, gear: gear.gear, rpm: gear.rpm,
      lap: Math.min(this.laps, (this.lapsDone || 0) + 1), laps: this.laps, pos: this.rank || 1, cars: this.carCount || 1,
      time: raceTime, lapTime: this.myFinish != null ? 0 : Math.max(0, raceTime - this.lapEnd), best: this.best,
    });
    this.ui.drawMinimap(rp.x, rp.z, rp.heading, others);
    this.ui.updatePower({ enabled: this.powerups, nitro: sim ? sim.nitro : 0, boost: sim && sim.boosting ? sim.boostT / 75 : 0, drift: sim ? sim.driftCharge / 45 : 0 });
    this._leaderboard();
    if (sim && racing) {
      const dot = Math.sin(sim.phys.heading) * sim.proj.tx + Math.cos(sim.phys.heading) * sim.proj.tz;
      this._wrongT = dot < -0.3 && sim.phys.speed > 4 ? (this._wrongT || 0) + dt : 0;
      this.ui.wrongWay(this._wrongT > 0.8);
    } else this.ui.wrongWay(false);
    return { rp, input: inp, offroad: sim ? sim.offroad : false, idle: left > 0 };
  }

  /** Live standings from the latest snapshot (server ranks; gaps from server-side distance). */
  _leaderboard() {
    const s = this.snaps[this.snaps.length - 1];
    if (!s || s === this._lbSnap) return;
    this._lbSnap = s;
    const rows = s.c.slice().sort((a, b) => a[13] - b[13]);
    const lead = rows[0];
    const L = this.game.track.length;
    this.ui.updateLeaderboard(rows.map((c) => {
      const p = this._player(c[0]);
      let gap = '';
      if (c[11] & 4) gap = 'FIN';
      else if (c !== lead) {
        const d = lead[17] - c[17];
        gap = d >= L ? `-${Math.floor(d / L)} LAP` : `+${Math.round(d)} m`;
      } else gap = `L${Math.min(this.laps, c[12] + 1)}`;
      return { rank: c[13], name: p ? p.name : '?', color: p ? p.color : '#fff', me: c[0] === this.myId, gap, off: !!(c[11] & 8) };
    }));
  }

  /** Debug / test hook. */
  debugInfo() {
    return {
      phase: this.phase, room: this.room && this.room.code, state: this.room && this.room.state, myId: this.myId,
      remotes: this.remotes.size, pending: this.pending.length, lastError: this.lastError, rtt: this.net && this.net.rtt,
      rank: this.rank, lapsDone: this.lapsDone, x: this.rp.x, z: this.rp.z,
    };
  }
}
