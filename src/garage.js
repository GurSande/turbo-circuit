// 3D showroom: turntable, studio lighting, neon accents. Drag to rotate, wheel / pinch to zoom.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { CarModel } from './car.js';
import { clamp } from './physics.js';

export class Garage {
  constructor(renderer, { mobile = false } = {}) {
    this.renderer = renderer;
    this.active = false;
    const scene = (this.scene = new THREE.Scene());
    scene.background = new THREE.Color(0x06080d);
    scene.fog = new THREE.Fog(0x06080d, 16, 42);
    this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 120);

    const pm = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    scene.environment = pm.fromScene(room, 0.04).texture;
    scene.environmentIntensity = 0.45;
    pm.dispose();

    // floor + turntable
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(40, 64),
      new THREE.MeshStandardMaterial({ color: 0x0b0e15, roughness: 0.28, metalness: 0.7 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    const grid = new THREE.PolarGridHelper(18, 24, 8, 96, 0x1a2a44, 0x121a2a);
    grid.position.y = 0.005;
    scene.add(grid);

    this.turntable = new THREE.Group();
    scene.add(this.turntable);
    const plat = new THREE.Mesh(
      new THREE.CylinderGeometry(3.7, 3.85, 0.2, 72),
      new THREE.MeshStandardMaterial({ color: 0x1a1e27, roughness: 0.25, metalness: 0.85 })
    );
    plat.position.y = 0.1;
    plat.receiveShadow = true;
    this.turntable.add(plat);
    const neon = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x2bd6ff).multiplyScalar(2.2) });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.86, 0.035, 8, 120), neon);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.2;
    scene.add(ring);
    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(3.6, 0.015, 6, 120), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffcc1a).multiplyScalar(1.6) }));
    ring2.rotation.x = Math.PI / 2;
    ring2.position.y = 0.205;
    this.turntable.add(ring2);
    this.carHolder = new THREE.Group();
    this.carHolder.position.y = 0.2;
    this.turntable.add(this.carHolder);

    // backdrop: ring of vertical light strips + overhead light ring
    const stripMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xbfd6ff).multiplyScalar(1.4) });
    const strip = new THREE.BoxGeometry(0.12, 6, 0.12);
    const n = 28;
    const strips = new THREE.InstancedMesh(strip, stripMat, n);
    const m = new THREE.Matrix4();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      m.makeTranslation(Math.cos(a) * 17, 3.4, Math.sin(a) * 17);
      strips.setMatrixAt(i, m);
    }
    scene.add(strips);
    const wall = new THREE.Mesh(
      new THREE.CylinderGeometry(17.3, 17.3, 12, 64, 1, true),
      new THREE.MeshStandardMaterial({ color: 0x0d1119, roughness: 0.9, side: THREE.BackSide })
    );
    wall.position.y = 6;
    scene.add(wall);
    const halo = new THREE.Mesh(new THREE.TorusGeometry(4.6, 0.06, 8, 120), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffffff).multiplyScalar(1.8) }));
    halo.rotation.x = Math.PI / 2;
    halo.position.y = 6.5;
    scene.add(halo);

    // lights
    scene.add(new THREE.HemisphereLight(0x8fa8d8, 0x0a0c10, 0.5));
    const key = new THREE.SpotLight(0xffffff, 70, 30, 0.6, 0.7, 1.4);
    key.position.set(3, 9, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
    key.shadow.bias = -0.0003;
    key.shadow.normalBias = 0.02;
    scene.add(key, key.target);
    const rimA = new THREE.PointLight(0x2bd6ff, 14, 20, 1.2);
    rimA.position.set(-7, 4, -7);
    const rimB = new THREE.PointLight(0xff8a2b, 11, 20, 1.2);
    rimB.position.set(7, 4, -7);
    scene.add(rimA, rimB);

    // orbit camera state
    this.yaw = 0.7;          // turntable rotation
    this.yawVel = 0;
    this.pitch = 0.2;
    this.dist = 10.5;
    this.distTarget = 10.5;
    this.aspect = 1;
    this.dragging = false;
    this.idle = 0;
    this.models = new Map();
    this.current = null;
    this._pointers = new Map();
  }

  /**
   * Show a car with a customisation look. A different car pops in at the hero angle;
   * a look change on the same car rebuilds it in place (spoilers / wheels / decals are geometry).
   */
  show(typeId, look) {
    const key = JSON.stringify(look);
    const sameCar = this.currentType === typeId;
    if (sameCar && this.currentKey === key) return;
    if (this.current) this.current.dispose();
    const model = new CarModel(typeId, look);
    model.root.traverse((o) => { if (o.isMesh) o.receiveShadow = false; });
    for (const w of model.wheels) if (w.front) w.pivot.rotation.y = 0.32; // showroom stance
    model.setBraking(false);
    this.carHolder.add(model.root);
    this.current = model;
    this.currentType = typeId;
    this.currentKey = key;
    if (!sameCar) {
      this._pop = 1;
      this.yaw = 0.75; // front three-quarter hero angle
      this.yawVel = 0;
      this.idle = 0;
    }
  }

  setAspect(aspect) {
    this.aspect = aspect;
    this.camera.aspect = aspect;
    // keep the whole car framed on portrait screens
    this.camera.fov = aspect < 1 ? 36 + (1 - aspect) * 34 : 36;
    this.camera.updateProjectionMatrix();
  }

  bindInput(el) {
    const ptrs = this._pointers;
    let pinch0 = 0, dist0 = 0;
    el.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      this.dragging = true;
      if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        pinch0 = Math.hypot(a.x - b.x, a.y - b.y);
        dist0 = this.distTarget;
      }
    });
    el.addEventListener('pointermove', (e) => {
      if (!this.active || !ptrs.has(e.pointerId)) return;
      const prev = ptrs.get(e.pointerId);
      const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 1) {
        this.yawVel = dx * 0.012;
        this.yaw += dx * 0.012;
        this.pitch = clamp(this.pitch + dy * 0.004, 0.02, 0.75);
      } else if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch0 > 0) this.distTarget = clamp(dist0 * (pinch0 / d), 6.5, 15);
      }
      this.idle = 0;
    });
    const end = (e) => {
      ptrs.delete(e.pointerId);
      if (ptrs.size === 0) this.dragging = false;
      pinch0 = 0;
    };
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, end);
    el.addEventListener('wheel', (e) => {
      if (!this.active) return;
      this.distTarget = clamp(this.distTarget + Math.sign(e.deltaY) * 0.7, 6.5, 15);
    }, { passive: true });
  }

  update(dt) {
    this.idle += dt;
    if (!this.dragging) {
      this.yawVel *= Math.exp(-3 * dt);
      const auto = this.idle > 2.5 ? 0.25 : 0;
      this.yaw += (this.yawVel * 60 + auto) * dt;
    }
    this.turntable.rotation.y = this.yaw;
    this.dist += (this.distTarget - this.dist) * (1 - Math.exp(-6 * dt));
    const d = this.dist * (this.aspect < 1 ? 1 + (1 - this.aspect) * 0.75 : 1);
    this.camera.position.set(0, 0.9 + Math.sin(this.pitch) * d, Math.cos(this.pitch) * d);
    // aim below the car so it sits in the upper part of the frame, clear of the info panel
    // short landscape screens put the info panel on the right: slide the car left
    // frame the car in the space left free by the side panel (left) and info panel (bottom/right)
    const short = this.aspect > 1.5 && window.innerHeight < 520;
    const side = short ? -0.3 : this.aspect > 1.2 && window.innerWidth > 900 ? -1.3 : 0;
    // portrait: the car list is on top and the info panel at the bottom -> car just below centre
    this.camera.lookAt(side, this.aspect < 1 ? 0.55 : short ? 0.3 : -0.35, 0);
    if (this._pop > 0) {
      this._pop = Math.max(0, this._pop - dt * 3);
      const s = 1 - this._pop * this._pop * 0.08;
      this.carHolder.scale.setScalar(s);
      this.carHolder.position.y = 0.2 + this._pop * this._pop * 0.25;
    }
  }
}
