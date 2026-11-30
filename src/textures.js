// Procedural canvas textures. Everything in the game is generated at load time,
// so the build ships no binary assets and loads instantly.
import * as THREE from 'three';

export function makeRng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

function toTexture(c, { repeat = [1, 1], color = true, aniso = 4 } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  return t;
}

function grayNoise(g, w, h, count, rng, base, spread, alphaMin, alphaRange, maxSize = 2) {
  for (let i = 0; i < count; i++) {
    const v = Math.max(0, Math.min(255, base + (rng() - 0.5) * spread)) | 0;
    g.fillStyle = `rgba(${v},${v},${v + 3},${alphaMin + rng() * alphaRange})`;
    g.fillRect(rng() * w, rng() * h, 1 + rng() * maxSize, 1 + rng() * maxSize);
  }
}

/** Road surface: u runs across the road, v along it. Edge lines + centre dash baked in. */
export function asphalt(aniso) {
  const W = 512, H = 512;
  const [c, g] = canvas(W, H);
  const rng = makeRng(11);
  g.fillStyle = '#3d4046';
  g.fillRect(0, 0, W, H);
  grayNoise(g, W, H, 30000, rng, 62, 50, 0.25, 0.45);
  grayNoise(g, W, H, 1800, rng, 110, 40, 0.15, 0.25, 1);
  // darker racing-line wear
  for (const cx of [0.32, 0.68]) {
    const grd = g.createLinearGradient((cx - 0.12) * W, 0, (cx + 0.12) * W, 0);
    grd.addColorStop(0, 'rgba(0,0,0,0)');
    grd.addColorStop(0.5, 'rgba(10,10,14,0.22)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect((cx - 0.12) * W, 0, 0.24 * W, H);
  }
  g.fillStyle = '#ecebe4';
  g.fillRect(0.035 * W, 0, 0.022 * W, H);
  g.fillRect((1 - 0.057) * W, 0, 0.022 * W, H);
  g.fillRect(0.4925 * W, 0, 0.015 * W, 0.42 * H);
  // worn paint
  grayNoise(g, W, H, 2500, rng, 70, 30, 0.3, 0.4, 2);
  return toTexture(c, { aniso });
}

/** Ground palettes per track theme: base colour, speck colour ranges [min, span] per channel, blotches. */
const GROUND = {
  grass: { base: '#4c7f36', r: [55, 40], g: [110, 50], b: [35, 25], blot: ['40,80,30', '110,140,60'], tall: true },
  tropical: { base: '#5a9238', r: [70, 45], g: [125, 50], b: [35, 25], blot: ['50,95,30', '150,160,70'], tall: true },
  sand: { base: '#c48a55', r: [185, 50], g: [120, 45], b: [70, 35], blot: ['150,90,50', '225,175,120'], tall: false },
  beach: { base: '#e2cc9c', r: [215, 35], g: [195, 35], b: [150, 35], blot: ['200,180,135', '245,232,200'], tall: false },
  snow: { base: '#e6edf5', r: [215, 40], g: [225, 30], b: [238, 17], blot: ['196,210,228', '255,255,255'], tall: false },
};

export function grass(aniso, kind = 'grass') {
  const P = GROUND[kind] || GROUND.grass;
  const S = 256;
  const [c, g] = canvas(S, S);
  const rng = makeRng(3);
  g.fillStyle = P.base;
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 9000; i++) {
    const r = P.r[0] + rng() * P.r[1], gr = P.g[0] + rng() * P.g[1], b = P.b[0] + rng() * P.b[1];
    g.fillStyle = `rgba(${Math.min(255, r) | 0},${Math.min(255, gr) | 0},${Math.min(255, b) | 0},${0.35 + rng() * 0.4})`;
    g.fillRect(rng() * S, rng() * S, 1 + rng() * 2, (P.tall ? 2 : 1) + rng() * (P.tall ? 3 : 2));
  }
  for (let i = 0; i < 40; i++) {
    g.fillStyle = `rgba(${rng() < 0.5 ? P.blot[0] : P.blot[1]},0.12)`;
    g.beginPath();
    g.arc(rng() * S, rng() * S, 8 + rng() * 22, 0, Math.PI * 2);
    g.fill();
  }
  return toTexture(c, { aniso });
}

/** Mowed verge stripes running along the track (v axis). */
const VERGE = {
  mowed: ['#5a9440', '#4b8236', '30,70,25', '130,170,80'],
  sand: ['#d39c63', '#c98f58', '150,95,55', '235,190,135'],
  snow: ['#eef3f8', '#e1e9f2', '190,205,225', '255,255,255'],
};

