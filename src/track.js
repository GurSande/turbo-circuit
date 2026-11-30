// Circuit geometry, scenery and spatial queries.
// The racing line is a closed centripetal Catmull-Rom spline sampled every ~2 m.
// Lateral offsets are measured along the "left" normal: left = up x tangent = (tz, 0, -tx).
import * as THREE from 'three';
import * as TX from './textures.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { trackDef, DEFAULT_TRACK } from './tracks.js';

export const CONTROL_POINTS = trackDef(DEFAULT_TRACK).points;

export class Track {
  /** id: one of TRACK_IDS (src/tracks.js). Gameplay geometry only until stages() are built. */
  constructor({ id = DEFAULT_TRACK, mobile = false, anisotropy = 4 } = {}) {
    this.def = trackDef(id);
    this.id = this.def.id;
    this.theme = this.def.theme;
    this.mobile = mobile;
    this.aniso = anisotropy;
    this.halfWidth = 7;
    this.shoulder = 6;
    this.wallOffset = this.halfWidth + this.shoulder;
    this.group = new THREE.Group();
    this.group.name = 'track';
    this.obstacles = [];
    this.exclusions = [];
    this.startLamps = [];
    this._sample();
    this._computeObstacles();
  }

  /** Gameplay data only (no meshes) so the multiplayer server can load the same track. */
  _computeObstacles() {
    this.tyreClusters = [];
    for (const i of this._apexes(1 / 85)) {
      const outside = this.curv[i] > 0 ? -1 : 1;
      for (const ds of [-6, 0, 6]) {
        const f = this.frameAt(i * this.ds + ds * this.ds, outside * (this.halfWidth + 4.2));
        this.tyreClusters.push(f);
        this.obstacles.push({ x: f.x, z: f.z, r: 1.25 });
      }
    }
  }

