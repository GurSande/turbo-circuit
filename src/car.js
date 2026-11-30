// Procedural car catalogue. Every car faces +z, +x is the car's left, y up, units in metres.
// A car is described by a side profile (body + cabin), wheel / spoiler options and a stat block;
// CarModel turns that description into meshes and animates wheels, lights and body roll.
import * as THREE from 'three';
import * as TX from './textures.js';
import { clamp, CAR_SPEC } from './physics.js';
import { ITEM, DEFAULT_LOOK, normalizeLook } from './catalog.js';

export const CAR_COLORS = [
  { name: 'Racing Red', hex: 0xd3122a },
  { name: 'Volt Yellow', hex: 0xf5c21b },
  { name: 'Ocean Blue', hex: 0x1d5fd6 },
  { name: 'Lime', hex: 0x55c23a },
  { name: 'Pearl White', hex: 0xeef0f2 },
  { name: 'Midnight', hex: 0x1a1d24 },
  { name: 'Sunset Orange', hex: 0xff6a13 },
  { name: 'Ultraviolet', hex: 0x7b3fe4 },
];

// Order = garage order. category: starter | sports | muscle | super (prices / unlocks in catalog.js).
export const CAR_TYPES = [
  {
    id: 'pico', name: 'Pico S', tagline: 'Zippy city runabout', number: 3, category: 'starter',
    stats: { speed: 4, accel: 5, handling: 6 },
    physics: { maxSpeed: 49, engineAccel: 13.8, maxLatAccel: 22.5, steerSpeed: 5 },
    body: { zf: 1.75, zr: -1.7, bottom: 0.36, noseLow: 0.58, noseTop: 0.82, hoodZ: 1.05, hoodY: 0.95,
      midZ: -1.2, midY: 1.0, deckZ: -1.5, deckY: 1.02, tailTop: 0.95, axleF: 1.12, axleR: -1.12, width: 1.72 },
    cabin: { a: [1.05, 0.93], b: [0.45, 1.5], peak: [-0.4, 1.6], c: [-1.32, 1.5], d: [-1.6, 1.0], width: 1.52 },
    wheelR: 0.32, rim: { spokes: 4, color: 0xd5d9de }, spoiler: 'none', extras: ['twotone'],
  },
  {
    id: 'kestrel', name: 'Kestrel RS', tagline: 'Rally-bred hot hatch', number: 23, category: 'starter',
    stats: { speed: 5, accel: 6, handling: 7 },
    physics: { maxSpeed: 51, engineAccel: 14.5, maxLatAccel: 23.5, driftGrip: 2.6, steerSpeed: 5 },
    body: { zf: 1.98, zr: -1.9, bottom: 0.36, noseLow: 0.6, noseTop: 0.84, hoodZ: 0.9, hoodY: 0.98,
      midZ: -1.2, midY: 1.0, deckZ: -1.7, deckY: 1.02, tailTop: 0.92, axleF: 1.2, axleR: -1.2, width: 1.84 },
    cabin: { a: [0.95, 0.95], b: [0.35, 1.42], peak: [-0.5, 1.5], c: [-1.55, 1.42], d: [-1.84, 1.0], width: 1.52 },
    wheelR: 0.35, rim: { spokes: 7, color: 0xf2f2f2 }, spoiler: 'roof', extras: ['roundel', 'rally-lights', 'mudflaps'],
  },
  {
    id: 'vortex', name: 'Vortex GT', tagline: 'Balanced grand tourer', number: 7, category: 'sports',
    stats: { speed: 7, accel: 7, handling: 7 },
    physics: { maxSpeed: 58, engineAccel: 15, maxLatAccel: 24.8 },
    body: { zf: 2.3, zr: -2.22, bottom: 0.34, noseLow: 0.52, noseTop: 0.76, hoodZ: 0.75, hoodY: 0.95,
      midZ: -0.9, midY: 0.98, deckZ: -1.95, deckY: 1.0, tailTop: 0.78, axleF: 1.3, axleR: -1.3, width: 1.86 },
    cabin: { a: [0.8, 0.9], b: [0.08, 1.28], peak: [-0.4, 1.4], c: [-1.2, 1.28], d: [-1.88, 0.96], width: 1.46 },
    wheelR: 0.36, rim: { spokes: 5, color: 0xa7adb5 }, spoiler: 'wing', extras: ['vents'],
  },
  {
    id: 'sierra', name: 'Sierra GTS', tagline: 'Long-hood classic coupe', number: 12, category: 'sports',
    stats: { speed: 7, accel: 6, handling: 8 },
    physics: { maxSpeed: 57.5, engineAccel: 14.8, maxLatAccel: 25.3 },
    body: { zf: 2.35, zr: -2.2, bottom: 0.34, noseLow: 0.5, noseTop: 0.72, hoodZ: 0.3, hoodY: 0.92,
      midZ: -0.9, midY: 0.96, deckZ: -1.95, deckY: 0.98, tailTop: 0.8, axleF: 1.45, axleR: -1.25, width: 1.84 },
    cabin: { a: [0.35, 0.9], b: [-0.3, 1.25], peak: [-0.85, 1.34], c: [-1.3, 1.22], d: [-2.0, 0.97], width: 1.42 },
    wheelR: 0.35, rim: { spokes: 10, color: 0xb9bec6 }, spoiler: 'duck', extras: ['vents'],
  },
  {
    id: 'brute', name: 'Brute V8', tagline: 'Muscle with a temper', number: 88, category: 'muscle',
    stats: { speed: 8, accel: 9, handling: 7 },
    physics: { maxSpeed: 60.5, engineAccel: 17, maxLatAccel: 24.2, grip: 8.5, driftGrip: 2.0 },
    body: { zf: 2.45, zr: -2.4, bottom: 0.36, noseLow: 0.62, noseTop: 0.9, hoodZ: 0.55, hoodY: 1.0,
      midZ: -1.0, midY: 1.02, deckZ: -2.1, deckY: 1.04, tailTop: 0.86, axleF: 1.42, axleR: -1.42, width: 1.96 },
    cabin: { a: [0.6, 0.98], b: [0.0, 1.38], peak: [-0.55, 1.46], c: [-1.15, 1.38], d: [-1.75, 1.02], width: 1.5 },
    wheelR: 0.38, rim: { spokes: 6, color: 0x2a2c31 }, spoiler: 'lip', extras: ['stripes', 'scoop', 'quad-exhaust'],
  },
  {
    id: 'bandit', name: 'Bandit 70', tagline: 'Seventies fastback brawler', number: 70, category: 'muscle',
    stats: { speed: 9, accel: 9, handling: 6 },
    physics: { maxSpeed: 62, engineAccel: 16.8, maxLatAccel: 24, grip: 8.2, driftGrip: 1.9 },
    body: { zf: 2.5, zr: -2.45, bottom: 0.38, noseLow: 0.66, noseTop: 0.88, hoodZ: 0.45, hoodY: 0.97,
      midZ: -0.7, midY: 1.0, deckZ: -2.2, deckY: 1.02, tailTop: 0.9, axleF: 1.5, axleR: -1.45, width: 1.98 },
    cabin: { a: [0.5, 0.95], b: [-0.15, 1.33], peak: [-0.6, 1.39], c: [-1.0, 1.33], d: [-2.25, 1.0], width: 1.5 },
    wheelR: 0.37, rim: { spokes: 6, color: 0xc9ced6 }, spoiler: 'duck', extras: ['scoop', 'vents', 'quad-exhaust'],
  },
  {
    id: 'zephyr', name: 'Zephyr R', tagline: 'Wind-tunnel hypercar', number: 1, category: 'super',
    stats: { speed: 10, accel: 8, handling: 9 },
    physics: { maxSpeed: 64, engineAccel: 15.2, maxLatAccel: 26.5 },
    body: { zf: 2.4, zr: -2.3, bottom: 0.3, noseLow: 0.44, noseTop: 0.7, hoodZ: 1.0, hoodY: 0.86,
      midZ: -0.6, midY: 0.92, deckZ: -2.0, deckY: 0.96, tailTop: 0.82, axleF: 1.38, axleR: -1.4, width: 1.98 },
    cabin: { a: [1.05, 0.84], b: [0.25, 1.17], peak: [-0.3, 1.24], c: [-0.85, 1.16], d: [-1.95, 0.92], width: 1.4 },
    wheelR: 0.34, rim: { spokes: 10, color: 0xd9dde3 }, spoiler: 'big', extras: ['tailbar', 'vents', 'center-exhaust'],
  },
  {
    id: 'nova', name: 'Nova X', tagline: 'Mid-engine wedge supercar', number: 9, category: 'super',
    stats: { speed: 9, accel: 9, handling: 9 },
    physics: { maxSpeed: 63, engineAccel: 16.2, maxLatAccel: 26.2 },
    body: { zf: 2.35, zr: -2.35, bottom: 0.28, noseLow: 0.38, noseTop: 0.66, hoodZ: 1.25, hoodY: 0.84,
      midZ: -0.9, midY: 0.95, deckZ: -2.05, deckY: 0.98, tailTop: 0.85, axleF: 1.42, axleR: -1.45, width: 2.02 },
    cabin: { a: [1.2, 0.82], b: [0.45, 1.13], peak: [-0.1, 1.19], c: [-0.55, 1.12], d: [-1.6, 0.94], width: 1.38 },
    wheelR: 0.33, rim: { spokes: 7, color: 0x2b2e34 }, spoiler: 'wing', extras: ['tailbar', 'vents', 'center-exhaust', 'sideintake'],
  },
];
export const CAR_IDS_ALL = CAR_TYPES.map((t) => t.id);

