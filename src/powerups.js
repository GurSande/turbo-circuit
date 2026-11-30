// Track visuals for power-ups: boost pads (animated chevrons) and nitro canisters.
// Pickups are per-player: a canister you collected is hidden for YOU until it respawns.
import * as THREE from 'three';
import { buildPickups } from './sim.js';

function chevronTexture() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(0,0,0,0)';
  g.clearRect(0, 0, 128, 256);
  g.fillStyle = '#ffffff';
  for (let k = 0; k < 2; k++) {
    const y = k * 128;
    g.beginPath();
    g.moveTo(12, y + 100); g.lineTo(64, y + 30); g.lineTo(116, y + 100);
    g.lineTo(96, y + 100); g.lineTo(64, y + 56); g.lineTo(32, y + 100);
    g.closePath();
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class PickupVisuals {
  constructor(scene, track) {
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    this.items = [];
    this.tex = chevronTexture();
    const padMat = new THREE.MeshBasicMaterial({
      map: this.tex, color: new THREE.Color(0x2bd6ff).multiplyScalar(2.2), transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    });
    const padBase = new THREE.MeshBasicMaterial({ color: 0x0a2a3a, transparent: true, opacity: 0.75, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const canGeo = new THREE.CylinderGeometry(0.42, 0.42, 1.1, 16);
    const capGeo = new THREE.CylinderGeometry(0.2, 0.3, 0.25, 12);
    const canMat = new THREE.MeshStandardMaterial({ color: 0x1f6bff, emissive: 0x1f6bff, emissiveIntensity: 1.4, metalness: 0.6, roughness: 0.25 });
    const capMat = new THREE.MeshStandardMaterial({ color: 0xdfe6ee, metalness: 0.9, roughness: 0.2 });
    const ringGeo = new THREE.RingGeometry(1.2, 1.45, 32);
    const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x4aa0ff).multiplyScalar(1.6), transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false });
    for (const p of buildPickups(track)) {
      const g = new THREE.Group();
      g.position.set(p.x, 0, p.z);
      g.rotation.y = p.heading;
      if (p.type === 'pad') {
        const base = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 6), padBase);
        base.rotation.x = -Math.PI / 2;
        base.position.y = 0.06;
        const top = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 5.6), padMat);
        top.rotation.x = -Math.PI / 2;
        top.rotation.z = Math.PI; // chevrons point along the driving direction
        top.position.y = 0.07;
        g.add(base, top);
      } else {
        const spin = new THREE.Group();
        const can = new THREE.Mesh(canGeo, canMat);
        const cap = new THREE.Mesh(capGeo, capMat);
        cap.position.y = 0.67;
        spin.add(can, cap);
        spin.rotation.z = 0.35;
        spin.position.y = 1.1;
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.07;
        g.add(spin, ring);
        g.userData.spin = spin;
      }
      this.group.add(g);
      this.items.push({ p, g });
    }
    this.t = 0;
  }

  setEnabled(on) { this.group.visible = on; }

  dispose() {
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    if (this.group.parent) this.group.parent.remove(this.group);
  }

  /** Hide canisters this player has collected (cooldown > 0). */
  syncCooldowns(cool) {
    if (!cool) return;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (it.p.type === 'nitro') it.g.visible = !(cool[i] > 0);
    }
  }

  update(dt) {
    if (!this.group.visible) return;
    this.t += dt;
    this.tex.offset.y = (this.tex.offset.y - dt * 1.6) % 1;
    for (const it of this.items) {
      const s = it.g.userData.spin;
      if (s) { s.rotation.y = this.t * 2.2; s.position.y = 1.1 + Math.sin(this.t * 3 + it.p.i) * 0.15; }
    }
  }
}
