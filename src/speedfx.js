// Screen-space speed effects on a lightweight 2D canvas over the 3D view:
// radial speed lines that build above ~130 km/h and intensify with boost, plus a cyan edge glow
// while boosting. Cheap enough for phones (fewer lines on lower quality, 1x resolution).

export class SpeedFX {
  constructor(canvas) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.lines = [];
    this.enabled = true;
    this.count = 36;
    this.level = 0;
    this._resize();
    window.addEventListener('resize', () => this._resize());
  }

  setQuality(q) { this.count = q === 'low' ? 14 : q === 'medium' ? 24 : 36; this.lines.length = 0; }
  setEnabled(on) { this.enabled = on; if (!on) this.clear(); }

  _resize() {
    this.w = this.c.width = Math.max(1, this.c.clientWidth || window.innerWidth);
    this.h = this.c.height = Math.max(1, this.c.clientHeight || window.innerHeight);
  }

  _spawn(l = {}) {
    l.a = Math.random() * Math.PI * 2;
    l.r = 0.18 + Math.random() * 0.35;  // start radius (fraction of half-diagonal)
    l.v = 1.4 + Math.random() * 1.6;     // outward speed
    l.len = 0.08 + Math.random() * 0.14;
    l.w = 1 + Math.random() * 2;
    return l;
  }

  clear() { this.g.clearRect(0, 0, this.w, this.h); this.level = 0; }

  /** kmh: speed, boost: 0..1. */
  update(dt, kmh, boost) {
    if (!this.enabled) return;
    const target = Math.min(1, Math.max(0, (kmh - 130) / 90) * 0.75 + boost * 0.8);
    this.level += (target - this.level) * (1 - Math.exp(-5 * dt));
    const g = this.g, w = this.w, h = this.h;
    g.clearRect(0, 0, w, h);
    if (this.level < 0.02) return;
    while (this.lines.length < this.count) this.lines.push(this._spawn());
    const cx = w / 2, cy = h * 0.45, R = Math.hypot(w, h) / 2;
    g.lineCap = 'round';
    for (const l of this.lines) {
      l.r += l.v * dt * (0.6 + this.level);
      if (l.r > 1.1) this._spawn(l);
      const r0 = l.r * R, r1 = (l.r + l.len * (0.5 + this.level)) * R;
      const ca = Math.cos(l.a), sa = Math.sin(l.a);
      g.strokeStyle = `rgba(255,255,255,${(0.05 + 0.22 * this.level) * Math.min(1, (l.r - 0.15) * 4)})`;
      g.lineWidth = l.w;
      g.beginPath();
      g.moveTo(cx + ca * r0, cy + sa * r0);
      g.lineTo(cx + ca * r1, cy + sa * r1);
      g.stroke();
    }
    if (boost > 0.05) {
      const grd = g.createRadialGradient(cx, cy, R * 0.45, cx, cy, R);
      grd.addColorStop(0, 'rgba(43,214,255,0)');
      grd.addColorStop(1, `rgba(43,170,255,${0.22 * boost})`);
      g.fillStyle = grd;
      g.fillRect(0, 0, w, h);
    }
  }
}