export function carType(id) {
  return CAR_TYPES.find((t) => t.id === id) || CAR_TYPES[0];
}

/** Physics spec for a car type (stats + its real dimensions). */
export function specFor(id) {
  const t = carType(id);
  const b = t.body;
  return {
    ...CAR_SPEC,
    ...t.physics,
    wheelBase: b.axleF - b.axleR,
    wheelRadius: t.wheelR,
    halfLength: (b.zf - b.zr) / 2,
    halfWidth: b.width / 2,
    circleOffset: Math.max(0.9, (b.zf - b.zr) / 2 - 1.0),
  };
}

// ------------------------------------------------------------------ geometry helpers
function bodyShape(b, wheelR) {
  const arch = wheelR + 0.1;
  const s = new THREE.Shape();
  s.moveTo(b.zr + 0.06, b.bottom);
  s.lineTo(b.axleR - arch, b.bottom);
  s.lineTo(b.axleR - arch, wheelR);
  s.absarc(b.axleR, wheelR, arch, Math.PI, 0, true);
  s.lineTo(b.axleR + arch, b.bottom);
  s.lineTo(b.axleF - arch, b.bottom);
  s.lineTo(b.axleF - arch, wheelR);
  s.absarc(b.axleF, wheelR, arch, Math.PI, 0, true);
  s.lineTo(b.axleF + arch, b.bottom);
  s.lineTo(b.zf - 0.14, b.bottom);
  s.quadraticCurveTo(b.zf + 0.02, b.bottom + 0.02, b.zf, b.noseLow);
  s.quadraticCurveTo(b.zf - 0.03, b.noseTop, b.zf - 0.25, b.noseTop + 0.02);
  s.lineTo(b.hoodZ, b.hoodY);
  s.lineTo(b.midZ, b.midY);
  s.lineTo(b.deckZ, b.deckY);
  s.quadraticCurveTo(b.zr + 0.02, b.deckY - 0.02, b.zr, b.tailTop);
  s.lineTo(b.zr + 0.06, b.bottom);
  return s;
}

