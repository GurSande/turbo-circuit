// All game audio is synthesised with the Web Audio API at runtime: original sounds, no sample
// files, no licensing. Mixer: master <- { music, engine, sfx } buses.
//
// Continuous layers (driven every frame by update()): engine, tyre screech, drift, brake squeal,
// wind, nitro roar. One-shots: impacts, nitro whoosh, gear shift, backfire, countdown, victory,
// menu UI sounds. Music: a small step sequencer playing a menu theme and a race theme.

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.vol = { master: 0.8, music: 0.5, engine: 0.8, sfx: 0.8 };
    this.music = null;
    this._lastGear = null;
  }

  /** Must be called from a user gesture. */
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { this.ctx = new AC({ latencyHint: 'interactive' }); } catch { this.ctx = null; return; }
    this._build();
    this.music = new Music(this.ctx, this.musicBus, this.noiseBuf);
    if (this._wantTheme) this.music.play(this._wantTheme);
  }

  get ready() { return !!this.ctx && this.ctx.state === 'running'; }

  // ------------------------------------------------------------ graph
  _build() {
    const c = this.ctx;
    this.master = c.createGain();
    // gentle limiter so stacked effects never clip
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -10; comp.knee.value = 8; comp.ratio.value = 6; comp.attack.value = 0.004; comp.release.value = 0.2;
    this.master.connect(comp).connect(c.destination);
    this.musicBus = c.createGain();
    this.engineBus = c.createGain();
    this.sfxBus = c.createGain();
    for (const b of [this.musicBus, this.engineBus, this.sfxBus]) b.connect(this.master);
    this._applyVolumes(true);

    // shared noise
    const len = c.sampleRate * 2;
    this.noiseBuf = c.createBuffer(1, len, c.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const noise = () => { const n = c.createBufferSource(); n.buffer = this.noiseBuf; n.loop = true; n.start(0, Math.random() * 2); return n; };

    // ---- engine: detuned saws + sub square -> soft clip -> lowpass; plus a rumble layer
    this.eng = {};
    const E = this.eng;
    E.out = c.createGain(); E.out.gain.value = 0;
    E.filter = c.createBiquadFilter(); E.filter.type = 'lowpass'; E.filter.Q.value = 3;
    E.shaper = c.createWaveShaper(); E.shaper.curve = softClip(2.2); E.shaper.oversample = '2x';
    E.o1 = c.createOscillator(); E.o1.type = 'sawtooth';
    E.o2 = c.createOscillator(); E.o2.type = 'sawtooth';
    E.sub = c.createOscillator(); E.sub.type = 'square';
    const g1 = c.createGain(); g1.gain.value = 0.5;
    const g2 = c.createGain(); g2.gain.value = 0.35;
    const gs = c.createGain(); gs.gain.value = 0.35;
    E.o1.connect(g1).connect(E.shaper);
    E.o2.connect(g2).connect(E.shaper);
    E.sub.connect(gs).connect(E.shaper);
    E.shaper.connect(E.filter).connect(E.out).connect(this.engineBus);
    // "firing" tremolo: amplitude modulation at the cylinder firing rate gives the idle its lope
    E.trem = c.createGain(); E.trem.gain.value = 1;
    E.lfo = c.createOscillator(); E.lfo.type = 'sine';
    E.lfoDepth = c.createGain(); E.lfoDepth.gain.value = 0.3;
    E.lfo.connect(E.lfoDepth).connect(E.trem.gain);
    E.out.disconnect(); E.out.connect(E.trem).connect(this.engineBus);
    // low rumble (filtered noise)
    E.rumble = c.createGain(); E.rumble.gain.value = 0;
    const rf = c.createBiquadFilter(); rf.type = 'lowpass'; rf.frequency.value = 140;
    noise().connect(rf).connect(E.rumble).connect(this.engineBus);
    for (const o of [E.o1, E.o2, E.sub, E.lfo]) o.start();

    // ---- continuous sfx layers built from noise
    const layer = (type, freq, q) => {
      const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = c.createGain(); g.gain.value = 0;
      noise().connect(f).connect(g).connect(this.sfxBus);
      return { f, g };
    };
    this.screech = layer('bandpass', 2300, 9);
    this.screech2 = layer('bandpass', 3400, 12);
    this.drift = layer('bandpass', 1450, 6);
    // drift wobble: the rubber "chatter" of a sustained slide
    this.driftLfo = c.createOscillator(); this.driftLfo.frequency.value = 7;
    const dl = c.createGain(); dl.gain.value = 260;
    this.driftLfo.connect(dl).connect(this.drift.f.frequency);
    this.driftLfo.start();
    this.brake = layer('bandpass', 3900, 16);
    this.wind = layer('lowpass', 450, 0.7);
    this.nitro = layer('lowpass', 500, 1.2);
    this.gravel = layer('bandpass', 900, 0.8);
  }

  _applyVolumes(instant = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const set = (p, v) => (instant ? (p.value = v) : p.setTargetAtTime(v, t, 0.03));
    set(this.master.gain, this.muted || this.extMuted ? 0 : this.vol.master * 0.8);
    set(this.musicBus.gain, this.vol.music * 0.55 * (this._duck ?? 1));
    set(this.engineBus.gain, this.vol.engine);
    set(this.sfxBus.gain, this.vol.sfx);
  }

  setVolumes(v) { Object.assign(this.vol, v); this._applyVolumes(); }
  setMuted(m) { this.muted = m; this._applyVolumes(); }
  /** Mutes that override the player's own setting: 'ad' (an ad is playing) and 'platform' (CrazyGames muteAudio). */
  setExternalMute(key, on) {
    this._ext = { ...(this._ext || {}), [key]: !!on };
    this._applyVolumes(true);
  }
  get extMuted() { return !!this._ext && Object.values(this._ext).some(Boolean); }
  suspend() { if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {}); }
  resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); }

  // ------------------------------------------------------------ music
  /** 'menu' | 'race' | null. Music is quieter (ducked) during races so the engine sits on top. */
  setTheme(name) {
    this._wantTheme = name;
    this._duck = name === 'race' ? 0.55 : 1;
    if (this.music) { this.music.play(name); this._applyVolumes(); }
  }

  // ------------------------------------------------------------ per-frame
  /**
   * s: { rpm 0..1, throttle, speed m/s, slip 0..1, drift 0..1, braking bool, offroad bool,
   *      boost 0..1, gear, active }
   */
  update(s) {
    if (!this.ready) return;
    const t = this.ctx.currentTime, E = this.eng;
    const active = s.active !== false;
    const rpm = clamp(s.rpm || 0, 0, 1), thr = s.throttle || 0, speed = s.speed || 0;
    // engine pitch / tone
    const f = 38 + rpm * 150 + (s.boost || 0) * 12;
    E.o1.frequency.setTargetAtTime(f, t, 0.025);
    E.o2.frequency.setTargetAtTime(f * 1.007, t, 0.025);
    E.sub.frequency.setTargetAtTime(f * 0.5, t, 0.025);
    E.lfo.frequency.setTargetAtTime(f * 0.25, t, 0.05);
    E.lfoDepth.gain.setTargetAtTime(0.32 * (1 - rpm) * (1 - thr * 0.6), t, 0.1); // lumpy idle, smooth under load
    E.filter.frequency.setTargetAtTime(240 + thr * 1500 + rpm * 1100 + (s.boost || 0) * 600, t, 0.05);
    E.out.gain.setTargetAtTime(active ? 0.06 + thr * 0.085 + rpm * 0.04 : 0, t, 0.06);
    E.rumble.gain.setTargetAtTime(active ? 0.05 * (1 - rpm) + thr * 0.03 : 0, t, 0.1);
    // gear change: brief dip
    if (active && s.gear && this._lastGear && s.gear !== this._lastGear && /\d/.test(s.gear) && /\d/.test(this._lastGear) && +s.gear > +this._lastGear) {
      E.out.gain.cancelScheduledValues(t);
      E.out.gain.setValueAtTime(0.03, t);
      E.out.gain.setTargetAtTime(0.06 + thr * 0.085 + rpm * 0.04, t + 0.06, 0.05);
    }
    this._lastGear = s.gear;
    // tyres
    const slip = active ? clamp(s.slip || 0, 0, 1) : 0;
    const drift = active ? clamp(s.drift || 0, 0, 1) : 0;
    const onRoad = !s.offroad;
    this.screech.g.gain.setTargetAtTime(onRoad ? slip * slip * 0.14 * (1 - drift * 0.6) : 0, t, 0.05);
    this.screech2.g.gain.setTargetAtTime(onRoad ? slip * slip * 0.05 : 0, t, 0.05);
    this.screech.f.frequency.setTargetAtTime(2000 + slip * 600 + speed * 6, t, 0.1);
    this.drift.g.gain.setTargetAtTime(onRoad ? drift * clamp(speed / 25, 0, 1) * 0.12 : 0, t, 0.08);
    this.brake.g.gain.setTargetAtTime(active && s.braking && speed > 14 ? clamp((speed - 14) / 30, 0, 1) * 0.05 : 0, t, 0.04);
    this.gravel.g.gain.setTargetAtTime(active && s.offroad ? clamp(speed / 20, 0, 1) * 0.12 : 0, t, 0.08);
    this.wind.g.gain.setTargetAtTime(active ? Math.min(0.12, (speed / 60) * 0.12) : 0, t, 0.2);
    this.wind.f.frequency.setTargetAtTime(300 + speed * 8, t, 0.2);
    // nitro roar
    const b = active ? s.boost || 0 : 0;
    this.nitro.g.gain.setTargetAtTime(b * 0.12, t, 0.08);
    this.nitro.f.frequency.setTargetAtTime(400 + b * 900, t, 0.1);
  }

  // ------------------------------------------------------------ one-shots
  _env(node, peak, attack, decay, t0 = this.ctx.currentTime) {
    node.gain.setValueAtTime(0.0001, t0);
    node.gain.exponentialRampToValueAtTime(peak, t0 + attack);
    node.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
  }

  _noiseBurst({ type = 'lowpass', freq = 800, q = 1, peak = 0.3, attack = 0.004, decay = 0.3, to = this.sfxBus, sweepTo = 0, at = 0 }) {
    const c = this.ctx, t = c.currentTime + at;
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + attack + decay);
    const g = c.createGain();
    this._env(g, peak, attack, decay, t);
    src.connect(f).connect(g).connect(to);
    src.start(t, Math.random());
    src.stop(t + attack + decay + 0.05);
  }

  _tone(freq, dur, { type = 'square', peak = 0.12, attack = 0.005, glideTo = 0, at = 0, to = this.sfxBus, filter = 0 } = {}) {
    const c = this.ctx, t = c.currentTime + at;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
    const g = c.createGain();
    this._env(g, peak, attack, dur, t);
    let node = o;
    if (filter) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = filter; node = o.connect(f); }
    node.connect(g).connect(to);
    o.start(t);
    o.stop(t + attack + dur + 0.05);
  }

  /** Collision: low thud + crunch + metallic ring, scaled by impact speed (m/s). */
  impact(strength, vol = 1) {
    if (!this.ready || strength < 1.5) return;
    const k = clamp(strength / 20, 0.1, 1) * vol;
    this._tone(90, 0.25, { type: 'sine', peak: 0.5 * k, glideTo: 38 });
    this._noiseBurst({ type: 'lowpass', freq: 900 + k * 1600, peak: 0.35 * k, decay: 0.18 + k * 0.2 });
    if (strength > 5) {
      for (const [fq, dur] of [[523, 0.5], [1187, 0.35], [1931, 0.25]]) this._tone(fq * (0.95 + Math.random() * 0.1), dur, { type: 'triangle', peak: 0.04 * k });
    }
  }

  /** Nitro fired: whoosh + rising hiss. */
  nitroFire(vol = 1) {
    if (!this.ready) return;
    this._noiseBurst({ type: 'bandpass', freq: 400, sweepTo: 3500, q: 1.5, peak: 0.35 * vol, attack: 0.02, decay: 0.55 });
    this._tone(110, 0.5, { type: 'sawtooth', peak: 0.08 * vol, glideTo: 220, filter: 900 });
  }

  boostPad() { if (this.ready) this._noiseBurst({ type: 'highpass', freq: 1200, sweepTo: 4000, peak: 0.18, attack: 0.01, decay: 0.3 }); }
  driftBoost() { if (this.ready) { this._noiseBurst({ type: 'bandpass', freq: 700, sweepTo: 2600, q: 2, peak: 0.2, decay: 0.35 }); this._tone(660, 0.12, { type: 'triangle', peak: 0.06 }); } }
  pickup() { if (this.ready) { this._tone(880, 0.08, { type: 'triangle', peak: 0.1 }); this._tone(1320, 0.12, { type: 'triangle', peak: 0.08, at: 0.06 }); } }

  backfire() {
    if (!this.ready) return;
    this._noiseBurst({ type: 'lowpass', freq: 500, peak: 0.25, attack: 0.002, decay: 0.09 });
    if (Math.random() < 0.5) this._noiseBurst({ type: 'lowpass', freq: 400, peak: 0.18, attack: 0.002, decay: 0.08, at: 0.07 });
  }

  /** Countdown: 3/2/1 low tones, GO a bright chord. */
  countdown(n) {
    if (!this.ready) return;
    if (n > 0) this._tone(523, 0.28, { type: 'square', peak: 0.1, filter: 2400 });
    else { for (const fq of [784, 1047, 1319]) this._tone(fq, 0.7, { type: 'square', peak: 0.07, filter: 3000 }); }
  }

  /** Finish jingle: fanfare for a win / record, shorter flourish otherwise. */
  victory(win = true) {
    if (!this.ready) return;
    const notes = win ? [523, 659, 784, 1047, 784, 1047] : [523, 659, 784];
    const times = win ? [0, 0.12, 0.24, 0.36, 0.52, 0.64] : [0, 0.14, 0.28];
    notes.forEach((fq, i) => {
      const last = i === notes.length - 1;
      this._tone(fq, last ? 0.9 : 0.16, { type: 'square', peak: 0.08, filter: 3500, at: times[i] });
      this._tone(fq / 2, last ? 0.9 : 0.16, { type: 'triangle', peak: 0.07, at: times[i] });
    });
    if (win) this._noiseBurst({ type: 'highpass', freq: 6000, peak: 0.08, decay: 1.2, at: 0.64 });
  }

  // menu / UI
  click() { if (this.ready) this._tone(1500, 0.04, { type: 'triangle', peak: 0.06 }); }
  hover() { if (this.ready) this._tone(2200, 0.025, { type: 'sine', peak: 0.025 }); }
  back() { if (this.ready) this._tone(700, 0.08, { type: 'triangle', peak: 0.06, glideTo: 450 }); }
  swoosh() { if (this.ready) this._noiseBurst({ type: 'bandpass', freq: 500, sweepTo: 2200, q: 1.2, peak: 0.12, attack: 0.03, decay: 0.22 }); }
  buy() {
    if (!this.ready) return;
    this._tone(988, 0.08, { type: 'square', peak: 0.07, filter: 4000 });
    this._tone(1319, 0.35, { type: 'square', peak: 0.07, filter: 4000, at: 0.08 });
    this._noiseBurst({ type: 'highpass', freq: 7000, peak: 0.06, decay: 0.4, at: 0.08 });
  }
  error() { if (this.ready) { this._tone(140, 0.18, { type: 'sawtooth', peak: 0.08, filter: 900 }); this._tone(120, 0.18, { type: 'sawtooth', peak: 0.08, filter: 900, at: 0.1 }); } }
  /** Backwards compatible beep (countdown helpers in older call sites). */
  beep(high = false) { this.countdown(high ? 0 : 1); }
}

