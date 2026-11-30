// Keyboard + on-screen touch input. Exposes a polled driving state and discrete events.

const DRIVE_KEYS = {
  KeyW: 'up', ArrowUp: 'up',
  KeyS: 'down', ArrowDown: 'down',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  Space: 'hb',
  KeyN: 'nitro', ShiftLeft: 'nitro', ShiftRight: 'nitro',
};

export class Controls {
  constructor() {
    this.keys = { up: false, down: false, left: false, right: false, hb: false, nitro: false };
    this.touch = { gas: false, brake: false, left: false, right: false, handbrake: false, nitro: false };
    this.handlers = {};
    this.enabled = true;
    this._state = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false };

    window.addEventListener('keydown', (e) => this._onKey(e, true));
    window.addEventListener('keyup', (e) => this._onKey(e, false));
    window.addEventListener('blur', () => this.clear());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.clear(); });
    window.addEventListener('wheel', (e) => {
      if (e.target && e.target.closest && e.target.closest('.screen.show')) return;
      this._emit('zoom', Math.sign(e.deltaY) * 0.08);
    }, { passive: true });
  }

  on(name, fn) { (this.handlers[name] ||= []).push(fn); }
  _emit(name, ...args) { (this.handlers[name] || []).forEach((fn) => fn(...args)); }

  _onKey(e, down) {
    // never steal keys while the player is typing (nickname / room code)
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const k = DRIVE_KEYS[e.code];
    if (k) {
      this.keys[k] = down;
      e.preventDefault();
      return;
    }
    if (!down || e.repeat) return;
    switch (e.code) {
      case 'KeyC': this._emit('camera'); break;
      case 'KeyP': case 'Escape': this._emit('pause'); e.preventDefault(); break;
      case 'KeyR': this._emit('respawn'); break;
      case 'KeyM': this._emit('mute'); break;
      case 'Equal': case 'NumpadAdd': this._emit('zoom', -0.1); break;
      case 'Minus': case 'NumpadSubtract': this._emit('zoom', 0.1); break;
      case 'Enter': this._emit('confirm'); break;
      default: break;
    }
  }

  /** Wire the on-screen controls in #touch. */
  bindTouch(root) {
    const pedal = (el) => {
      const name = el.dataset.ctl;
      const set = (v) => { this.touch[name] = v; el.classList.toggle('down', v); };
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        set(true);
      });
      for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, () => set(false));
    };
    root.querySelectorAll('[data-ctl]:not([data-steer])').forEach(pedal);

    // steering pad: slide a thumb between left and right without lifting it
    const pad = root.querySelector('.steer-pad');
    if (pad) {
      const btnL = pad.querySelector('[data-ctl="left"]');
      const btnR = pad.querySelector('[data-ctl="right"]');
      const active = new Map();
      const refresh = () => {
        let l = false, r = false;
        for (const side of active.values()) { if (side < 0) l = true; else r = true; }
        this.touch.left = l; this.touch.right = r;
        btnL.classList.toggle('down', l);
        btnR.classList.toggle('down', r);
      };
      const sideOf = (e) => {
        const rect = pad.getBoundingClientRect();
        return e.clientX < rect.left + rect.width / 2 ? -1 : 1;
      };
      pad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try { pad.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        active.set(e.pointerId, sideOf(e));
        refresh();
      });
      pad.addEventListener('pointermove', (e) => {
        if (!active.has(e.pointerId)) return;
        active.set(e.pointerId, sideOf(e));
        refresh();
      });
      const end = (e) => { active.delete(e.pointerId); refresh(); };
      for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) pad.addEventListener(ev, end);
    }
    root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  clear() {
    for (const k in this.keys) this.keys[k] = false;
    for (const k in this.touch) this.touch[k] = false;
    document.querySelectorAll('#touch .down').forEach((el) => el.classList.remove('down'));
  }

  read() {
    const s = this._state;
    if (!this.enabled) { s.throttle = 0; s.brake = 0; s.steer = 0; s.handbrake = false; s.nitro = false; return s; }
    const up = this.keys.up || this.touch.gas;
    const down = this.keys.down || this.touch.brake;
    const left = this.keys.left || this.touch.left;
    const right = this.keys.right || this.touch.right;
    s.throttle = up ? 1 : 0;
    s.brake = down ? 1 : 0;
    s.steer = (left ? 1 : 0) - (right ? 1 : 0);
    s.handbrake = this.keys.hb || this.touch.handbrake;
    s.nitro = this.keys.nitro || this.touch.nitro;
    return s;
  }
}