function cabinShape(c) {
  const s = new THREE.Shape();
  s.moveTo(c.a[0], c.a[1]);
  s.lineTo(c.b[0], c.b[1]);
  s.quadraticCurveTo(c.peak[0], c.peak[1], c.c[0], c.c[1]);
  s.lineTo(c.d[0], c.d[1]);
  s.lineTo(c.a[0], c.a[1]);
  return s;
}

function extrude(shape, width, bevel, segments = 3) {
  const depth = Math.max(0.01, width - bevel.t * 2);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness: bevel.t, bevelSize: bevel.s,
    bevelSegments: segments, curveSegments: 18,
  });
  g.translate(0, 0, -depth / 2);
  g.rotateY(-Math.PI / 2); // shape x -> world z, extrusion -> world x
  g.computeVertexNormals();
  return g;
}

function quad(a, b, c, d) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c, ...a, ...c, ...d], 3));
  g.computeVertexNormals();
  return g;
}

/** Glass quad along a cabin edge p0->p1 (z,y), pushed out along the edge normal. */
function edgeGlass(p0, p1, halfW0, halfW1, push) {
  const dz = p1[0] - p0[0], dy = p1[1] - p0[1];
  const len = Math.hypot(dz, dy);
  const nz = dy / len, ny = -dz / len; // outward for both windshield (a->b) and rear glass (c->d)
  const inset = 0.07;
  const z0 = p0[0] + (dz / len) * inset * len * 0.6 + nz * push, y0 = p0[1] + (dy / len) * inset * len * 0.6 + ny * push;
  const z1 = p1[0] - (dz / len) * inset * len * 0.6 + nz * push, y1 = p1[1] - (dy / len) * inset * len * 0.6 + ny * push;
  return quad([halfW0, y0, z0], [-halfW0, y0, z0], [-halfW1, y1, z1], [halfW1, y1, z1]);
}

/** y of the body's top line at a given z (for placing parts on the hood / deck). */
function topAt(b, z) {
  const pts = [[b.zf - 0.25, b.noseTop + 0.02], [b.hoodZ, b.hoodY], [b.midZ, b.midY], [b.deckZ, b.deckY]];
  for (let i = 0; i < pts.length - 1; i++) {
    const [z0, y0] = pts[i], [z1, y1] = pts[i + 1];
    if (z <= z0 && z >= z1) return y0 + ((y1 - y0) * (z - z0)) / (z1 - z0);
  }
  return b.deckY;
}

// shared materials (created lazily so the module can load before a renderer exists)
let SHARED = null;
function shared() {
  if (SHARED) return SHARED;
  const glowTex = TX.radialGlow();
  SHARED = {
    glowTex,
    glass: new THREE.MeshPhysicalMaterial({ color: 0x0b1119, metalness: 0.3, roughness: 0.04, clearcoat: 1, side: THREE.DoubleSide }),
    black: new THREE.MeshStandardMaterial({ color: 0x0f1013, roughness: 0.55, metalness: 0.3 }),
    carbon: new THREE.MeshStandardMaterial({ map: TX.carbon(), roughness: 0.35, metalness: 0.4 }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xe3e7ec, roughness: 0.12, metalness: 1 }),
    tire: new THREE.MeshStandardMaterial({ color: 0x17171a, roughness: 0.88 }),
    disc: new THREE.MeshStandardMaterial({ color: 0x6d7075, roughness: 0.35, metalness: 0.9 }),
    caliper: new THREE.MeshStandardMaterial({ color: 0xd61f1f, roughness: 0.4, metalness: 0.2 }),
    plate: new THREE.MeshBasicMaterial({ map: TX.plate() }),
    blob: new THREE.MeshBasicMaterial({ map: TX.blobShadow(), transparent: true, depthWrite: false, opacity: 0.9 }),
    white: new THREE.MeshStandardMaterial({ color: 0xf4f5f7, roughness: 0.3, metalness: 0.1 }),
  };
  return SHARED;
}