function softClip(k) {
  const n = 1024, curve = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(k * x) / Math.tanh(k); }
  return curve;
}

// ================================================================== procedural music
const NOTE = (n) => 440 * Math.pow(2, (n - 69) / 12); // MIDI -> Hz

/**
 * A tiny look-ahead step sequencer (16th notes). Two original themes:
 *  - menu: 92 BPM, laid-back pads, soft bass, light hats
 *  - race: 124 BPM, driving four-on-the-floor, bass on 8ths, arpeggio lead
 */
class Music {
  constructor(ctx, out, noiseBuf) {
    this.ctx = ctx;
    this.out = c(ctx, out);
    this.noiseBuf = noiseBuf;
    this.theme = null;
    this.step = 0;
    this.timer = null;
  }

  play(name) {
    if (name === this.theme) return;
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(0, t, 0.25); // fade out the old theme
    clearInterval(this.timer);
    this.theme = name;
    if (!name) return;
    setTimeout(() => {
      if (this.theme !== name) return;
      this.def = THEMES[name];
      this.step = 0;
      this.next = this.ctx.currentTime + 0.1;
      this.out.gain.setTargetAtTime(1, this.ctx.currentTime, 0.4);
      this.timer = setInterval(() => this._schedule(), 25);
    }, 700);
  }