  // ---------------------------------------------------------------- sampling
  _sample() {
    const pts = this.def.points.map(([x, z]) => new THREE.Vector3(x, 0, z));
    const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal');
    curve.arcLengthDivisions = 4000;
    this.length = curve.getLength();
    const N = (this.N = Math.round(this.length / 2));
    this.ds = this.length / N;
    this.px = new Float32Array(N); this.pz = new Float32Array(N);
    this.tx = new Float32Array(N); this.tz = new Float32Array(N);
    this.nx = new Float32Array(N); this.nz = new Float32Array(N);
    this.curv = new Float32Array(N);
    const p = new THREE.Vector3(), t = new THREE.Vector3();
    for (let i = 0; i < N; i++) {
      curve.getPointAt(i / N, p);
      curve.getTangentAt(i / N, t);
      t.y = 0; t.normalize();
      this.px[i] = p.x; this.pz[i] = p.z;
      this.tx[i] = t.x; this.tz[i] = t.z;
      this.nx[i] = t.z; this.nz[i] = -t.x;
    }
    // signed curvature (+ = left turn)
    const raw = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = (i - 3 + N) % N, b = (i + 3) % N;
      raw[i] = (this.tx[b] * this.tz[a] - this.tz[b] * this.tx[a]) / (6 * this.ds);
    }
    for (let i = 0; i < N; i++) {
      let s = 0;
      for (let k = -5; k <= 5; k++) s += raw[(i + k + N) % N];
      this.curv[i] = s / 11;
    }
    let minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity;
    for (let i = 0; i < N; i++) {
      minx = Math.min(minx, this.px[i]); maxx = Math.max(maxx, this.px[i]);
      minz = Math.min(minz, this.pz[i]); maxz = Math.max(maxz, this.pz[i]);
    }
    this.bounds = { minx, maxx, minz, maxz, cx: (minx + maxx) / 2, cz: (minz + maxz) / 2 };
    this.startFrame = this.frameAt(0);
  }

  /** Position + heading on the centre line at distance s (heading: forward = (sin h, cos h)). */
  frameAt(s, lateral = 0) {
    const L = this.length;
    s = ((s % L) + L) % L;
    const f = s / this.ds;
    const i = Math.floor(f) % this.N, j = (i + 1) % this.N, u = f - Math.floor(f);
    const x = this.px[i] + (this.px[j] - this.px[i]) * u;
    const z = this.pz[i] + (this.pz[j] - this.pz[i]) * u;
    return {
      x: x + this.nx[i] * lateral,
      z: z + this.nz[i] * lateral,
      heading: Math.atan2(this.tx[i], this.tz[i]),
      tx: this.tx[i], tz: this.tz[i], nx: this.nx[i], nz: this.nz[i],
    };
  }

  /** Project a world point onto the track. `hint` = last index for a local search. */
  project(x, z, hint = -1, out = {}) {
    const N = this.N, px = this.px, pz = this.pz;
    let best = -1, bd = Infinity;
    if (hint >= 0) {
      for (let k = -30; k <= 30; k++) {
        const i = (hint + k + N) % N;
        const dx = x - px[i], dz = z - pz[i], d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = i; }
      }
    }
    if (best < 0 || bd > 35 * 35) {
      bd = Infinity;
      for (let i = 0; i < N; i++) {
        const dx = x - px[i], dz = z - pz[i], d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = i; }
      }
    }
    const i = best, dx = x - px[i], dz = z - pz[i];
    const along = dx * this.tx[i] + dz * this.tz[i];
    let s = (i * this.ds + along) % this.length;
    if (s < 0) s += this.length;
    out.index = i;
    out.s = s;
    out.lateral = dx * this.nx[i] + dz * this.nz[i];
    out.tx = this.tx[i]; out.tz = this.tz[i];
    out.nx = this.nx[i]; out.nz = this.nz[i];
    return out;
  }

  distToCentre(x, z) {
    let bd = Infinity;
    for (let i = 0; i < this.N; i += 2) {
      const dx = x - this.px[i], dz = z - this.pz[i], d = dx * dx + dz * dz;
      if (d < bd) bd = d;
    }
    return Math.sqrt(bd);
  }

  _excluded(x, z, pad = 0) {
    for (const e of this.exclusions) {
      const dx = x - e.x, dz = z - e.z;
      if (dx * dx + dz * dz < (e.r + pad) * (e.r + pad)) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- build stages
  stages() {
    return [
      ['Rolling out the grass', () => this._buildGround()],
      ['Paving the circuit', () => this._buildRoad()],
      ['Raking the gravel', () => this._buildGravel()],
      ['Bolting barriers', () => this._buildBarriers()],
      ['Painting the grid', () => this._buildStartFinish()],
      ['Building grandstands', () => { this._buildGrandstand(); this._buildCornerStands(); }],
      ['Hanging sponsor boards', () => { this._buildBillboards(); this._buildBridge(); this._buildMarkerBoards(); }],
      ['Raising the skyline', () => this._buildBuildings()],
      ['Planting trees', () => this._buildTrees()],
      ['Placing signs', () => this._buildSigns()],
      ['Painting the horizon', () => this._buildDistant()],
    ];
  }

  _ribbon(offA, offB, y, vLen, mask = null) {
    const N = this.N, pos = [], uv = [], idx = [];
    const reps = Math.max(1, Math.round(this.length / vLen));
    const vs = reps / this.length;
    const push = (k, s) => {
      pos.push(this.px[k] + this.nx[k] * offA, y, this.pz[k] + this.nz[k] * offA);
      pos.push(this.px[k] + this.nx[k] * offB, y, this.pz[k] + this.nz[k] * offB);
      uv.push(0, s * vs, 1, s * vs);
    };
    if (!mask) {
      for (let i = 0; i <= N; i++) push(i % N, i * this.ds);
      for (let i = 0; i < N; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    } else {
      let v = 0;
      for (let i = 0; i < N; i++) {
        if (!mask[i]) continue;
        push(i, i * this.ds);
        push((i + 1) % N, (i + 1) * this.ds);
        idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
        v += 4;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  _wall(off, y0, y1, uLen) {
    const N = this.N, pos = [], uv = [], idx = [];
    for (let i = 0; i <= N; i++) {
      const k = i % N, s = i * this.ds;
      const x = this.px[k] + this.nx[k] * off, z = this.pz[k] + this.nz[k] * off;
      pos.push(x, y0, z, x, y1, z);
      uv.push(s / uLen, 0, s / uLen, 1);
    }
    for (let i = 0; i < N; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  _buildGround() {
    const T = this.theme;
    const tex = TX.grass(this.aniso, T.ground);
    const size = 3200;
    tex.repeat.set(size / 9, size / 9);
    let ground;
    if (T.sea) {
      // the circuit sits on an island: grass, a sandy beach ring, then open sea
      let far = 0;
      for (let i = 0; i < this.N; i += 4) far = Math.max(far, Math.hypot(this.px[i] - this.bounds.cx, this.pz[i] - this.bounds.cz));
      this.islandR = far + 230;
      const R = this.islandR;
      tex.repeat.set((R * 2) / 9, (R * 2) / 9);
      ground = new THREE.Mesh(new THREE.CircleGeometry(R, 96), new THREE.MeshLambertMaterial({ map: tex }));
      const sandTex = TX.grass(this.aniso, 'beach');
      sandTex.repeat.set(R / 6, 4);
      const beach = new THREE.Mesh(new THREE.RingGeometry(R - 4, R + 34, 96, 1), new THREE.MeshLambertMaterial({ map: sandTex }));
      beach.rotation.x = -Math.PI / 2;
      beach.position.set(this.bounds.cx, 0.005, this.bounds.cz);
      beach.receiveShadow = true;
      this.group.add(beach);
      const sea = new THREE.Mesh(
        new THREE.PlaneGeometry(size * 1.2, size * 1.2),
        new THREE.MeshStandardMaterial({ color: 0x2f6f96, roughness: 0.18, metalness: 0.25 })
      );
      sea.rotation.x = -Math.PI / 2;
      sea.position.set(this.bounds.cx, -0.25, this.bounds.cz);
      this.group.add(sea);
      ground.position.y = 0.01;
    } else {
      ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshLambertMaterial({ map: tex, color: 0xffffff }));
    }
    ground.rotation.x = -Math.PI / 2;
    ground.position.x = this.bounds.cx;
    ground.position.z = this.bounds.cz;
    ground.receiveShadow = true;
    this.group.add(ground);

    // verge between the road and the barriers
    const mtex = TX.mowed(this.aniso, T.verge);
    mtex.repeat.set(((this.wallOffset + 2) * 2) / 6, 1); // ribbon u spans the full verge width
    const verge = new THREE.Mesh(
      this._ribbon(-this.wallOffset - 2, this.wallOffset + 2, 0.01, 8),
      new THREE.MeshLambertMaterial({ map: mtex })
    );
    verge.receiveShadow = true;
    this.group.add(verge);
  }

  _buildRoad() {
    const hw = this.halfWidth;
    const tex = TX.asphalt(this.aniso);
    const road = new THREE.Mesh(
      this._ribbon(-hw, hw, 0.03, hw * 2),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.92, metalness: 0.0 })
    );
    road.receiveShadow = true;
    this.group.add(road);

    // kerbs on corners
    const mask = new Uint8Array(this.N);
    for (let i = 0; i < this.N; i++) mask[i] = Math.abs(this.curv[i]) > 1 / 115 ? 1 : 0;
    this.kerbMask = mask;
    const ktex = TX.kerb(this.aniso);
    const kmat = new THREE.MeshLambertMaterial({ map: ktex });
    const kw = 1.3;
    for (const [a, b] of [[-hw - kw, -hw + 0.15], [hw - 0.15, hw + kw]]) {
      const k = new THREE.Mesh(this._ribbon(a, b, 0.045, 4, mask), kmat);
      k.receiveShadow = true;
      this.group.add(k);
    }
  }

  _buildBarriers() {
    const wo = this.wallOffset;
    const tex = TX.barrier(this.aniso, this.theme.barrier);
    const mat = new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide });
    const capMat = new THREE.MeshLambertMaterial({ color: 0xdedede });
    for (const side of [-1, 1]) {
      const w = new THREE.Mesh(this._wall(side * wo, 0, 1.1, 8), mat);
      w.receiveShadow = true;
      w.castShadow = true;
      this.group.add(w);
      const cap = new THREE.Mesh(this._ribbon(side * wo - 0.2, side * wo + 0.2, 1.1, 8), capMat);
      this.group.add(cap);
    }

    // tyre stacks on the run-off at the apex of each major corner (solid obstacles)
    const clusters = this.tyreClusters;
    const tyreGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.36, 14);
    const tyreMat = new THREE.MeshLambertMaterial({ color: 0x1c1c1e });
    const perCluster = 9;
    const tyres = new THREE.InstancedMesh(tyreGeo, tyreMat, clusters.length * perCluster);
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    let n = 0;
    for (const f of clusters) {
      for (let s = 0; s < 3; s++) {
        const a = (s / 3) * Math.PI * 2;
        const sx = f.x + Math.cos(a) * 0.55, sz = f.z + Math.sin(a) * 0.55;
        for (let h = 0; h < 3; h++) {
          m.makeTranslation(sx, 0.18 + h * 0.36, sz);
          tyres.setMatrixAt(n, m);
          tyres.setColorAt(n, col.set(h === 2 ? 0xffffff : 0x222224));
          n++;
        }
      }
    }
    tyres.castShadow = true;
    this.group.add(tyres);
  }

  _buildStartFinish() {
    const f = this.startFrame;
    const hw = this.halfWidth;
    const g = new THREE.Group();
    g.position.set(f.x, 0, f.z);
    g.rotation.y = f.heading;
    this.startGroup = g;
    // local frame: +z forward along the track, +x to the driver's left

    const ctex = TX.checker(this.aniso);
    ctex.repeat.set(1, 1);
    const line = new THREE.Mesh(
      new THREE.PlaneGeometry(hw * 2, 2.4),
      new THREE.MeshLambertMaterial({ map: ctex, polygonOffset: true, polygonOffsetFactor: -1 })
    );
    line.rotation.x = -Math.PI / 2;
    line.position.y = 0.05;
    line.receiveShadow = true;
    g.add(line);

    // grid slots
    const slotMat = new THREE.MeshBasicMaterial({ color: 0xf0f0f0 });
    for (let k = 0; k < 8; k++) {
      const lat = k % 2 === 0 ? 3 : -3;
      const back = 9 + k * 6;
      for (const [w, d, ox, oz] of [[2.6, 0.25, 0, 0], [0.25, 1.6, 1.2, -0.8], [0.25, 1.6, -1.2, -0.8]]) {
        const s = new THREE.Mesh(new THREE.PlaneGeometry(w, d), slotMat);
        s.rotation.x = -Math.PI / 2;
        s.position.set(lat + ox, 0.05, -back + 2.4 + oz);
        g.add(s);
      }
    }

    // gantry
    const steel = new THREE.MeshStandardMaterial({ color: 0x2b2f38, roughness: 0.5, metalness: 0.6 });
    const px = hw + 1.6;
    for (const sx of [-px, px]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.9, 8, 0.9), steel);
      pillar.position.set(sx, 4, 0);
      pillar.castShadow = true;
      g.add(pillar);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(px * 2 + 0.9, 1.8, 0.7), steel);
    beam.position.set(0, 7.4, 0);
    beam.castShadow = true;
    g.add(beam);
    const btex = TX.banner(this.theme.banner);
    const bmat = new THREE.MeshBasicMaterial({ map: btex });
    for (const side of [-1, 1]) {
      const b = new THREE.Mesh(new THREE.PlaneGeometry(px * 2 - 1, 1.5), bmat);
      b.position.set(0, 7.4, side * 0.36);
      if (side < 0) b.rotation.y = Math.PI;
      g.add(b);
    }
    // start lights (face approaching cars, i.e. the -z side)
    const lampGeo = new THREE.CircleGeometry(0.32, 20);
    for (let k = 0; k < 5; k++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x220606 });
      const lamp = new THREE.Mesh(lampGeo, mat);
      lamp.position.set((k - 2) * 0.95, 5.9, -0.2);
      lamp.rotation.y = Math.PI;
      g.add(lamp);
      this.startLamps.push(mat);
    }
    const housing = new THREE.Mesh(new THREE.BoxGeometry(5.2, 1.1, 0.3), steel);
    housing.position.set(0, 5.9, -0.02);
    g.add(housing);

    this.group.add(g);
  }

  /** n = number of red lamps lit (0-5); green = all green. */
  setStartLights(n, green = false) {
    this.startLamps.forEach((m, k) => {
      if (green) m.color.set(0x2bff6a);
      else m.color.set(4 - k < n ? 0xff2020 : 0x220606); // lamps are mirrored (face -z): fill left-to-right
    });
  }

  _buildGrandstand() {
    const g = this.startGroup;
    const wo = this.wallOffset;
    const x0 = -(wo + 4);
    const stand = this._grandstand(90, 7);
    stand.position.x = x0;
    g.add(stand);

    // race control tower at the far end of the pits
    const towerMat = new THREE.MeshStandardMaterial({ color: 0xe9ecf1, roughness: 0.5, metalness: 0.2 });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.0, 18, 16), towerMat);
    shaft.position.set(wo + 9, 9, 34);
    shaft.castShadow = true;
    g.add(shaft);
    const cab = new THREE.Mesh(
      new THREE.CylinderGeometry(4.2, 3.4, 4, 20),
      new THREE.MeshPhysicalMaterial({ color: 0x1b2a3f, metalness: 0.4, roughness: 0.08, clearcoat: 1 })
    );
    cab.position.set(wo + 9, 20, 34);
    cab.castShadow = true;
    g.add(cab);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 4.6, 0.6, 20), new THREE.MeshLambertMaterial({ color: 0xc8202a }));
    cap.position.set(wo + 9, 22.3, 34);
    g.add(cap);

    // pit building on the inside of the straight
    const pitTex = TX.windows(77, this.aniso);
    pitTex.repeat.set(6, 1);
    const pit = new THREE.Mesh(
      new THREE.BoxGeometry(10, 6, 70),
      [
        new THREE.MeshLambertMaterial({ map: pitTex, color: 0xe8ecf2 }),
        new THREE.MeshLambertMaterial({ map: pitTex, color: 0xe8ecf2 }),
        new THREE.MeshLambertMaterial({ color: 0x9aa0a8 }),
        new THREE.MeshLambertMaterial({ color: 0x9aa0a8 }),
        new THREE.MeshLambertMaterial({ map: pitTex, color: 0xe8ecf2 }),
        new THREE.MeshLambertMaterial({ map: pitTex, color: 0xe8ecf2 }),
      ]
    );
    pit.position.set(wo + 9, 3, -10);
    pit.castShadow = pit.receiveShadow = true;
    g.add(pit);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(10.2, 0.6, 70.2), new THREE.MeshLambertMaterial({ color: 0xc8202a }));
    stripe.position.set(wo + 9, 5.7, -10);
    g.add(stripe);

    // register exclusion zones (world space) so scenery doesn't intersect
    g.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    for (let z = -50; z <= 50; z += 12) {
      v.set(x0 - 6, 0, z).applyMatrix4(g.matrixWorld);
      this.exclusions.push({ x: v.x, z: v.z, r: 12 });
      v.set(wo + 9, 0, z - 10).applyMatrix4(g.matrixWorld);
      this.exclusions.push({ x: v.x, z: v.z, r: 10 });
    }
  }

  /** Covered grandstand; front edge at x = 0 facing +x, seats rise toward -x, length along z. */
  _grandstand(len, steps) {
    const g = new THREE.Group();
    this._standMats ||= {
      concrete: new THREE.MeshLambertMaterial({ color: 0xb9bcc2 }),
      roof: new THREE.MeshStandardMaterial({ color: 0xd8dde6, roughness: 0.6, metalness: 0.3 }),
      post: new THREE.MeshLambertMaterial({ color: 0x444a55 }),
      fascia: new THREE.MeshLambertMaterial({ color: 0x1f5fb8 }),
    };
    const M = this._standMats;
    const crowdTex = TX.crowd();
    crowdTex.repeat.set(len / 30, 1);
    const crowdMat = new THREE.MeshLambertMaterial({ map: crowdTex });
    const stepD = 1.8, stepH = 1.0;
    for (let k = 0; k < steps; k++) {
      const h = 1.2 + k * stepH;
      const box = new THREE.Mesh(new THREE.BoxGeometry(stepD, h, len), M.concrete);
      box.position.set(-k * stepD - stepD / 2, h / 2, 0);
      box.castShadow = box.receiveShadow = true;
      g.add(box);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(len, stepH * 0.95), crowdMat);
      face.rotation.y = Math.PI / 2;
      face.position.set(-k * stepD + 0.01, h - stepH * 0.5 + 0.02, 0);
      g.add(face);
    }
    const top = 1.2 + steps * stepH + 3.2;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(steps * stepD + 3, 0.35, len + 4), M.roof);
    roof.position.set(-(steps * stepD) / 2, top, 0);
    roof.rotation.z = -0.08;
    roof.castShadow = true;
    g.add(roof);
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.9, len + 4), M.fascia);
    fascia.position.set(1.2, top - 0.05, 0);
    g.add(fascia);
    for (let k = -2; k <= 2; k++) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.4, top, 0.4), M.post);
      post.position.set(-steps * stepD + 0.2, top / 2, k * (len / 4));
      g.add(post);
    }
    return g;
  }

  _apexes(min = 1 / 85) {
    const apexes = [];
    for (let i = 0; i < this.N; i++) {
      const c = Math.abs(this.curv[i]);
      if (c < min) continue;
      let isMax = true;
      for (let k = -20; k <= 20 && isMax; k++) if (Math.abs(this.curv[(i + k + this.N) % this.N]) > c) isMax = false;
      if (isMax && !apexes.some((a) => Math.abs(a - i) < 40)) apexes.push(i);
    }
    return apexes;
  }

  _buildGravel() {
    const hw = this.halfWidth, th = 1 / 100;
    const tex = TX.gravel(this.aniso);
    tex.repeat.set(1.2, 1);
    const mat = new THREE.MeshLambertMaterial({ map: tex });
    const left = new Uint8Array(this.N), right = new Uint8Array(this.N);
    for (let i = 0; i < this.N; i++) {
      // outside of a right-hander is the left side and vice versa
      left[i] = this.curv[i] < -th ? 1 : 0;
      right[i] = this.curv[i] > th ? 1 : 0;
    }
    const a = new THREE.Mesh(this._ribbon(hw + 1.2, hw + 5.8, 0.02, 6, left), mat);
    const b = new THREE.Mesh(this._ribbon(-hw - 5.8, -hw - 1.2, 0.02, 6, right), mat);
    a.receiveShadow = b.receiveShadow = true;
    this.group.add(a, b);
  }

  _buildCornerStands() {
    // grandstands on the outside of the two most open corners with room behind the wall
    const wo = this.wallOffset;
    const placed = [];
    for (const i of this._apexes(1 / 120)) {
      if (placed.length >= 3) break;
      const s = i * this.ds;
      if (s < 120 || s > this.length - 120) continue;
      const outside = this.curv[i] > 0 ? -1 : 1;
      const f = this.frameAt(s, outside * (wo + 5));
      // the stand is 60 m long along the tangent: make sure both ends stay clear of the track
      let ok = true;
      for (const t of [-30, 0, 30]) {
        const x = f.x + f.tx * t, z = f.z + f.tz * t;
        if (this.distToCentre(x, z) < wo + 3) ok = false;
      }
      if (!ok) continue;
      const stand = this._grandstand(60, 6);
      // local +x must point back toward the track: dir = -outside * n
      const dx = -outside * f.nx, dz = -outside * f.nz;
      stand.position.set(f.x, 0, f.z);
      stand.rotation.y = Math.atan2(-dz, dx);
      this.group.add(stand);
      placed.push(i);
      for (const t of [-30, -15, 0, 15, 30]) {
        this.exclusions.push({ x: f.x + f.tx * t - dx * 7, z: f.z + f.tz * t - dz * 7, r: 11 });
      }
    }
  }

  _buildBillboards() {
    const wo = this.wallOffset;
    const spots = [];
    let side = 1;
    for (let s = 90; s < this.length - 90; s += 55) {
      const i = Math.floor(s / this.ds);
      let straight = true;
      for (let k = -12; k <= 12; k++) if (Math.abs(this.curv[(i + k + this.N) % this.N]) > 1 / 250) straight = false;
      if (!straight) continue;
      const f = this.frameAt(s, side * (wo + 2.2));
      if (this._excluded(f.x, f.z, 3)) continue;
      spots.push({ f, side });
      side = -side;
    }
    const n = 5;
    const boardGeo = new THREE.BoxGeometry(10, 2.8, 0.25);
    boardGeo.translate(0, 2.9, 0);
    const legGeo = new THREE.BoxGeometry(0.25, 1.6, 0.25);
    legGeo.translate(0, 0.8, 0);
    const back = new THREE.MeshLambertMaterial({ color: 0x3a3f48 });
    const legs = new THREE.InstancedMesh(legGeo, back, spots.length * 2);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    const per = Array.from({ length: n }, () => []);
    spots.forEach((sp, k) => per[k % n].push(sp));
    let li = 0;
    per.forEach((list, bi) => {
      if (!list.length) return;
      const face = new THREE.MeshBasicMaterial({ map: TX.billboard(bi) });
      const im = new THREE.InstancedMesh(boardGeo, [back, back, back, back, face, back], list.length);
      list.forEach(({ f, side: sd }, k) => {
        const nx = -sd * f.nx, nz = -sd * f.nz; // face the track
        const ry = Math.atan2(nx, nz);
        q.setFromAxisAngle(up, ry);
        p.set(f.x, 0, f.z);
        m.compose(p, q, one);
        im.setMatrixAt(k, m);
        for (const ox of [-4, 4]) {
          p.set(f.x + Math.cos(ry) * ox, 0, f.z - Math.sin(ry) * ox);
          m.compose(p, q, one);
          legs.setMatrixAt(li++, m);
        }
        this.exclusions.push({ x: f.x - nx * 2, z: f.z - nz * 2, r: 6 });
      });
      im.castShadow = true;
      this.group.add(im);
    });
    legs.count = li;
    this.group.add(legs);
  }

  _buildBridge() {
    // sponsor footbridge over the longest straight away from the start line
    let bestS = -1, bestRun = 0, run = 0;
    for (let i = 0; i < this.N * 2; i++) {
      const k = i % this.N;
      if (Math.abs(this.curv[k]) < 1 / 400) run++; else run = 0;
      const s = (k - run / 2) * this.ds;
      if (run > bestRun && Math.abs(s) > 250 && Math.abs(s - this.length) > 250) { bestRun = run; bestS = s; }
    }
    if (bestS < 0) return;
    const f = this.frameAt(bestS, 0);
    const g = new THREE.Group();
    g.position.set(f.x, 0, f.z);
    g.rotation.y = f.heading;
    const steel = new THREE.MeshStandardMaterial({ color: 0xdfe3ea, roughness: 0.4, metalness: 0.6 });
    const px = this.wallOffset + 1.5;
    for (const sx of [-px, px]) {
      const tower = new THREE.Mesh(new THREE.BoxGeometry(2.4, 9.5, 2.4), steel);
      tower.position.set(sx, 4.75, 0);
      tower.castShadow = true;
      g.add(tower);
    }
    const deck = new THREE.Mesh(new THREE.BoxGeometry(px * 2 + 2.4, 1.1, 3), steel);
    deck.position.set(0, 8.4, 0);
    deck.castShadow = true;
    g.add(deck);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(px * 2 + 2.4, 1.0, 0.08), new THREE.MeshStandardMaterial({ color: 0x9fc7ff, transparent: true, opacity: 0.35, roughness: 0.1 }));
    for (const z of [-1.45, 1.45]) { const r = rail.clone(); r.position.set(0, 9.45, z); g.add(r); }
    for (const [z, rot, bi] of [[-1.52, Math.PI, 0], [1.52, 0, 2]]) {
      const b = new THREE.Mesh(new THREE.PlaneGeometry(px * 1.6, 1.0), new THREE.MeshBasicMaterial({ map: TX.billboard(bi) }));
      b.position.set(0, 8.4, z);
      b.rotation.y = rot;
      g.add(b);
    }
    this.group.add(g);
    for (const sx of [-px, px]) {
      this.exclusions.push({ x: f.x + f.nx * sx, z: f.z + f.nz * sx, r: 5 });
    }
  }

  _buildMarkerBoards() {
    const labels = ['150', '100', '50'];
    const spots = [[], [], []];
    for (const i of this._apexes(1 / 70)) {
      // find the corner entry: walk back until curvature is mild
      let e = i;
      for (let k = 0; k < 60 && Math.abs(this.curv[(e - 1 + this.N) % this.N]) > 1 / 300; k++) e = (e - 1 + this.N) % this.N;
      const outside = this.curv[i] > 0 ? -1 : 1;
      [150, 100, 50].forEach((d, j) => {
        const s = e * this.ds - d * 0.45;
        const f = this.frameAt(s, outside * (this.wallOffset + 0.9));
        spots[j].push(f);
      });
    }
    const geo = new THREE.PlaneGeometry(0.9, 1.15);
    geo.translate(0, 1.9, 0);
    const postGeo = new THREE.BoxGeometry(0.1, 1.4, 0.1);
    postGeo.translate(0, 0.7, 0);
    const postMat = new THREE.MeshLambertMaterial({ color: 0x777b82 });
    const total = spots.reduce((a, l) => a + l.length, 0);
    const posts = new THREE.InstancedMesh(postGeo, postMat, total);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    let pn = 0;
    spots.forEach((list, j) => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ map: TX.markerBoard(labels[j]), side: THREE.DoubleSide }), list.length);
      list.forEach((f, k) => {
        q.setFromAxisAngle(up, Math.atan2(-f.tx, -f.tz));
        p.set(f.x, 0, f.z);
        m.compose(p, q, one);
        im.setMatrixAt(k, m);
        posts.setMatrixAt(pn++, m);
      });
      this.group.add(im);
    });
    posts.count = pn;
    this.group.add(posts);
  }

  /** Scenery must stay on dry land on island tracks. */
  _onLand(x, z, pad = 0) {
    return !this.islandR || Math.hypot(x - this.bounds.cx, z - this.bounds.cz) < this.islandR - 12 - pad;
  }

  _buildBuildings() {
    const kind = this.theme.buildings;
    if (kind === 'mesa') return this._buildMesas();
    if (kind === 'chalet') return this._buildChalets();
    const rng = TX.makeRng(42);
    const harbor = kind === 'harbor';
    const count = this.mobile ? 45 : 75;
    const variants = [
      { w: 16, h: 42, d: 16, seed: 1 },
      { w: 22, h: 20, d: 18, seed: 2 },
      { w: 12, h: 28, d: 12, seed: 3 },
    ];
    const roofTex = TX.roof(this.aniso);
    const roofMat = new THREE.MeshLambertMaterial({ map: roofTex });
    const palette = harbor
      ? [0xf4efe6, 0xf2d9b8, 0xd8ecf2, 0xf6c9b8, 0xffffff, 0xe8e0f0, 0xcfe6d8, 0xf0e2a8]   // pastel seaside town
      : [0xd9d4c7, 0xc7cdd6, 0xb9c4c9, 0xe0c9a6, 0xa9b7c6, 0xd6b8a8, 0xeae6df, 0x9fb0bf];
    const placed = [];
    const b = this.bounds;
    const meshes = variants.map((v) => {
      const geo = new THREE.BoxGeometry(1, 1, 1);
      geo.translate(0, 0.5, 0);
      const tex = TX.windows(v.seed + 10, this.aniso);
      const wallMatX = new THREE.MeshLambertMaterial({ map: tex });
      const texZ = tex.clone();
      texZ.repeat.set(v.d / 14, v.h / 14);
      tex.repeat.set(v.w / 14, v.h / 14);
      const wallMatZ = new THREE.MeshLambertMaterial({ map: texZ });
      // box groups: +x, -x, +y, -y, +z, -z
      const mats = [wallMatZ, wallMatZ, roofMat, roofMat, wallMatX, wallMatX];
      const im = new THREE.InstancedMesh(geo, mats, count);
      im.count = 0;
      im.castShadow = true;
      im.receiveShadow = true;
      return im;
    });
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const col = new THREE.Color();
    let tries = 0, made = 0;
    while (made < count && tries < count * 60) {
      tries++;
      const x = b.minx - 260 + rng() * (b.maxx - b.minx + 520);
      const z = b.minz - 260 + rng() * (b.maxz - b.minz + 520);
      const vi = (rng() * variants.length) | 0;
      const v = variants[vi];
      const sc = 0.8 + rng() * 0.5;
      const rad = Math.hypot(v.w, v.d) * 0.5 * sc;
      const d = this.distToCentre(x, z);
      if (d < this.wallOffset + 22 + rad || d > 330) continue;
      if (this._excluded(x, z, rad) || !this._onLand(x, z, rad)) continue;
      if (placed.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + rad + 4)) continue;
      placed.push({ x, z, r: rad });
      const im = meshes[vi];
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * Math.PI);
      s.set(v.w * sc, v.h * sc * (0.75 + rng() * 0.6) * (harbor ? 0.45 : 1), v.d * sc);
      p.set(x, 0, z);
      m.compose(p, q, s);
      im.setMatrixAt(im.count, m);
      im.setColorAt(im.count, col.set(palette[(rng() * palette.length) | 0]));
      im.count++;
      made++;
    }
    for (const im of meshes) {
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      this.group.add(im);
    }
    this.buildingSpots = placed;
  }

  _buildTrees() {
    const kind = this.theme.trees;
    if (kind === 'desert') return this._buildCacti();
    if (kind === 'palm') return this._buildPalms();
    const snowy = kind === 'snowpine';
    const rng = TX.makeRng(7);
    const count = this.mobile ? 420 : 900;
    const b = this.bounds;
    const trunkGeo = new THREE.CylinderGeometry(0.22, 0.34, 2.2, 6);
    trunkGeo.translate(0, 1.1, 0);
    const pineLow = new THREE.ConeGeometry(2.3, 4.2, 7);
    pineLow.translate(0, 3.8, 0);
    const pineTop = new THREE.ConeGeometry(1.6, 3.4, 7);
    pineTop.translate(0, 6.0, 0);
    const round = new THREE.IcosahedronGeometry(2.5, 0);
    round.translate(0, 4.2, 0);
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x6b4a2f });
    const leafMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, count);
    const lows = new THREE.InstancedMesh(pineLow, leafMat, count);
    const tops = new THREE.InstancedMesh(pineTop, leafMat, count);
    const rounds = new THREE.InstancedMesh(round, leafMat, count);
    for (const im of [trunks, lows, tops, rounds]) { im.count = 0; im.castShadow = true; }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const col = new THREE.Color();
    const pineCols = [0x2f6b3a, 0x3b7d44, 0x285c33, 0x447f3e];
    const roundCols = [0x5c9a3d, 0x6aa84f, 0x4f8a36, 0x7fb352, 0x8aa83a];
    let tries = 0, n = 0;
    while (n < count && tries < count * 20) {
      tries++;
      const x = b.minx - 200 + rng() * (b.maxx - b.minx + 400);
      const z = b.minz - 200 + rng() * (b.maxz - b.minz + 400);
      const d = this.distToCentre(x, z);
      if (d < this.wallOffset + 4 || d > 260) continue;
      if (this._excluded(x, z, 3)) continue;
      if (this.buildingSpots && this.buildingSpots.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + 3)) continue;
      if (!this._onLand(x, z, 3)) continue;
      const sc = 0.75 + rng() * 0.75;
      q.setFromAxisAngle(up, rng() * Math.PI * 2);
      s.set(sc, sc * (0.85 + rng() * 0.35), sc);
      p.set(x, 0, z);
      m.compose(p, q, s);
      trunks.setMatrixAt(trunks.count++, m);
      if (snowy || rng() < 0.55) {
        const c = pineCols[(rng() * pineCols.length) | 0];
        lows.setColorAt(lows.count, col.set(c).offsetHSL(0, snowy ? -0.1 : 0, snowy ? -0.05 : 0));
        lows.setMatrixAt(lows.count++, m);
        tops.setColorAt(tops.count, snowy ? col.set(0xf3f7fc) : col.set(c).offsetHSL(0, 0, 0.04)); // snow caps
        tops.setMatrixAt(tops.count++, m);
      } else {
        rounds.setColorAt(rounds.count, col.set(roundCols[(rng() * roundCols.length) | 0]));
        rounds.setMatrixAt(rounds.count++, m);
      }
      n++;
    }
    for (const im of [trunks, lows, tops, rounds]) {
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      this.group.add(im);
    }
  }

  _buildSigns() {
    // chevron boards on the outside of corners, facing oncoming cars
    const spots = { left: [], right: [] };
    for (let i = 0; i < this.N; i += 7) {
      const c = this.curv[i];
      if (Math.abs(c) < 1 / 90) continue;
      const outside = c > 0 ? -1 : 1;
      const f = this.frameAt(i * this.ds, outside * (this.wallOffset + 0.7));
      (c > 0 ? spots.left : spots.right).push(f);
    }
    const boardGeo = new THREE.PlaneGeometry(2.6, 1.3);
    boardGeo.translate(0, 2.25, 0);
    const postGeo = new THREE.BoxGeometry(0.12, 1.7, 0.12);
    postGeo.translate(0, 0.85, 0);
    const postMat = new THREE.MeshLambertMaterial({ color: 0x777b82 });
    const all = [...spots.left, ...spots.right];
    const posts = new THREE.InstancedMesh(postGeo, postMat, all.length * 2);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
    let pn = 0;
    for (const [list, dir] of [[spots.left, -1], [spots.right, 1]]) {
      if (!list.length) continue;
      const mat = new THREE.MeshBasicMaterial({ map: TX.chevron(dir, this.aniso), side: THREE.DoubleSide });
      const im = new THREE.InstancedMesh(boardGeo, mat, list.length);
      list.forEach((f, k) => {
        const ry = Math.atan2(-f.tx, -f.tz);
        q.setFromAxisAngle(up, ry);
        p.set(f.x, 0, f.z);
        m.compose(p, q, one);
        im.setMatrixAt(k, m);
        // posts at board edges (local x = +-1.1)
        for (const ox of [-1.1, 1.1]) {
          const cx = Math.cos(ry) * ox, cz = -Math.sin(ry) * ox;
          p.set(f.x + cx, 0, f.z + cz);
          m.compose(p, q, one);
          posts.setMatrixAt(pn++, m);
        }
      });
      this.group.add(im);
    }
    posts.count = pn;
    this.group.add(posts);

    // light poles along the start straight
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x9aa1ab, metalness: 0.6, roughness: 0.4 });
    const headMat = new THREE.MeshBasicMaterial({ color: 0xfff6d8 });
    const poleGeo = new THREE.CylinderGeometry(0.12, 0.18, 10, 8);
    poleGeo.translate(0, 5, 0);
    const headGeo = new THREE.BoxGeometry(1.6, 0.25, 0.5);
    for (let s = -120; s <= 160; s += 40) {
      if (Math.abs(s) < 15) continue;
      const f = this.frameAt(s, this.wallOffset + 1.5);
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.set(f.x, 0, f.z);
      this.group.add(pole);
      const head = new THREE.Mesh(headGeo, headMat);
      head.position.set(f.x - f.nx * 0.7, 10, f.z - f.nz * 0.7);
      head.rotation.y = f.heading + Math.PI / 2;
      this.group.add(head);
    }
  }

  _buildDistant() {
    // two rings of rolling terrain: green foothills, then hazy mountains (fog does the aerial perspective)
    const b = this.bounds;
    const ring = (r0, r1, hMax, seed, lowCol, highCol, rough) => {
      const rng = TX.makeRng(seed);
      const waves = Array.from({ length: 6 }, (_, i) => ({ f: 2 + i * 2 + ((rng() * 3) | 0), p: rng() * 6.28, a: 1 / (1 + i * 0.7) }));
      const A = 180, R = 7;
      const pos = [], col = [], idx = [];
      const c0 = new THREE.Color(lowCol), c1 = new THREE.Color(highCol), c = new THREE.Color();
      for (let i = 0; i <= A; i++) {
        const a = (i / A) * Math.PI * 2;
        let n = 0;
        for (const w of waves) n += Math.sin(a * w.f + w.p) * w.a;
        n = 0.5 + n / 4;
        for (let j = 0; j <= R; j++) {
          const t = j / R;
          const r = r0 + (r1 - r0) * t;
          const prof = Math.sin(Math.min(1, t * 1.6) * Math.PI * 0.5);
          const jitter = (rng() - 0.5) * rough;
          const h = Math.max(0, hMax * prof * (0.35 + n * 0.9) + jitter * prof);
          pos.push(b.cx + Math.cos(a) * r, h - 2, b.cz + Math.sin(a) * r);
          c.copy(c0).lerp(c1, Math.min(1, h / hMax));
          col.push(c.r, c.g, c.b);
        }
      }
      for (let i = 0; i < A; i++) for (let j = 0; j < R; j++) {
        const q = i * (R + 1) + j, w = q + R + 1;
        idx.push(q, w, q + 1, q + 1, w, w + 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide }));
      this.group.add(mesh);
    };
    for (const r of this.theme.distant) ring(...r);
  }

  // ---------------------------------------------------------------- themed scenery
  /** Generic instanced scatter: calls place(x, z, rng) for spots clear of track, stands and buildings. */
  _scatter(count, seed, minD, maxD, radius, place) {
    const rng = TX.makeRng(seed);
    const b = this.bounds;
    let tries = 0, n = 0;
    const placed = [];
    while (n < count && tries < count * 40) {
      tries++;
      const x = b.minx - maxD + rng() * (b.maxx - b.minx + maxD * 2);
      const z = b.minz - maxD + rng() * (b.maxz - b.minz + maxD * 2);
      const r = radius(rng);
      const d = this.distToCentre(x, z);
      if (d < this.wallOffset + minD + r || d > maxD) continue;
      if (this._excluded(x, z, r) || !this._onLand(x, z, r)) continue;
      if (placed.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + r + 2)) continue;
      if (this.buildingSpots && this.buildingSpots.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + r + 2)) continue;
      placed.push({ x, z, r });
      place(x, z, r, rng);
      n++;
    }
    return placed;
  }

  /** Canyon: big flat-topped red rock mesas and boulders. */
  _buildMesas() {
    const geo = new THREE.CylinderGeometry(0.82, 1, 1, 7, 2);
    geo.translate(0, 0.5, 0);
    const pos = geo.attributes.position;
    const jr = TX.makeRng(5);
    for (let i = 0; i < pos.count; i++) {
      const k = 1 + (jr() - 0.5) * 0.22; // rough rock silhouette
      pos.setX(i, pos.getX(i) * k);
      pos.setZ(i, pos.getZ(i) * k);
    }
    geo.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
    const count = this.mobile ? 22 : 36;
    const im = new THREE.InstancedMesh(geo, mat, count);
    im.count = 0;
    im.castShadow = im.receiveShadow = true;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
    const cols = [0xb4603a, 0xa8522f, 0xc47a4a, 0x9c4a2c, 0xc9895a];
    this.buildingSpots = this._scatter(count, 42, 30, 420, (r) => 14 + r() * 26, (x, z, r, rng) => {
      q.setFromAxisAngle(up, rng() * Math.PI * 2);
      sc.set(r, 18 + rng() * 48, r * (0.7 + rng() * 0.5));
      p.set(x, 0, z);
      m.compose(p, q, sc);
      im.setMatrixAt(im.count, m);
      im.setColorAt(im.count++, col.set(cols[(rng() * cols.length) | 0]));
    });
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    this.group.add(im);
  }

  /** Alpine: wooden chalets with snowy pyramid roofs. */
  _buildChalets() {
    const box = new THREE.BoxGeometry(1, 1, 1);
    box.translate(0, 0.5, 0);
    const roof = new THREE.ConeGeometry(0.78, 1, 4);
    roof.rotateY(Math.PI / 4);
    roof.translate(0, 0.5, 0);
    const count = this.mobile ? 26 : 44;
    const walls = new THREE.InstancedMesh(box, new THREE.MeshLambertMaterial({ map: TX.windows(23, this.aniso) }), count);
    const roofs = new THREE.InstancedMesh(roof, new THREE.MeshLambertMaterial({ color: 0xf4f7fb, flatShading: true }), count);
    walls.count = roofs.count = 0;
    walls.castShadow = roofs.castShadow = true;
    walls.receiveShadow = true;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
    const woods = [0x8a5a36, 0x7a4c2c, 0x9c6a42, 0x6e4426];
    this.buildingSpots = this._scatter(count, 42, 24, 330, (r) => 6 + r() * 5, (x, z, r, rng) => {
      const w = r * 1.3, d = r * 1.1, h = 6 + rng() * 4;
      q.setFromAxisAngle(up, rng() * Math.PI);
      p.set(x, 0, z);
      m.compose(p, q, sc.set(w, h, d));
      walls.setMatrixAt(walls.count, m);
      walls.setColorAt(walls.count++, col.set(woods[(rng() * woods.length) | 0]));
      p.set(x, h, z);
      m.compose(p, q, sc.set(w * 1.2, h * 0.55, d * 1.2));
      roofs.setMatrixAt(roofs.count++, m);
    });
    if (walls.instanceColor) walls.instanceColor.needsUpdate = true;
    this.group.add(walls, roofs);
  }

  /** Canyon: saguaro cacti, dry bushes and boulders. */
  _buildCacti() {
    const cyl = (r, h, x, y, z, rz = 0) => {
      const g = new THREE.CylinderGeometry(r, r * 1.05, h, 7);
      if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      return g;
    };
    const cactus = mergeGeometries([
      cyl(0.42, 5, 0, 2.5, 0),
      cyl(0.28, 1.1, 0.7, 2.2, 0, Math.PI / 2), cyl(0.28, 1.6, 1.15, 3.0, 0),
      cyl(0.26, 0.9, -0.6, 2.9, 0, Math.PI / 2), cyl(0.26, 1.2, -0.95, 3.5, 0),
    ]);
    const bush = new THREE.IcosahedronGeometry(1.1, 0);
    bush.scale(1, 0.6, 1);
    bush.translate(0, 0.5, 0);
    const rock = new THREE.DodecahedronGeometry(1.6, 0);
    rock.scale(1, 0.65, 1);
    rock.translate(0, 0.6, 0);
    const n = this.mobile ? 260 : 520;
    const mk = (geo, color) => {
      const im = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color, flatShading: true }), n);
      im.count = 0;
      im.castShadow = true;
      return im;
    };
    const cacti = mk(cactus, 0x5a8a3c), bushes = mk(bush, 0x9a8a4a), rocks = mk(rock, 0xa8603e);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    this._scatter(n, 7, 4, 260, () => 1.6, (x, z, r, rng) => {
      const k = rng(), size = 0.7 + rng() * 0.8;
      const im = k < 0.35 ? cacti : k < 0.75 ? bushes : rocks;
      q.setFromAxisAngle(up, rng() * Math.PI * 2);
      m.compose(p.set(x, 0, z), q, sc.set(size, size * (0.8 + rng() * 0.4), size));
      im.setMatrixAt(im.count++, m);
    });
    this.group.add(cacti, bushes, rocks);
  }

  /** Coast: leaning palm trees and tropical bushes. */
  _buildPalms() {
    const trunk = new THREE.CylinderGeometry(0.2, 0.32, 7, 6);
    trunk.translate(0, 3.5, 0);
    const crown = new THREE.ConeGeometry(3.6, 1.5, 8);
    crown.rotateX(Math.PI); // umbrella of fronds
    crown.translate(0, 7.2, 0);
    const bush = new THREE.IcosahedronGeometry(1.6, 0);
    bush.translate(0, 1.2, 0);
    const n = this.mobile ? 300 : 620;
    const mk = (geo, color) => {
      const im = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color, flatShading: true }), n);
      im.count = 0;
      im.castShadow = true;
      return im;
    };
    const trunks = mk(trunk, 0x8a6a45), crowns = mk(crown, 0xffffff), bushes = mk(bush, 0x4f8a36);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), lean = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0), axis = new THREE.Vector3(), col = new THREE.Color();
    const greens = [0x3f8a3a, 0x4e9a3e, 0x5aa646, 0x6aa83a];
    this._scatter(n, 7, 4, 260, () => 2, (x, z, r, rng) => {
      const size = 0.75 + rng() * 0.6;
      p.set(x, 0, z);
      if (rng() < 0.6) {
        const a = rng() * Math.PI * 2;
        axis.set(Math.cos(a), 0, Math.sin(a));
        lean.setFromAxisAngle(axis, 0.05 + rng() * 0.2);
        q.setFromAxisAngle(up, rng() * Math.PI * 2).premultiply(lean);
        m.compose(p, q, sc.set(size, size * (0.85 + rng() * 0.4), size));
        trunks.setMatrixAt(trunks.count++, m);
        crowns.setColorAt(crowns.count, col.set(greens[(rng() * greens.length) | 0]));
        crowns.setMatrixAt(crowns.count++, m);
      } else {
        q.setFromAxisAngle(up, rng() * Math.PI * 2);
        m.compose(p, q, sc.set(size, size * 0.8, size));
        bushes.setMatrixAt(bushes.count++, m);
      }
    });
    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
    this.group.add(trunks, crowns, bushes);
  }

  /** Free GPU memory when switching tracks. */
  dispose() {
    const seen = new Set();
    this.group.traverse((o) => {
      if (o.geometry && !seen.has(o.geometry)) { seen.add(o.geometry); o.geometry.dispose(); }
      for (const mtl of [].concat(o.material || [])) {
        if (seen.has(mtl)) continue;
        seen.add(mtl);
        for (const k in mtl) { const t = mtl[k]; if (t && t.isTexture && !seen.has(t)) { seen.add(t); t.dispose(); } }
        mtl.dispose();
      }
    });
    if (this.group.parent) this.group.parent.remove(this.group);
  }

  /** Points for the minimap (every 4th sample). */
  outline(step = 4) {
    const pts = [];
    for (let i = 0; i < this.N; i += step) pts.push([this.px[i], this.pz[i]]);
    return pts;
  }
}