const FINISH = {
  f_gloss: { metalness: 0.3, roughness: 0.34, clearcoat: 1, clearcoatRoughness: 0.08 },
  f_metallic: { metalness: 0.78, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.12 },
  f_matte: { metalness: 0.1, roughness: 0.78, clearcoat: 0, clearcoatRoughness: 1 },
  f_pearl: { metalness: 0.45, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.05, iridescence: 0.8, iridescenceIOR: 1.5 },
  f_chrome: { metalness: 1, roughness: 0.07, clearcoat: 1, clearcoatRoughness: 0.03 },
};

/**
 * Resolve a customisation look (catalog item ids, see catalog.js) for a car type into render
 * parameters. Accepts a plain colour number for backwards compatibility.
 */
export function resolveLook(type, look) {
  const L = typeof look === 'number' ? { ...DEFAULT_LOOK, color: null, hex: look } : normalizeLook(look || {});
  const wheel = ITEM[L.wheel];
  const rim = ITEM[L.rim];
  const sp = ITEM[L.spoiler];
  return {
    color: L.hex != null ? L.hex : ITEM[L.color].hex,
    finish: FINISH[L.finish] || FINISH.f_gloss,
    chrome: L.finish === 'f_chrome',
    spokes: wheel && wheel.spokes ? wheel.spokes : type.rim.spokes,
    wheelStyle: wheel && wheel.style ? wheel.style : 'classic',
    rimColor: rim && rim.hex != null ? rim.hex : type.rim.color,
    spoiler: L.spoiler === 's_stock' ? type.spoiler : L.spoiler === 's_none' ? 'none' : sp.kind,
    decal: L.decal,
  };
}

export class CarModel {
  constructor(typeId = 'vortex', look = CAR_COLORS[0].hex) {
    this.type = carType(typeId);
    this.look = resolveLook(this.type, look);
    this.root = new THREE.Group();
    this.root.name = 'car';
    this.body = new THREE.Group();
    this.root.add(this.body);
    this.wheels = [];
    this._geos = [];
    this._mats = [];
    this._build(this.look.color);
  }

  _geo(g) { this._geos.push(g); return g; }
  _mat(m) { this._mats.push(m); return m; }