export function mowed(aniso, kind = 'mowed') {
  const V = VERGE[kind] || VERGE.mowed;
  const [c, g] = canvas(64, 256);
  const rng = makeRng(5);
  g.fillStyle = V[0];
  g.fillRect(0, 0, 64, 128);
  g.fillStyle = V[1];
  g.fillRect(0, 128, 64, 128);
  for (let i = 0; i < 2500; i++) {
    g.fillStyle = `rgba(${rng() < 0.5 ? V[2] : V[3]},${0.15 + rng() * 0.25})`;
    g.fillRect(rng() * 64, rng() * 256, 1, 2 + rng() * 3);
  }
  return toTexture(c, { aniso });
}

export function kerb(aniso) {
  const [c, g] = canvas(32, 128);
  g.fillStyle = '#d42a2a';
  g.fillRect(0, 0, 32, 64);
  g.fillStyle = '#f4f4f0';
  g.fillRect(0, 64, 32, 64);
  g.fillStyle = 'rgba(0,0,0,0.12)';
  g.fillRect(0, 0, 3, 128);
  return toTexture(c, { aniso });
}

/** Barrier wall: u along the wall. Alternating blue / white panels with a red top band. */
const BARRIER = { blue: '#1f5fb8', orange: '#e0661f', teal: '#138a8a', red: '#c8202a' };

export function barrier(aniso, variant = 'blue') {
  const [c, g] = canvas(256, 64);
  g.fillStyle = '#f2f2ee';
  g.fillRect(0, 0, 256, 64);
  g.fillStyle = BARRIER[variant] || BARRIER.blue;
  g.fillRect(0, 0, 128, 64);
  g.fillStyle = '#c8202a';
  g.fillRect(0, 0, 256, 10);
  g.fillStyle = 'rgba(0,0,0,0.18)';
  g.fillRect(0, 54, 256, 10);
  g.fillRect(126, 0, 4, 64);
  g.fillRect(254, 0, 2, 64);
  return toTexture(c, { aniso });
}

/** Black / yellow chevron board. dir = 1 arrows point right, -1 point left. */
export function chevron(dir, aniso) {
  const [c, g] = canvas(256, 128);
  g.fillStyle = '#121418';
  g.fillRect(0, 0, 256, 128);
  g.fillStyle = '#ffcc1a';
  for (let k = 0; k < 3; k++) {
    const x0 = 40 + k * 70;
    g.beginPath();
    if (dir > 0) {
      g.moveTo(x0, 18); g.lineTo(x0 + 26, 18); g.lineTo(x0 + 62, 64);
      g.lineTo(x0 + 26, 110); g.lineTo(x0, 110); g.lineTo(x0 + 36, 64);
    } else {
      const xr = 256 - x0;
      g.moveTo(xr, 18); g.lineTo(xr - 26, 18); g.lineTo(xr - 62, 64);
      g.lineTo(xr - 26, 110); g.lineTo(xr, 110); g.lineTo(xr - 36, 64);
    }
    g.closePath();
    g.fill();
  }
  g.strokeStyle = '#ffcc1a';
  g.lineWidth = 6;
  g.strokeRect(3, 3, 250, 122);
  const t = toTexture(c, { aniso });
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

export function checker(aniso) {
  const [c, g] = canvas(256, 64);
  const n = 16, m = 4, cw = 256 / n, ch = 64 / m;
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    g.fillStyle = (i + j) % 2 ? '#111' : '#f5f5f5';
    g.fillRect(i * cw, j * ch, cw, ch);
  }
  return toTexture(c, { aniso });
}

/** 4x4 window grid on a white wall (tinted per-instance). */
export function windows(seed, aniso) {
  const S = 256;
  const [c, g] = canvas(S, S);
  const rng = makeRng(seed);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, S, S);
  grayNoise(g, S, S, 2500, rng, 220, 40, 0.15, 0.2);
  const cell = S / 4;
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    const lit = rng() < 0.18;
    const x = i * cell + cell * 0.16, y = j * cell + cell * 0.2;
    const w = cell * 0.68, h = cell * 0.56;
    const grd = g.createLinearGradient(x, y, x + w, y + h);
    if (lit) { grd.addColorStop(0, '#fff2c4'); grd.addColorStop(1, '#e7c77a'); }
    else { grd.addColorStop(0, '#5f7d9c'); grd.addColorStop(1, '#22324a'); }
    g.fillStyle = grd;
    g.fillRect(x, y, w, h);
    g.fillStyle = 'rgba(255,255,255,0.25)';
    g.fillRect(x, y, w * 0.35, h * 0.12);
    g.fillStyle = 'rgba(0,0,0,0.25)';
    g.fillRect(x, y + h, w, 3);
  }
  return toTexture(c, { aniso });
}

export function roof(aniso) {
  const [c, g] = canvas(128, 128);
  const rng = makeRng(9);
  g.fillStyle = '#8d8f93';
  g.fillRect(0, 0, 128, 128);
  grayNoise(g, 128, 128, 3000, rng, 140, 60, 0.2, 0.3);
  g.fillStyle = '#6d6f73';
  g.fillRect(20, 24, 30, 22);
  g.fillRect(74, 70, 26, 26);
  return toTexture(c, { aniso });
}

