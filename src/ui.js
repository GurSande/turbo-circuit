// DOM overlay: loading, menus, garage, settings, HUD, speedometer, minimap, toasts.

const $ = (id) => document.getElementById(id);

export function formatTime(t) {
  if (t == null || !isFinite(t)) return '--:--.---';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}

const SPEEDO_MAX = 240;
const ARC_R = 80;
const ARC_C = 2 * Math.PI * ARC_R;
const ARC_LEN = ARC_C * 0.75;
const RPM_SEGS = 12;
const SCREENS = ['loading', 'menu', 'modes', 'setup', 'garage', 'daily', 'settings', 'mp', 'lobby', 'pause', 'finish'];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class UI {
  constructor() {
    this.handlers = {};
    this.screens = SCREENS.reduce((o, k) => ((o[k] = $(k)), o), {});
    this.current = 'loading';
    this.hud = $('hud');
    this.touch = $('touch');
    this.cache = {};
    this.t = {
      lap: $('hud-lap'), laps: $('hud-laps'), pos: $('hud-pos'), cars: $('hud-cars'), time: $('hud-time'),
      lapTime: $('hud-laptime'), best: $('hud-best'), speed: $('speedo-num'), gear: $('speedo-gear'),
      arc: $('speedo-arc'), countdown: $('countdown'), toast: $('toast'), wrong: $('wrongway'), cam: $('camname'),
    };
    document.querySelectorAll('[data-action]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        el.blur();
        this._emit('click');
        this._emit(el.dataset.action, el.dataset.value);
      });
    });
    // volume sliders (several share a channel: menu + settings)
    document.querySelectorAll('input[data-vol]').forEach((el) => {
      el.addEventListener('input', () => {
        this._paintSlider(el);
        const ch = el.dataset.vol, v = el.value / 100;
        document.querySelectorAll(`input[data-vol="${ch}"]`).forEach((o) => { if (o !== el) { o.value = el.value; this._paintSlider(o); } });
        this._emit('volume', ch, v);
      });
    });
    // subtle hover ticks on menu buttons (mouse only, throttled)
    let lastHover = 0;
    document.addEventListener('pointerover', (e) => {
      if (e.pointerType !== 'mouse') return;
      const el = e.target.closest && e.target.closest('.nav-btn, .mode-card, .btn, .g-tab, .car-list li, .item-grid button, .seg button');
      if (!el || el === this._hoverEl) return;
      this._hoverEl = el;
      const now = performance.now();
      if (now - lastHover > 60) { lastHover = now; this._emit('hover'); }
    });
    const camDist = $('cam-dist');
    camDist.addEventListener('input', () => { this._paintSlider(camDist, 65, 180); this._emit('camDist', camDist.value / 100); });
    const nameIn = $('mp-name'), codeIn = $('mp-code');
    nameIn.addEventListener('change', () => this._emit('mp-name', nameIn.value));
    nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameIn.blur(); });
    codeIn.addEventListener('input', () => { codeIn.value = codeIn.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
    codeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { codeIn.blur(); this._emit('mp-join'); } });
    for (const [id, ev] of [['laps-seg', 'laps'], ['quality-seg', 'quality'], ['camera-seg', 'cameraDefault'], ['mp-laps-seg', 'mpLaps']]) {
      $(id).querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        this.setSeg(id, b.dataset.v);
        b.blur();
        this._emit('click');
        this._emit(ev, b.dataset.v);
      }));
    }
    this._initSpeedo();
    this.minimap = $('minimap');
  }

  on(name, fn) { (this.handlers[name] ||= []).push(fn); }
  _emit(name, ...a) { (this.handlers[name] || []).forEach((fn) => fn(...a)); }

  // ------------------------------------------------------------ screens
  showScreen(name) {
    this.current = name;
    for (const [k, el] of Object.entries(this.screens)) el.classList.toggle('show', k === name);
  }
  setHud(v) { this.hud.classList.toggle('hidden', !v); }
  setTouch(v) { this.touch.classList.toggle('hidden', !v); }

  setLoading(p, text) {
    $('load-fill').style.width = `${Math.round(p * 100)}%`;
    if (text) $('load-text').textContent = text;
  }
  loadingError(msg) {
    $('load-text').textContent = msg;
    $('loading').classList.add('error');
  }

  setSeg(id, v) {
    $(id).querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(v)));
  }

  _paintSlider(el, min = 0, max = 100) { el.style.setProperty('--p', `${((el.value - min) / (max - min)) * 100}%`); }

  setCamDist(zoom) {
    const el = $('cam-dist');
    el.value = Math.round((zoom || 1) * 100);
    this._paintSlider(el, 65, 180);
  }

  setVolumes(vol, muted) {
    document.querySelectorAll('input[data-vol]').forEach((el) => {
      el.value = Math.round((vol[el.dataset.vol] ?? 0.8) * 100);
      this._paintSlider(el);
    });
    this.setMuted(muted);
  }

  setMuted(m) {
    document.body.classList.toggle('is-muted', m);
    $('mute-toggle').classList.toggle('on', m);
  }

  _stats(el, stats) {
    const rows = [['Top speed', stats.speed], ['Acceleration', stats.accel], ['Handling', stats.handling]];
    el.innerHTML = rows.map(([k, v]) =>
      `<div class="stat"><span>${k}</span><div class="bar">${Array.from({ length: 10 }, (_, i) => `<i class="${i < v ? 'on' : ''}"></i>`).join('')}</div><b>${v}</b></div>`
    ).join('');
  }

  /** Selected car summary on the menu and setup screens. */
  setCar(type) {
    $('menu-carname').textContent = type.name;
    $('menu-carname2').textContent = type.name;
    $('menu-carnum').textContent = `#${type.number}`;
    $('setup-car').textContent = type.name;
    this._stats($('menu-stats'), type.stats);
  }

  setBest(t, laps) {
    $('menu-best').textContent = t ? `Best ${laps}-lap race · ${formatTime(t)}` : '';
    $('setup-best').textContent = t ? `Best ${laps}-lap race: ${formatTime(t)}` : 'No record yet';
  }

  setQualityHint(q) {
    $('quality-hint').textContent = {
      low: 'Best for phones and older laptops: no shadows, lower resolution.',
      medium: 'Soft shadows at a balanced resolution.',
      high: 'Sharp shadows, bloom, colour grading and full resolution.',
    }[q] || '';
  }

  // ------------------------------------------------------------ garage
  initSwatches(colors, current) {
    const sw = $('swatches');
    sw.innerHTML = '';
    colors.forEach((c) => {
      const b = document.createElement('button');
      b.className = 'swatch' + (c.hex === current ? ' on' : '');
      b.style.setProperty('--c', '#' + c.hex.toString(16).padStart(6, '0'));
      b.title = c.name;
      b.setAttribute('aria-label', c.name);
      b.dataset.hex = c.hex;
      b.addEventListener('click', () => {
        this.markSwatch(c.hex);
        b.blur();
        this._emit('click');
        this._emit('color', c.hex);
      });
      sw.appendChild(b);
    });
  }

  markSwatch(hex) {
    $('swatches').querySelectorAll('.swatch').forEach((s) => s.classList.toggle('on', Number(s.dataset.hex) === hex));
  }

  showGarageCar(type, index, total, selected) {
    $('garage-name').textContent = type.name;
    $('garage-tag').textContent = type.tagline;
    $('garage-num').textContent = `#${type.number}`;
    $('garage-count').textContent = `${index + 1} / ${total}`;
    this._stats($('garage-stats'), type.stats);
    const btn = $('garage-select');
    btn.textContent = selected ? 'SELECTED ✓' : 'SELECT';
    btn.disabled = selected;
  }

  hideGarageHint() { $('garage-hint').style.opacity = '0'; }

  // ------------------------------------------------------------ HUD
  _initSpeedo() {
    const arc = this.t.arc, bg = $('speedo-bg');
    for (const c of [arc, bg]) c.setAttribute('stroke-dasharray', `${ARC_LEN} ${ARC_C}`);
    arc.setAttribute('stroke-dashoffset', String(ARC_LEN));
    const ticks = $('speedo-ticks');
    const ns = 'http://www.w3.org/2000/svg';
    for (let v = 0; v <= SPEEDO_MAX; v += 20) {
      const a = ((135 + (v / SPEEDO_MAX) * 270) * Math.PI) / 180;
      const major = v % 40 === 0;
      const r0 = major ? 62 : 66, r1 = 71;
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', 100 + Math.cos(a) * r0);
      line.setAttribute('y1', 100 + Math.sin(a) * r0);
      line.setAttribute('x2', 100 + Math.cos(a) * r1);
      line.setAttribute('y2', 100 + Math.sin(a) * r1);
      line.setAttribute('class', major ? 'tick major' : 'tick');
      ticks.appendChild(line);
      if (major) {
        const tx = document.createElementNS(ns, 'text');
        tx.setAttribute('x', 100 + Math.cos(a) * 51);
        tx.setAttribute('y', 100 + Math.sin(a) * 51 + 4);
        tx.setAttribute('class', 'tick-label');
        tx.textContent = v;
        ticks.appendChild(tx);
      }
    }
    const rpm = $('rpm');
    rpm.innerHTML = Array.from({ length: RPM_SEGS }, (_, i) => `<i class="${i >= 10 ? 'r' : i >= 7 ? 'y' : ''}"></i>`).join('');
    this.rpmSegs = [...rpm.children];
  }

  _set(key, el, value) {
    if (this.cache[key] === value) return;
    this.cache[key] = value;
    el.textContent = value;
  }

  updateHUD(d) {
    const kmh = Math.round(d.speedKmh);
    this._set('speed', this.t.speed, String(kmh));
    this._set('gear', this.t.gear, d.gear);
    this._set('lap', this.t.lap, String(d.lap));
    this._set('laps', this.t.laps, `/${d.laps}`);
    this._set('pos', this.t.pos, String(d.pos));
    this._set('cars', this.t.cars, `/${d.cars}`);
    this._set('time', this.t.time, formatTime(d.time));
    this._set('lapTime', this.t.lapTime, formatTime(d.lapTime));
    this._set('best', this.t.best, formatTime(d.best));
    const f = Math.min(1, kmh / SPEEDO_MAX);
    const off = (ARC_LEN * (1 - f)).toFixed(1);
    if (this.cache.arc !== off) {
      this.cache.arc = off;
      this.t.arc.setAttribute('stroke-dashoffset', off);
    }
    const lit = Math.round(d.rpm * RPM_SEGS);
    if (this.cache.rpm !== lit) {
      this.cache.rpm = lit;
      this.rpmSegs.forEach((s, i) => s.classList.toggle('on', i < lit));
    }
  }

  countdown(text) {
    const el = this.t.countdown;
    if (!text) { el.classList.remove('show'); return; }
    el.textContent = text;
    el.classList.toggle('go', text === 'GO!');
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
  }

  toast(text, ms = 1600) {
    const el = this.t.toast;
    el.textContent = text;
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => el.classList.remove('show'), ms);
  }

  wrongWay(v) {
    if (this.cache.wrong === v) return;
    this.cache.wrong = v;
    this.t.wrong.classList.toggle('show', v);
  }

  cameraName(name) {
    const el = this.t.cam;
    el.textContent = name;
    el.classList.add('show');
    clearTimeout(this._camT);
    this._camT = setTimeout(() => el.classList.remove('show'), 1200);
  }

  // ------------------------------------------------------------ minimap
  _drawTrack(canvas, points, bounds, S, pad, widths) {
    canvas.width = canvas.height = S;
    const w = bounds.maxx - bounds.minx, h = bounds.maxz - bounds.minz;
    const scale = (S - pad * 2) / Math.max(w, h);
    const ox = (S - w * scale) / 2, oy = (S - h * scale) / 2;
    const map = {
      S, tx: (x) => S - (ox + (x - bounds.minx) * scale), ty: (z) => S - (oy + (z - bounds.minz) * scale),
    };
    const g = canvas.getContext('2d');
    g.lineJoin = g.lineCap = 'round';
    const path = () => {
      g.beginPath();
      points.forEach(([x, z], i) => (i ? g.lineTo(map.tx(x), map.ty(z)) : g.moveTo(map.tx(x), map.ty(z))));
      g.closePath();
    };
    path(); g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = widths[0]; g.stroke();
    path(); g.strokeStyle = '#e9edf5'; g.lineWidth = widths[1]; g.stroke();
    path(); g.strokeStyle = '#2a3142'; g.lineWidth = widths[2]; g.stroke();
    const [sx, sz] = points[0];
    g.fillStyle = '#fff';
    g.beginPath(); g.arc(map.tx(sx), map.ty(sz), widths[1] * 0.8, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#111';
    g.beginPath(); g.arc(map.tx(sx), map.ty(sz), widths[1] * 0.4, 0, Math.PI * 2); g.fill();
    return map;
  }

  /** Setup screen track card (the previewed track may not be the loaded one). */
  setupTrack(t) {
    $('setup-track-name').textContent = t.name;
    $('setup-length').textContent = `${(t.length / 1000).toFixed(1)} km`;
    $('setup-corners').textContent = String(t.corners);
    $('setup-time').textContent = t.time;
    $('setup-track-tag').textContent = t.tagline;
    $('setup-track-dots').innerHTML = Array.from({ length: t.count }, (_, i) => `<i class="${i === t.index ? 'on' : ''}"></i>`).join('');
    this._drawTrack($('setup-map'), t.points, t.bounds, 320, 26, [18, 9, 4]);
  }

  initMinimap(points, bounds) {
    const base = document.createElement('canvas');
    this.mm = this._drawTrack(base, points, bounds, 360, 34, [20, 9, 5]);
    this.mmBase = base;
    this.minimap.width = this.minimap.height = 360;
    this.mmCtx = this.minimap.getContext('2d');
    this._drawTrack($('setup-map'), points, bounds, 320, 26, [18, 9, 4]);
  }

  drawMinimap(x, z, heading, others) {
    if (!this.mm) return;
    const g = this.mmCtx, S = this.mm.S;
    g.clearRect(0, 0, S, S);
    g.drawImage(this.mmBase, 0, 0);
    if (others) {
      for (const o of others) {
        g.fillStyle = o.color;
        g.strokeStyle = '#111';
        g.lineWidth = 3;
        g.beginPath();
        g.arc(this.mm.tx(o.x), this.mm.ty(o.z), 8, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
    }
    const cx = this.mm.tx(x), cy = this.mm.ty(z);
    const ang = Math.atan2(-Math.cos(heading), -Math.sin(heading));
    g.save();
    g.translate(cx, cy);
    g.rotate(ang);
    g.shadowColor = 'rgba(255,204,26,0.9)';
    g.shadowBlur = 12;
    g.fillStyle = '#ffcc1a';
    g.strokeStyle = '#111';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(17, 0); g.lineTo(-10, 11); g.lineTo(-5, 0); g.lineTo(-10, -11);
    g.closePath();
    g.stroke();
    g.fill();
    g.restore();
  }

  // ------------------------------------------------------------ multiplayer
  setNetStatus(st, url) {
    const el = $('net-status');
    const label = { online: 'Online', connecting: 'Connecting…', reconnecting: 'Reconnecting…', error: 'Server unreachable', offline: 'Offline' }[st] || st;
    el.className = `net-status ${st}`;
    el.querySelector('span').textContent = label;
    el.title = url || '';
  }

  netBanner(text) {
    const el = $('net-banner');
    el.textContent = text || '';
    el.classList.toggle('show', !!text);
  }

  mpMessage(text) { $('mp-msg').textContent = text || ''; }
  mpBusy(b) { document.querySelectorAll('#mp .btn').forEach((x) => { x.disabled = b; }); }
  setMpName(n) { $('mp-name').value = n || ''; }
  setMpCar(n) { $('mp-car').textContent = n; }
  mpCode() { return $('mp-code').value; }

  setPing(ms) {
    const t = `${ms} ms`;
    $('lobby-ping').textContent = t;
    $('hud-ping').textContent = t;
    for (const id of ['lobby-ping', 'hud-ping']) $(id).dataset.q = ms < 80 ? 'good' : ms < 160 ? 'ok' : 'bad';
  }

  async copyCode(text) {
    const code = text || $('lobby-code').textContent;
    try { await navigator.clipboard.writeText(code); $('btn-copy').textContent = 'COPIED'; } catch { $('btn-copy').textContent = code; }
    setTimeout(() => { $('btn-copy').textContent = 'COPY'; }, 1500);
  }

  lobbyNotice(text) {
    const el = $('lobby-notice');
    el.textContent = text || '';
    el.classList.remove('show');
    void el.offsetWidth;
    if (text) el.classList.add('show');
  }

  renderLobby(room, myId, serverNow) {
    const me = room.players.find((p) => p.id === myId);
    const isHost = room.hostId === myId;
    const conn = room.players.filter((p) => p.connected);
    $('lobby-title').textContent = room.isPrivate ? 'PRIVATE ROOM' : 'PUBLIC MATCH';
    $('lobby-code-wrap').style.display = room.isPrivate ? '' : 'none';
    $('lobby-code').textContent = room.code;
    document.querySelectorAll('#lobby .host-only').forEach((el) => { el.style.display = room.isPrivate && isHost ? '' : 'none'; });
    this.setSeg('mp-laps-seg', room.laps);
    $('mp-track-name').textContent = room.trackName || room.track;
    this.setToggle('mp-pw-toggle', room.powerups);
    $('mp-pw-state').textContent = room.powerups ? 'On' : 'Off';
    $('mp-pw-state').style.display = room.isPrivate && isHost ? 'none' : '';
    let status;
    if (!room.isPrivate) {
      if (conn.length < room.min) status = `Searching for players… (${conn.length}/${room.max})`;
      else if (room.mmDeadline) {
        const s = Math.max(0, Math.ceil((room.mmDeadline - serverNow) / 1000));
        status = `Race starts in ${s}s · ${conn.length}/${room.max} players · ${room.laps} lap${room.laps > 1 ? 's' : ''} · ${room.trackName || ''}`;
      } else status = `${conn.length}/${room.max} players`;
    } else if (isHost) {
      const waiting = conn.filter((p) => !p.ready && p.id !== myId).length;
      status = conn.length < room.min ? 'Share the code — you need at least one more racer'
        : waiting ? `Waiting for ${waiting} player${waiting > 1 ? 's' : ''} to get ready` : 'Everyone is ready — start the race!';
    } else {
      status = me && me.ready ? 'Ready! Waiting for the host to start' : 'Press READY when you are set';
    }
    $('lobby-status').textContent = status;
    const sig = JSON.stringify([room.players, room.hostId, myId]);
    if (sig !== this._lobbySig) {
      this._lobbySig = sig;
      $('player-list').innerHTML = room.players.map((p) => `
        <li class="${p.connected ? '' : 'offline'} ${p.id === myId ? 'me' : ''}">
          <i class="dot" style="background:${esc(p.color)}"></i>
          <span class="pname">${esc(p.name)}${p.id === myId ? ' <small>(you)</small>' : ''}${p.id === room.hostId && room.isPrivate ? ' <span class="crown" title="Host">HOST</span>' : ''}</span>
          <span class="pcar">${esc(p.carName || p.carType)}</span>
          <span class="pstate ${p.ready || (room.isPrivate && p.id === room.hostId) ? 'ready' : ''}">${!p.connected ? 'reconnecting…' : room.isPrivate && p.id === room.hostId ? 'HOST' : p.ready ? 'READY' : 'not ready'}</span>
        </li>`).join('') + Array.from({ length: Math.max(0, room.max - room.players.length) }, () => '<li class="empty"><i class="dot"></i><span class="pname">Open slot</span></li>').join('');
    }
    const rb = $('btn-ready');
    rb.textContent = me && me.ready ? 'NOT READY' : 'READY';
    rb.classList.toggle('on', !!(me && me.ready));
    rb.style.display = room.isPrivate && isHost ? 'none' : '';
    const sb = $('btn-start');
    sb.disabled = conn.length < room.min;
  }

  // ------------------------------------------------------------ profile / modes
  setProfile(p) {
    $('pf-level').textContent = String(p.level || 1);
    $('pf-xp').style.width = `${p.need ? (p.into / p.need) * 100 : 0}%`;
    $('pf-coins').textContent = (p.coins || 0).toLocaleString();
    $('profile').classList.toggle('stale', !!p.stale);
    $('profile').title = p.stale ? 'Offline: last saved progress' : `Level ${p.level} · ${p.into}/${p.need} XP`;
  }

  setToggle(id, on) { $(id).classList.toggle('on', !!on); }

  setupFor(mode, { laps, powerups, board, bestLap }) {
    const info = {
      timetrial: ['TIME TRIAL', 'Race the clock against your personal best. Your best lap is replayed as a ghost car, and checkpoint splits show if you are up or down. Power-ups are off for fair times.', 'START TIME TRIAL'],
      practice: ['PRACTICE', 'Free driving with unlimited laps, lap times and checkpoint splits. Reset with R anywhere. Leave from the pause menu.', 'START PRACTICE'],
    }[mode];
    $('setup-title').textContent = info[0];
    $('setup-desc').textContent = info[1];
    $('setup-start').textContent = info[2];
    $('setup-laps-row').style.display = mode === 'timetrial' ? '' : 'none';
    $('setup-pw-row').style.display = mode === 'practice' ? '' : 'none';
    this.setSeg('laps-seg', laps);
    this.setToggle('pw-toggle', powerups);
    $('setup-best').textContent = bestLap ? `Best lap: ${formatTime(bestLap)}` : 'No lap record yet';
    const b = $('setup-board');
    b.style.display = mode === 'timetrial' ? '' : 'none';
    b.innerHTML = board.length
      ? `<li class="bh">Your top ${laps}-lap times</li>` + board.map((r, i) => `<li><span>${i + 1}. ${esc(r.date)} · ${esc(r.carName || r.car)}</span><b>${formatTime(r.time)}</b></li>`).join('')
      : `<li class="bh">No ${laps}-lap times yet: set the first one!</li>`;
  }

  /** HUD variants per mode. */
  setRaceMode(mode, powerups) {
    document.body.classList.toggle('pw-on', !!powerups);
    $('power').classList.toggle('hidden', !powerups);
    document.body.dataset.race = mode;
    this.cache.lb = null;
    $('leaderboard').innerHTML = '';
    $('split').classList.remove('show');
  }

  updatePower({ enabled, nitro, boost, drift }) {
    if (!enabled) return;
    const n = nitro > 0;
    if (this.cache.nitro !== n) { this.cache.nitro = n; $('nitro-slot').classList.toggle('full', n); }
    const bf = Math.round(Math.min(1, boost) * 100), df = Math.round(Math.min(1, drift) * 100);
    if (this.cache.bf !== bf) { this.cache.bf = bf; $('boost-fill').style.transform = `scaleX(${bf / 100})`; }
    if (this.cache.df !== df) {
      this.cache.df = df;
      $('drift-fill').style.transform = `scaleX(${df / 100})`;
      $('drift-fill').classList.toggle('ready', df >= 40);
    }
  }

  /** Checkpoint split: time into the lap and delta to the reference lap (negative = faster). */
  split(cp, t, delta) {
    const el = $('split');
    const d = delta == null ? '' : `<b class="${delta <= 0 ? 'up' : 'down'}">${delta <= 0 ? '−' : '+'}${Math.abs(delta).toFixed(2)}</b>`;
    el.innerHTML = `<span>CP ${cp}</span><span>${formatTime(t).slice(2)}</span>${d}`;
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
  }

  updateLeaderboard(rows) {
    const sig = rows.map((r) => r.rank + r.name + r.gap + r.off).join('|');
    if (this.cache.lb === sig) return;
    this.cache.lb = sig;
    $('leaderboard').innerHTML = rows.slice(0, 8).map((r) => `
      <li class="${r.me ? 'me' : ''} ${r.off ? 'off' : ''}"><span class="rk">${r.rank}</span><i style="background:${esc(r.color)}"></i><span class="nm">${esc(r.name)}</span><span class="gp">${esc(r.gap)}</span></li>`).join('');
  }

  // ------------------------------------------------------------ results (all modes)
  showResults(o) {
    this.resultsMode = o.mode === 'online' ? 'online' : 'offline';
    $('res-title').textContent = o.title;
    $('res-sub').textContent = o.sub;
    $('res-place').textContent = o.place;
    $('res-place-label').textContent = o.placeLabel;
    $('res-time').textContent = o.time != null ? formatTime(o.time) : 'DNF';
    $('fin-record').classList.toggle('show', !!o.record);
    $('res-list').innerHTML = o.rows.map((r) => `
      <li class="${r.me ? 'me' : ''}">
        <span class="rk">${r.rank}</span>
        ${r.color ? `<i class="dot" style="background:${esc(r.color)}"></i>` : '<i class="dot"></i>'}
        <span class="pname">${esc(r.name)}${r.me && o.mode === 'online' ? ' <small>(you)</small>' : ''}</span>
        <b>${r.dnf ? 'DNF' : r.gap != null ? '+' + r.gap.toFixed(3) : formatTime(r.time)}</b>
        <small class="bl">${r.best != null ? 'best lap ' + formatTime(r.best) : ''}${r.bestOfRace ? ' <em>FASTEST</em>' : ''}</small>
      </li>`).join('');
    const s = o.stats;
    const cells = s ? [
      ['Best lap', formatTime(s.best)], ['Top speed', `${s.topSpeed} km/h`], ['Avg speed', s.avgSpeed ? `${s.avgSpeed} km/h` : '—'],
      ['Drift time', `${s.driftSeconds}s`], ['Collisions', s.collisions], ['Boosts', `${s.nitro} nitro · ${s.pads} pad · ${s.driftBoosts} drift`],
    ] : [];
    if (s && s.lapTimes) cells.push(['Laps', s.lapTimes.map((t) => formatTime(t).slice(2)).join(' · ')]);
    $('res-stats').innerHTML = cells.map(([k, v]) => `<div><span>${k}</span><b>${esc(v)}</b></div>`).join('');
    const rw = o.rewards || { coins: 0, xp: 0 };
    $('res-rewards').innerHTML = `<div class="rw coin"><b>+${rw.coins}</b><span>coins</span></div><div class="rw xp"><b>+${rw.xp}</b><span>XP</span></div>`;
    $('res-primary').textContent = o.primary;
    $('res-secondary').textContent = o.secondary;
    $('res-primary').disabled = $('res-secondary').disabled = false;
    $('res-primary').classList.remove('chosen');
    $('res-secondary').classList.remove('chosen');
    const tick = () => {
      if (this.current !== 'finish' || !o.resultsUntil) { $('res-next').textContent = ''; return; }
      const left = Math.max(0, Math.ceil((o.resultsUntil - Date.now()) / 1000));
      $('res-next').textContent = left ? `Next race lobby in ${left}s` : 'Returning to the lobby…';
      setTimeout(tick, 500);
    };
    this.showScreen('finish');
    tick();
  }

  setRewards(rw, note = '') {
    $('res-rewards').innerHTML = `<div class="rw coin"><b>+${rw.coins}</b><span>coins</span></div><div class="rw xp"><b>+${rw.xp}</b><span>XP</span></div>` +
      (note ? `<p class="rw-note">${esc(note)}</p>` : '');
  }

  /** Online: show which results button was chosen while the others decide. */
  resultsChoice(again) {
    $('res-primary').classList.toggle('chosen', again);
    $('res-secondary').classList.toggle('chosen', !again);
    $('res-next').textContent = again ? 'Ready for the next race — waiting for the others…' : 'Going back to the lobby…';
  }
}
