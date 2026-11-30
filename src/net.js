// Thin Socket.IO wrapper: connection status, request/response calls and server clock sync.
import { io } from 'socket.io-client';

export class NetClient {
  constructor(url) {
    this.url = url;
    this.socket = null;
    this.handlers = {};
    this.status = 'offline';
    this.offset = 0;        // serverTime - Date.now()
    this.rtt = 0;
    this.samples = [];
  }

  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); }
  _emit(ev, ...a) { (this.handlers[ev] || []).forEach((fn) => fn(...a)); }

  _setStatus(s, detail) {
    this.status = s;
    this._emit('status', s, detail);
  }

  connect() {
    if (this.socket) return;
    this._setStatus('connecting');
    const s = (this.socket = io(this.url, {
      transports: ['websocket', 'polling'],
      tryAllTransports: true, // networks that block WebSockets fall back to HTTP long-polling
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 3000,
      timeout: 8000,
    }));
    s.on('connect', () => { this._setStatus('online'); this._emit('connect'); this._startPing(); });
    s.on('disconnect', (reason) => {
      this._stopPing();
      // 'io client disconnect' = we closed it on purpose
      this._setStatus(reason === 'io client disconnect' ? 'offline' : 'reconnecting', reason);
      // the server closed us on purpose (restart, full): socket.io won't retry by itself, so back off
      // and retry; flood / per-network limits are not retried automatically
      if (reason === 'io server disconnect' && !['flood', 'ip'].includes(this.lastError)) {
        this._retries = (this._retries || 0) + 1;
        const wait = Math.min(15000, 1500 * this._retries) + Math.random() * 1500;
        clearTimeout(this._retryT);
        this._retryT = setTimeout(() => { if (this.socket && !this.socket.connected) this.socket.connect(); }, wait);
      }
    });
    s.on('server_error', (e) => { this.lastError = e && e.code; this._emit('server_error', e); });
    s.on('connect', () => { this._retries = 0; this.lastError = null; });
    s.on('connect_error', (err) => this._setStatus('error', err && err.message));
    for (const ev of ['room', 'mx', 'snap', 'notice', 'lap', 'finished', 'results', 'kicked']) s.on(ev, (d) => this._emit(ev, d));
  }

  waitOnline(ms = 8000) {
    if (this.socket && this.socket.connected) return Promise.resolve(true);
    return new Promise((resolve) => {
      const t = setTimeout(() => { off(); resolve(false); }, ms);
      const fn = () => { clearTimeout(t); off(); resolve(true); };
      const off = () => { this.handlers.connect = (this.handlers.connect || []).filter((f) => f !== fn); };
      this.on('connect', fn);
    });
  }

  async call(ev, data, ms = 6000) {
    if (!this.socket || !this.socket.connected) return { ok: false, error: 'Not connected to the game server' };
    try { return await this.socket.timeout(ms).emitWithAck(ev, data); } catch { return { ok: false, error: 'No response from the game server' }; }
  }

  send(ev, data) { if (this.socket && this.socket.connected) this.socket.emit(ev, data); }

  serverNow() { return Date.now() + this.offset; }

  _startPing() {
    this._stopPing();
    const ping = async () => {
      const c = Date.now();
      const r = await this.call('ping', { c }, 4000);
      if (!r || r.s == null) return;
      const now = Date.now();
      const rtt = now - c;
      this.samples.push({ rtt, offset: r.s + rtt / 2 - now });
      if (this.samples.length > 8) this.samples.shift();
      const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
      this.offset = best.offset;
      this.rtt = this.samples.reduce((a, b) => a + b.rtt, 0) / this.samples.length;
      this._emit('ping', Math.round(this.rtt));
    };
    ping();
    setTimeout(ping, 300);
    this._pingT = setInterval(ping, 2000);
  }

  _stopPing() { clearInterval(this._pingT); }

  close() {
    this._stopPing();
    if (this.socket) { this.socket.disconnect(); this.socket = null; }
    this._setStatus('offline');
  }
}