export function banner(text) {
  const [c, g] = canvas(1024, 128);
  g.fillStyle = '#0d1220';
  g.fillRect(0, 0, 1024, 128);
  const cw = 16;
  for (let i = 0; i < 1024 / cw; i++) for (let j = 0; j < 2; j++) {
    g.fillStyle = (i + j) % 2 ? '#111' : '#f2f2f2';
    g.fillRect(i * cw, j * cw, cw, cw);
    g.fillRect(i * cw, 128 - (j + 1) * cw, cw, cw);
  }
  g.fillStyle = (0 + 0) % 2 ? '#111' : '#f2f2f2';
  g.font = 'italic 900 62px "Segoe UI", system-ui, Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#ffffff';
  g.fillText(text, 512, 66);
  const t = toTexture(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

export function crowd() {
  const [c, g] = canvas(512, 128);
  const rng = makeRng(21);
  g.fillStyle = '#2a2f3a';
  g.fillRect(0, 0, 512, 128);
  const palette = ['#e63946', '#f1faee', '#a8dadc', '#457b9d', '#ffb703', '#fb8500', '#8ecae6', '#2a9d8f', '#e9c46a', '#ffffff'];
  for (let row = 0; row < 6; row++) {
    for (let i = 0; i < 64; i++) {
      const x = i * 8 + rng() * 3, y = 8 + row * 20 + rng() * 3;
      g.fillStyle = palette[(rng() * palette.length) | 0];
      g.fillRect(x, y + 5, 6, 9);
      g.fillStyle = rng() < 0.5 ? '#f1c27d' : '#8d5524';
      g.fillRect(x + 1, y, 4, 5);
    }
  }
  return toTexture(c);
}

export function radialGlow() {
  const [c, g] = canvas(64, 64);
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.3, 'rgba(255,255,255,0.55)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function blobShadow() {
  const [c, g] = canvas(128, 128);
  const grd = g.createRadialGradient(64, 64, 10, 64, 64, 64);
  grd.addColorStop(0, 'rgba(0,0,0,0.7)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

export function gravel(aniso) {
  const S = 256;
  const [c, g] = canvas(S, S);
  const rng = makeRng(31);
  g.fillStyle = '#c9b38a';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 14000; i++) {
    const v = 150 + rng() * 90;
    g.fillStyle = `rgba(${v | 0},${(v * 0.9) | 0},${(v * 0.72) | 0},${0.4 + rng() * 0.5})`;
    const s = 1 + rng() * 2.5;
    g.fillRect(rng() * S, rng() * S, s, s);
  }
  for (let i = 0; i < 1500; i++) {
    g.fillStyle = `rgba(90,75,55,${0.3 + rng() * 0.3})`;
    g.fillRect(rng() * S, rng() * S, 1.5, 1.5);
  }
  return toTexture(c, { aniso });
}

/** Fictional sponsor billboard. */
export function billboard(i) {
  const brands = [
    { bg: ['#0f1c3d', '#1b3a8a'], fg: '#ffffff', ac: '#ffcc1a', a: 'NITRO', b: 'FUEL' },
    { bg: ['#1a1a1a', '#3a3a3a'], fg: '#ffffff', ac: '#ff4d3a', a: 'APEX', b: 'TYRES' },
    { bg: ['#ffcc1a', '#ff9d1a'], fg: '#16110a', ac: '#16110a', a: 'VOLTA', b: 'ENERGY' },
    { bg: ['#0c3b2e', '#13795b'], fg: '#ffffff', ac: '#a6ffcb', a: 'SKYLINE', b: 'AUTO' },
    { bg: ['#e8eaee', '#c9cfd8'], fg: '#14161b', ac: '#d3122a', a: 'KINETIC', b: 'WATCHES' },
  ];
  const br = brands[i % brands.length];
  const [c, g] = canvas(1024, 256);
  const grd = g.createLinearGradient(0, 0, 1024, 256);
  grd.addColorStop(0, br.bg[0]);
  grd.addColorStop(1, br.bg[1]);
  g.fillStyle = grd;
  g.fillRect(0, 0, 1024, 256);
  g.fillStyle = br.ac;
  g.beginPath();
  g.moveTo(0, 256); g.lineTo(150, 0); g.lineTo(210, 0); g.lineTo(60, 256); g.closePath();
  g.fill();
  g.font = 'italic 900 132px "Segoe UI", system-ui, Arial, sans-serif';
  g.textBaseline = 'middle';
  g.fillStyle = br.fg;
  g.fillText(br.a, 250, 132);
  const w = g.measureText(br.a).width;
  g.font = 'italic 600 64px "Segoe UI", system-ui, Arial, sans-serif';
  g.fillStyle = br.ac;
  g.fillText(br.b, 270 + w, 150);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Braking marker board ("150" / "100" / "50"). */
export function markerBoard(text) {
  const [c, g] = canvas(128, 160);
  g.fillStyle = '#f4f4f0';
  g.fillRect(0, 0, 128, 160);
  g.strokeStyle = '#111';
  g.lineWidth = 10;
  g.strokeRect(5, 5, 118, 150);
  g.fillStyle = '#111';
  g.font = '900 64px "Segoe UI", system-ui, Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 64, 84);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function carbon() {
  const [c, g] = canvas(64, 64);
  g.fillStyle = '#161719';
  g.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 64; y += 8) for (let x = 0; x < 64; x += 8) {
    const odd = ((x + y) / 8) % 2;
    const grd = odd ? g.createLinearGradient(x, y, x + 8, y) : g.createLinearGradient(x, y, x, y + 8);
    grd.addColorStop(0, '#111214');
    grd.addColorStop(0.5, '#2c2f34');
    grd.addColorStop(1, '#111214');
    g.fillStyle = grd;
    g.fillRect(x, y, 8, 8);
  }
  const t = toTexture(c, { repeat: [6, 6] });
  return t;
}

/** Racing roundel with a number, used on doors. */
export function roundel(num, color = '#ffffff') {
  const [c, g] = canvas(128, 128);
  g.fillStyle = color;
  g.beginPath(); g.arc(64, 64, 60, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#111';
  g.font = 'italic 900 78px "Segoe UI", system-ui, Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(num), 64, 68);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Side decals (transparent canvas, drawn facing +z of a plane; length runs along u). */
export function decal(kind) {
  const [c, g] = canvas(512, 128);
  g.clearRect(0, 0, 512, 128);
  if (kind === 'checker') {
    const s = 16;
    for (let x = 0; x < 512; x += s) for (let y = 40; y < 104; y += s) {
      const fade = Math.min(1, (512 - x) / 260);
      g.fillStyle = ((x + y) / s) % 2 ? `rgba(20,20,20,${0.95 * fade})` : `rgba(250,250,250,${0.95 * fade})`;
      g.fillRect(x, y, s, s);
    }
  } else if (kind === 'livery') {
    g.fillStyle = 'rgba(255,255,255,0.95)';
    g.beginPath(); g.moveTo(0, 50); g.lineTo(512, 18); g.lineTo(512, 40); g.lineTo(0, 76); g.closePath(); g.fill();
    g.fillStyle = 'rgba(255,204,26,0.95)';
    g.beginPath(); g.moveTo(0, 84); g.lineTo(512, 50); g.lineTo(512, 62); g.lineTo(0, 98); g.closePath(); g.fill();
    // (no lettering: the decal is mirrored on the right-hand side so the graphic sweeps backwards on both)
    g.fillStyle = 'rgba(20,20,24,0.85)';
    for (let k = 0; k < 4; k++) { const x = 330 + k * 30; g.beginPath(); g.moveTo(x, 104); g.lineTo(x + 18, 104); g.lineTo(x + 30, 88); g.lineTo(x + 12, 88); g.closePath(); g.fill(); }
  } else if (kind === 'flames') {
    const grd = g.createLinearGradient(0, 0, 512, 0);
    grd.addColorStop(0, 'rgba(255,240,120,1)');
    grd.addColorStop(0.35, 'rgba(255,150,20,1)');
    grd.addColorStop(0.8, 'rgba(230,40,20,0.95)');
    grd.addColorStop(1, 'rgba(200,20,20,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.moveTo(0, 30);
    const tips = [[120, 10, 70], [200, 22, 60], [290, 6, 78], [380, 26, 64], [470, 14, 80]];
    let px = 0;
    for (const [x, y, back] of tips) { g.quadraticCurveTo(px + (x - px) * 0.6, 60, x, y); g.quadraticCurveTo(x - 20, back, x - 8, back + 10); px = x - 8; }
    g.lineTo(512, 70);
    for (const [x, y] of tips.slice().reverse()) g.quadraticCurveTo(x, 120 - y * 0.6, x - 40, 100 - y * 0.3);
    g.lineTo(0, 100);
    g.closePath();
    g.fill();
    g.strokeStyle = 'rgba(120,10,0,0.6)';
    g.lineWidth = 3;
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function plate() {
  const [c, g] = canvas(128, 32);
  g.fillStyle = '#f4f1e6';
  g.fillRect(0, 0, 128, 32);
  g.strokeStyle = '#222';
  g.lineWidth = 3;
  g.strokeRect(2, 2, 124, 28);
  g.fillStyle = '#1a1a1a';
  g.font = 'bold 22px monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('TC 2026', 64, 17);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