  _build(color) {
    const T = this.type, b = T.body, c = T.cabin, S = shared(), LK = this.look;
    this.paint = this._mat(new THREE.MeshPhysicalMaterial({ color, envMapIntensity: LK.chrome ? 1.2 : 0.8, ...LK.finish }));
    this.headMat = this._mat(new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xeaf3ff, emissiveIntensity: 2.2 }));
    this.tailMat = this._mat(new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff1010, emissiveIntensity: 0.8 }));
    this.revMat = this._mat(new THREE.MeshStandardMaterial({ color: 0xdddddd, emissive: 0xffffff, emissiveIntensity: 0 }));

    const add = (geo, mat, x = 0, y = 0, z = 0, parent = this.body) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      parent.add(m);
      return m;
    };
    const box = (w, h, d) => this._geo(new THREE.BoxGeometry(w, h, d));
    const W = b.width;

    // shell + cabin
    add(this._geo(extrude(bodyShape(b, T.wheelR), W, { t: 0.12, s: 0.06 })), this.paint);
    const roofMat = T.extras.includes('twotone') ? this._mat(new THREE.MeshPhysicalMaterial({ color: 0xf4f5f7, metalness: 0.2, roughness: 0.3, clearcoat: 1 })) : this.paint;
    add(this._geo(extrude(cabinShape(c), c.width, { t: 0.08, s: 0.05 })), roofMat);

    // glass
    const push = 0.065;
    const hw = c.width / 2;
    add(this._geo(edgeGlass(c.a, c.b, hw - 0.1, hw - 0.16, push)), S.glass).castShadow = false;
    add(this._geo(edgeGlass(c.c, c.d, hw - 0.16, hw - 0.1, push)), S.glass).castShadow = false;
    {
      const pts = cabinShape(c).getPoints(10);
      let cz = 0, cy = 0;
      pts.forEach((p) => { cz += p.x; cy += p.y; });
      cz /= pts.length; cy /= pts.length;
      const base = Math.max(c.a[1], c.d[1]) + 0.07;
      const sh = new THREE.Shape(pts.map((p) => new THREE.Vector2(
        cz + (p.x - cz) * 0.86,
        Math.max(base, cy + (p.y - cy) * 0.86),
      )));
      const g = this._geo(new THREE.ShapeGeometry(sh));
      g.rotateY(-Math.PI / 2);
      const r = add(g, S.glass, -(hw + 0.003), 0, 0);
      const l = add(g, S.glass, hw + 0.003, 0, 0);
      l.scale.x = -1;
      r.castShadow = l.castShadow = false;
      // B-pillar
      add(box(0.02, (c.b[1] - base) * 0.8, 0.09), S.black, -(hw + 0.006), base + (c.b[1] - base) * 0.4, (c.b[0] + c.c[0]) / 2);
      add(box(0.02, (c.b[1] - base) * 0.8, 0.09), S.black, hw + 0.006, base + (c.b[1] - base) * 0.4, (c.b[0] + c.c[0]) / 2);
    }

    // front: splitter, grille, lights
    const headY = (b.noseLow + b.noseTop) / 2 + 0.03;
    add(box(W - 0.3, 0.05, 0.36), S.carbon, 0, b.bottom - 0.02, b.zf - 0.2);
    add(box(W * 0.48, 0.12, 0.06), S.black, 0, b.noseLow - 0.05, b.zf + 0.02);
    for (const sx of [-1, 1]) {
      const hl = add(box(0.42, 0.1, 0.14), this.headMat, sx * (W / 2 - 0.36), headY, b.zf - 0.06);
      hl.rotation.y = sx * -0.25;
      add(box(0.36, 0.025, 0.05), this.headMat, sx * (W / 2 - 0.4), headY - 0.1, b.zf - 0.02); // DRL strip
    }
    // rear: lights, diffuser, plate, exhausts
    const tailY = b.tailTop - 0.03;
    if (T.extras.includes('tailbar')) {
      add(box(W - 0.32, 0.08, 0.12), this.tailMat, 0, tailY, b.zr - 0.07);
    } else {
      for (const sx of [-1, 1]) add(box(0.52, 0.13, 0.12), this.tailMat, sx * (W / 2 - 0.4), tailY, b.zr - 0.07);
    }
    add(box(0.2, 0.07, 0.1), this.revMat, 0, tailY - 0.13, b.zr - 0.06);
    add(box(W - 0.36, 0.16, 0.22), S.carbon, 0, b.bottom + 0.04, b.zr + 0.08);
    const plate = add(this._geo(new THREE.PlaneGeometry(0.52, 0.13)), S.plate, 0, (b.bottom + b.tailTop) / 2, b.zr - 0.035);
    plate.rotation.y = Math.PI;
    plate.castShadow = false;
    const pipe = this._geo(new THREE.CylinderGeometry(0.06, 0.07, 0.22, 14));
    pipe.rotateX(Math.PI / 2);
    const pipes = T.extras.includes('quad-exhaust') ? [-0.5, -0.36, 0.36, 0.5] : T.extras.includes('center-exhaust') ? [-0.08, 0.08] : [-0.4, 0.4];
    for (const sx of pipes) add(pipe, S.chrome, sx, b.bottom + 0.06, b.zr + 0.02);
    this.exhaustLocal = pipes.map((sx) => [sx, b.bottom + 0.06, b.zr - 0.12]);
    // boost flames (hidden until a power-up is active)
    this.flames = [];
    for (const sx of pipes) {
      const fl = new THREE.Sprite(this._mat(new THREE.SpriteMaterial({
        map: S.glowTex, color: 0x6fb8ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0,
      })));
      fl.position.set(sx, b.bottom + 0.06, b.zr - 0.35);
      fl.scale.set(0.5, 0.5, 1);
      fl.visible = false;
      this.body.add(fl);
      this.flames.push(fl);
    }

    // spoilers (stock or customised)
    const spoiler = LK.spoiler;
    if (spoiler === 'wing' || spoiler === 'big') {
      const big = spoiler === 'big';
      const y = b.deckY + (big ? 0.42 : 0.24);
      const z = b.deckZ + (big ? -0.05 : 0.0);
      add(box(W - (big ? 0.0 : 0.16), 0.05, big ? 0.46 : 0.34), S.carbon, 0, y, z).rotation.x = -0.08;
      for (const sx of [-1, 1]) {
        add(box(0.06, y - b.deckY + 0.02, 0.16), S.carbon, sx * 0.5, (y + b.deckY) / 2, z);
        if (big) add(box(0.04, 0.24, 0.52), S.carbon, sx * (W / 2), y + 0.04, z);
      }
    } else if (spoiler === 'lip') {
      add(box(W - 0.3, 0.06, 0.18), this.paint, 0, b.deckY + 0.04, b.zr + 0.18).rotation.x = -0.3;
    } else if (spoiler === 'duck') {
      const d = add(box(W - 0.24, 0.09, 0.42), this.paint, 0, b.deckY + 0.07, b.zr + 0.32);
      d.rotation.x = -0.32;
    } else if (spoiler === 'roof') {
      add(box(c.width - 0.1, 0.05, 0.36), S.carbon, 0, c.c[1] + 0.05, c.c[0] - 0.1).rotation.x = 0.2;
    }

    // decals
    const sideLen = Math.max(0.8, b.axleF - b.axleR - 2 * (T.wheelR + 0.16));
    const sideZ = (b.axleF + b.axleR) / 2;
    if (['d_checker', 'd_livery', 'd_flames'].includes(LK.decal)) {
      const tex = TX.decal(LK.decal.slice(2));
      const dm = this._mat(new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
      const pg = this._geo(new THREE.PlaneGeometry(sideLen + 0.5, (sideLen + 0.5) / 4));
      for (const sx of [-1, 1]) {
        const m = add(pg, dm, sx * (W / 2 + 0.006), b.bottom + 0.36, sideZ);
        m.rotation.y = sx * Math.PI / 2;
        if (sx < 0) m.scale.x = -1; // flames / livery point forward on both sides
        m.castShadow = false;
        m.renderOrder = 2;
      }
    }
    if (LK.decal === 'd_number' && !T.extras.includes('roundel')) {
      const rm = this._mat(new THREE.MeshBasicMaterial({ map: TX.roundel(T.number), transparent: true }));
      const pg = this._geo(new THREE.PlaneGeometry(0.42, 0.42));
      for (const sx of [-1, 1]) {
        const m = add(pg, rm, sx * (W / 2 + 0.004), b.bottom + 0.32, sideZ - 0.05);
        m.rotation.y = sx * Math.PI / 2;
        m.castShadow = false;
      }
    }
    if (LK.decal === 'd_stripes' && !T.extras.includes('stripes')) {
      for (const sx of [-0.2, 0.2]) {
        const g = this._geo(extrude(bodyShape(b, T.wheelR), 0.2, { t: 0.02, s: 0.06 }, 1));
        const m = add(g, S.white, sx, 0, 0);
        m.scale.set(1, 1.012, 1.004);
        m.castShadow = false;
      }
    }

    // extras
    if (T.extras.includes('sideintake')) {
      for (const sx of [-1, 1]) add(box(0.04, 0.22, 0.5), S.black, sx * (W / 2 + 0.003), b.bottom + 0.36, b.axleR + T.wheelR + 0.45);
    }
    if (T.extras.includes('stripes')) {
      for (const sx of [-0.2, 0.2]) {
        const g = this._geo(extrude(bodyShape(b, T.wheelR), 0.2, { t: 0.02, s: 0.06 }, 1));
        const m = add(g, S.white, sx, 0, 0);
        m.scale.set(1, 1.012, 1.004);
        m.castShadow = false;
      }
    }
    if (T.extras.includes('scoop')) {
      const z = (b.zf - 0.25 + b.hoodZ) / 2;
      const slope = Math.atan2(b.hoodY - b.noseTop, b.zf - 0.25 - b.hoodZ);
      const sc = add(box(0.55, 0.12, 0.7), this.paint, 0, topAt(b, z) + 0.06, z);
      sc.rotation.x = slope;
      add(box(0.42, 0.07, 0.03), S.black, 0, topAt(b, z) + 0.08, z + 0.34).rotation.x = slope;
    }
    if (T.extras.includes('vents')) {
      for (const sx of [-1, 1]) add(box(0.03, 0.14, 0.42), S.black, sx * (W / 2 + 0.002), b.bottom + 0.3, b.axleF - 0.75);
    }
    if (T.extras.includes('roundel')) {
      const rm = this._mat(new THREE.MeshBasicMaterial({ map: TX.roundel(T.number), transparent: true }));
      const pg = this._geo(new THREE.PlaneGeometry(0.42, 0.42));
      for (const sx of [-1, 1]) {
        const m = add(pg, rm, sx * (W / 2 + 0.004), b.bottom + 0.32, (b.axleF + b.axleR) / 2 - 0.05);
        m.rotation.y = sx * Math.PI / 2;
        m.castShadow = false;
      }
    }
    if (T.extras.includes('rally-lights')) {
      add(box(c.width - 0.2, 0.05, 0.08), S.black, 0, c.b[1] + 0.06, c.b[0] - 0.05);
      const lg = this._geo(new THREE.CylinderGeometry(0.075, 0.075, 0.06, 14));
      lg.rotateX(Math.PI / 2);
      for (const sx of [-0.45, -0.15, 0.15, 0.45]) add(lg, this.headMat, sx, c.b[1] + 0.13, c.b[0] - 0.02);
    }
    if (T.extras.includes('mudflaps')) {
      for (const sx of [-1, 1]) add(box(0.3, 0.2, 0.02), S.black, sx * (W / 2 - 0.2), b.bottom + 0.02, b.axleR - T.wheelR - 0.12);
    }
    // mirrors + side skirts
    for (const sx of [-1, 1]) {
      add(box(0.16, 0.09, 0.18), this.paint, sx * (c.width / 2 + 0.17), c.a[1] + 0.12, c.a[0] - 0.25);
      add(box(0.05, 0.08, b.axleF - b.axleR - 2 * (T.wheelR + 0.15)), S.carbon, sx * (W / 2 + 0.005), b.bottom + 0.02, (b.axleF + b.axleR) / 2);
    }

    // glow sprites
    this.tailGlow = [];
    for (const sx of [-1, 1]) {
      const sp = new THREE.Sprite(this._mat(new THREE.SpriteMaterial({
        map: S.glowTex, color: 0xff2a2a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.25,
      })));
      sp.scale.set(0.9, 0.55, 1);
      sp.position.set(sx * (W / 2 - 0.4), tailY, b.zr - 0.1);
      this.body.add(sp);
      this.tailGlow.push(sp);
    }
    for (const sx of [-1, 1]) {
      const sp = new THREE.Sprite(this._mat(new THREE.SpriteMaterial({
        map: S.glowTex, color: 0xdfeeff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.35,
      })));
      sp.scale.set(0.8, 0.5, 1);
      sp.position.set(sx * (W / 2 - 0.36), headY, b.zf + 0.08);
      this.body.add(sp);
    }

    const blob = new THREE.Mesh(this._geo(new THREE.PlaneGeometry(W + 0.8, b.zf - b.zr + 0.9)), S.blob);
    blob.rotation.x = -Math.PI / 2;
    blob.position.y = 0.06;
    blob.renderOrder = 1;
    this.root.add(blob);

    this._buildWheels();
  }

  _buildWheels() {
    const T = this.type, b = T.body, S = shared(), R = T.wheelR;
    const w = 0.3, rimR = R * 0.68;
    // rounded tyre via lathe (axis = y, then rotated onto x)
    const prof = [
      new THREE.Vector2(rimR, -w / 2), new THREE.Vector2(R - 0.05, -w / 2), new THREE.Vector2(R - 0.01, -w / 2 + 0.03),
      new THREE.Vector2(R, -w / 2 + 0.07), new THREE.Vector2(R, w / 2 - 0.07), new THREE.Vector2(R - 0.01, w / 2 - 0.03),
      new THREE.Vector2(R - 0.05, w / 2), new THREE.Vector2(rimR, w / 2),
    ];
    const tireGeo = this._geo(new THREE.LatheGeometry(prof, 30));
    tireGeo.rotateZ(Math.PI / 2);
    const barrel = this._geo(new THREE.CylinderGeometry(rimR, rimR, w - 0.02, 22, 1, true));
    barrel.rotateZ(Math.PI / 2);
    const disc = this._geo(new THREE.CylinderGeometry(rimR - 0.04, rimR - 0.04, 0.03, 20));
    disc.rotateZ(Math.PI / 2);
    const LK = this.look, style = LK.wheelStyle;
    const armW = { classic: 0.07, thin: 0.032, mesh: 0.022, turbine: 0.11, dish: 0.055 }[style] || 0.06;
    const armD = { turbine: 0.025, mesh: 0.03 }[style] || 0.05;
    const spokeGeo = this._geo(new THREE.BoxGeometry(armD, rimR * 0.96, armW)); // one arm: hub -> rim
    const hubGeo = this._geo(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 12));
    hubGeo.rotateZ(Math.PI / 2);
    const lipGeo = this._geo(new THREE.TorusGeometry(rimR, style === 'dish' ? 0.045 : 0.018, 6, 28));
    lipGeo.rotateY(Math.PI / 2);
    const innerRing = style === 'mesh' ? this._geo(new THREE.TorusGeometry(rimR * 0.55, 0.012, 5, 24)) : null;
    if (innerRing) innerRing.rotateY(Math.PI / 2);
    const calGeo = this._geo(new THREE.BoxGeometry(0.08, 0.18, 0.24));
    const rimMat = this._mat(new THREE.MeshStandardMaterial({ color: LK.rimColor, roughness: 0.25, metalness: 0.9, transparent: true }));
    this.rimMat = rimMat;
    // motion blur: a translucent disc fades in over the spokes at speed
    this.blurMat = this._mat(new THREE.MeshStandardMaterial({ color: LK.rimColor, roughness: 0.4, metalness: 0.7, transparent: true, opacity: 0, depthWrite: false }));
    const blurGeo = this._geo(new THREE.CylinderGeometry(rimR * 0.98, rimR * 0.98, 0.012, 24));
    blurGeo.rotateZ(Math.PI / 2);
    const lipMat = style === 'dish' ? S.chrome : rimMat;
    const trackX = b.width / 2 - 0.15;
    for (const [x, z, front] of [[trackX, b.axleF, true], [-trackX, b.axleF, true], [trackX, b.axleR, false], [-trackX, b.axleR, false]]) {
      const pivot = new THREE.Group();
      pivot.position.set(x, R, z);
      this.root.add(pivot);
      const spin = new THREE.Group();
      pivot.add(spin);
      const tire = new THREE.Mesh(tireGeo, S.tire);
      tire.castShadow = true;
      spin.add(tire);
      const out = Math.sign(x);
      const br = new THREE.Mesh(barrel, S.black);
      spin.add(br);
      const dsc = new THREE.Mesh(disc, S.disc);
      dsc.position.x = -out * 0.02;
      spin.add(dsc);
      const n = LK.spokes;
      const face = style === 'dish' ? 0.07 : 0.12; // deep dish sets the spokes back from the lip
      for (let k = 0; k < n; k++) {
        const arm = new THREE.Group();
        arm.rotation.x = (k / n) * Math.PI * 2;
        const sp = new THREE.Mesh(spokeGeo, rimMat);
        sp.position.set(out * face, rimR * 0.48, 0);
        if (style === 'turbine') sp.rotation.y = 0.65; // blade twist
        arm.add(sp);
        spin.add(arm);
      }
      if (innerRing) { const ir = new THREE.Mesh(innerRing, rimMat); ir.position.x = out * face; spin.add(ir); }
      const blur = new THREE.Mesh(blurGeo, this.blurMat);
      blur.position.x = out * (face + 0.03);
      blur.renderOrder = 1;
      spin.add(blur);
      const lip = new THREE.Mesh(lipGeo, lipMat);
      lip.position.x = out * 0.135;
      spin.add(lip);
      const hub = new THREE.Mesh(hubGeo, S.chrome);
      hub.position.x = out * 0.14;
      spin.add(hub);
      const cal = new THREE.Mesh(calGeo, S.caliper);
      cal.position.set(out * 0.05, 0.12, front ? -0.1 : 0.1);
      pivot.add(cal);
      this.wheels.push({ pivot, spin, front });
    }
    this.axleZ = { f: b.axleF, r: b.axleR };
    this.trackX = trackX;
  }

  setColor(hex) {
    this.paint.color.set(hex);
  }

  dispose() {
    this.root.removeFromParent();
    this._geos.forEach((g) => g.dispose());
    this._mats.forEach((m) => { if (m.map && m.map !== shared().glowTex) m.map.dispose(); m.dispose(); });
  }

  /** Sync visuals with the physics body. */
  update(dt, phys) {
    this.root.position.set(phys.x, 0, phys.z);
    this.root.rotation.y = phys.heading;
    const steerVis = phys.steer * 0.5;
    for (const w of this.wheels) {
      if (w.front) {
        w.pivot.rotation.y = steerVis;
        w.spin.rotation.x = phys.wheelSpin;
      } else {
        w.spin.rotation.x = phys.rearSpin;
      }
    }
    const k = 1 - Math.exp(-10 * dt);
    const roll = clamp(phys.latAccel * 0.0028, -0.07, 0.07);
    const pitch = clamp(-phys.longAccel * 0.0026, -0.05, 0.05);
    this.body.rotation.z += (roll - this.body.rotation.z) * k;
    this.body.rotation.x += (pitch - this.body.rotation.x) * k;
    this.body.position.y = Math.abs(this.body.rotation.z) * 0.3;
    // brake lights ease on fast and off slower (looks like a real bulb / LED fade)
    const target = phys.braking ? 1 : 0;
    this.brakeLevel = (this.brakeLevel || 0) + (target - (this.brakeLevel || 0)) * (1 - Math.exp(-(target ? 30 : 8) * dt));
    this._applyBrake(this.brakeLevel);
    this.revMat.emissiveIntensity = phys.reversing ? 3 : 0;
    // wheel motion blur
    const blur = clamp((Math.abs(phys.forwardSpeed || 0) - 6) / 24, 0, 1);
    if (Math.abs(blur - (this._blur ?? -1)) > 0.02) {
      this._blur = blur;
      this.blurMat.opacity = blur * 0.8;
      this.rimMat.opacity = 1 - blur * 0.55;
    }
  }

  /** Exhaust tip positions in world space (ignores body roll; good enough for particles). */
  exhaustWorld() {
    const h = this.root.rotation.y, c = Math.cos(h), s = Math.sin(h);
    const x = this.root.position.x, z = this.root.position.z;
    const out = this._ex || (this._ex = this.exhaustLocal.map(() => ({ x: 0, y: 0, z: 0 })));
    this.exhaustLocal.forEach(([lx, ly, lz], i) => {
      out[i].x = x + lx * c + lz * s;
      out[i].y = ly;
      out[i].z = z - lx * s + lz * c;
    });
    return out;
  }

  /** 0..1 boost level -> flame size / flicker. */
  setBoost(level) {
    const on = level > 0.03;
    for (const f of this.flames) {
      f.visible = on;
      if (!on) continue;
      const flick = 0.85 + Math.random() * 0.3;
      f.material.opacity = Math.min(1, level * 1.2);
      f.material.color.setHSL(0.58 - level * 0.08, 1, 0.6);
      f.scale.set(0.45 * flick, (0.5 + level * 1.4) * flick, 1);
      f.position.z = this.type.body.zr - 0.25 - level * 0.45;
    }
  }

  setBraking(on) { this.brakeLevel = on ? 1 : 0; this._applyBrake(this.brakeLevel); }

  _applyBrake(v) {
    this.tailMat.emissiveIntensity = 0.8 + v * 4.2;
    for (const g of this.tailGlow) {
      g.material.opacity = 0.22 + v * 0.73;
      const s = 0.9 + v * 0.4;
      g.scale.set(s, s * 0.6, 1);
    }
  }

  /** World positions of the rear contact patches (for skid marks / smoke). */
  rearWheelWorld(out) {
    const h = this.root.rotation.y, x = this.root.position.x, z = this.root.position.z;
    const fx = Math.sin(h), fz = Math.cos(h), lx = fz, lz = -fx;
    const az = this.axleZ.r, tx = this.trackX;
    out[0].set(x + fx * az + lx * tx, 0, z + fz * az + lz * tx);
    out[1].set(x + fx * az - lx * tx, 0, z + fz * az - lz * tx);
    return out;
  }
}