  _schedule() {
    const d = this.def, spb = 60 / d.bpm / 4; // seconds per 16th
    while (this.next < this.ctx.currentTime + 0.15) {
      this._playStep(this.step, this.next, spb);
      this.next += spb;
      this.step = (this.step + 1) % (16 * d.chords.length);
    }
  }

  _playStep(step, t, spb) {
    const d = this.def, s = step % 16, bar = Math.floor(step / 16) % d.chords.length;
    const chord = d.chords[bar];
    if (d.kick[s]) this._kick(t);
    if (d.snare[s]) this._snare(t);
    if (d.hat[s]) this._hat(t, d.hat[s]);
    if (d.bass[s]) this._bass(t, NOTE(chord[0] - 12 + (d.bass[s] === 2 ? 12 : 0)), spb * (d.bassLen || 1.8));
    if (s === 0) this._pad(t, chord, spb * 16, d.padVol);
    if (d.arp && d.arp[s]) this._lead(t, NOTE(chord[d.arp[s] - 1] + 12), spb * 0.9);
  }

  _kick(t) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    g.gain.setValueAtTime(0.55, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    o.connect(g).connect(this.out);
    o.start(t); o.stop(t + 0.25);
  }

  _snare(t) {
    const c = this.ctx, n = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    n.buffer = this.noiseBuf; f.type = 'bandpass'; f.frequency.value = 1900; f.Q.value = 0.8;
    g.gain.setValueAtTime(0.22, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    n.connect(f).connect(g).connect(this.out);
    n.start(t, Math.random()); n.stop(t + 0.18);
    const o = c.createOscillator(), og = c.createGain();
    o.frequency.value = 190; og.gain.setValueAtTime(0.12, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    o.connect(og).connect(this.out); o.start(t); o.stop(t + 0.1);
  }

  _hat(t, v) {
    const c = this.ctx, n = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    n.buffer = this.noiseBuf; f.type = 'highpass'; f.frequency.value = 7500;
    g.gain.setValueAtTime(0.05 * v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    n.connect(f).connect(g).connect(this.out);
    n.start(t, Math.random()); n.stop(t + 0.06);
  }

  _bass(t, f, dur) {
    const c = this.ctx, o = c.createOscillator(), fl = c.createBiquadFilter(), g = c.createGain();
    o.type = 'sawtooth'; o.frequency.value = f;
    fl.type = 'lowpass'; fl.frequency.setValueAtTime(900, t); fl.frequency.exponentialRampToValueAtTime(220, t + dur); fl.Q.value = 4;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.16, t + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(fl).connect(g).connect(this.out);
    o.start(t); o.stop(t + dur + 0.02);
  }

  _pad(t, chord, dur, vol = 0.05) {
    const c = this.ctx, fl = c.createBiquadFilter(), g = c.createGain();
    fl.type = 'lowpass'; fl.frequency.value = 1400;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.3); g.gain.exponentialRampToValueAtTime(0.001, t + dur * 1.02);
    fl.connect(g).connect(this.out);
    for (const n of chord) for (const det of [-6, 6]) {
      const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = NOTE(n); o.detune.value = det;
      o.connect(fl); o.start(t); o.stop(t + dur * 1.05);
    }
  }

  _lead(t, f, dur) {
    const c = this.ctx, o = c.createOscillator(), fl = c.createBiquadFilter(), g = c.createGain();
    o.type = 'square'; o.frequency.value = f;
    fl.type = 'lowpass'; fl.frequency.value = 2600;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.045, t + 0.005); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(fl).connect(g).connect(this.out);
    o.start(t); o.stop(t + dur + 0.02);
  }
}

function c(ctx, out) { const g = ctx.createGain(); g.gain.value = 0; g.connect(out); return g; }

// chords as MIDI notes (A minor: Am – F – C – G, and a darker race variant)
const THEMES = {
  menu: {
    bpm: 92,
    chords: [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]],
    kick: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0],
    snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
    hat: [0, 0, 0.6, 0, 0, 0, 0.6, 0, 0, 0, 0.6, 0, 0, 0, 0.6, 0.3],
    bass: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 0],
    bassLen: 3.5,
    padVol: 0.05,
  },
  race: {
    bpm: 124,
    chords: [[57, 60, 64], [57, 60, 64], [53, 57, 60], [55, 59, 62]],
    kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1],
    hat: [0.4, 0, 1, 0, 0.4, 0, 1, 0, 0.4, 0, 1, 0, 0.4, 0, 1, 0.5],
    bass: [1, 0, 2, 0, 1, 0, 2, 0, 1, 0, 2, 0, 1, 0, 2, 1],
    bassLen: 1.6,
    padVol: 0.03,
    arp: [1, 0, 2, 3, 0, 2, 1, 0, 3, 0, 2, 0, 1, 3, 0, 2],
  },
};
