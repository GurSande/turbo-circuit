// Game orchestration: renderer, world, garage, navigation/state machine, race rules, main loop.
import * as THREE from 'three';
import { Track } from './track.js';
import { TRACK_IDS, trackDef, DEFAULT_TRACK } from './tracks.js';
import { CarModel, CAR_COLORS, CAR_TYPES, carType, specFor } from './car.js';
import { VehiclePhysics, clamp } from './physics.js';
import { ZERO_INPUT } from './sim.js';
import { CameraRig, CAMERA_MODES } from './camera.js';
import { Controls } from './controls.js';
import { AudioEngine } from './audio.js';
import { EffectsManager } from './effects.js';
import { SpeedFX } from './speedfx.js';
import { Garage } from './garage.js';
import { PostFX } from './postfx.js';
import { Multiplayer } from './multiplayer.js';
import { LocalRace } from './localrace.js';
import { Account } from './account.js';
import { GarageController } from './garageui.js';
import { PickupVisuals } from './powerups.js';
import { Platform } from './platform.js';
import { AdController } from './ads.js';

const GEAR_TOPS = [0, 13, 22, 31, 40, 49, 66];
const STORE_KEY = 'turbo-circuit-v1';
const GRID_SLOT = { back: 9, lateral: 3 };
const SUN_DIR = new THREE.Vector3(0.52, 0.6, 0.34).normalize();
const QUALITY = {
  low: { pr: 1, shadows: false, post: false },
  medium: { pr: 1.5, shadows: true, post: false },
  high: { pr: 2, shadows: true, post: true },
};

const isTouchDevice = () =>
  (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || 'ontouchstart' in window;
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

function loadSettings() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { return {}; }
}

export class Game {
  constructor(container, ui) {
    this.container = container;
    this.ui = ui;
    this.state = 'loading';
    this.isTouch = isTouchDevice();
    const saved = loadSettings();
    this.settings = {
      carType: 'vortex', color: CAR_COLORS[0].hex, laps: 3, quality: this.isTouch ? 'low' : 'high',
      vol: { master: 0.8, music: 0.5, engine: 0.8, sfx: 0.8 }, muted: false, zoom: 1, camera: 0, best: {},
      camShake: true, speedFx: true,
      powerups: true, tt: {}, profile: { coins: 0, xp: 0, races: 0, wins: 0 },
      ...saved,
    };
    this.settings.profile = { coins: 0, xp: 0, races: 0, wins: 0, ...(saved.profile || {}) };
    if (!QUALITY[this.settings.quality]) this.settings.quality = 'medium';
    this.settings.vol = { master: 0.8, music: 0.5, engine: 0.8, sfx: 0.8, ...(saved.vol || {}) };
    // records are per track; saves from before 1.1 belong to Turbo Circuit
    if (!this.settings.records) this.settings.records = { circuit: { tt: this.settings.tt || {} } };
    this.proj = { index: -1, s: 0, lateral: 0, tx: 0, tz: 1, nx: 1, nz: 0 };
    this.acc = 0;
    this.last = performance.now();
    this.time = 0;
    this.wheelPts = [new THREE.Vector3(), new THREE.Vector3()];
    this.offroad = false;
    this.perf = { t: 0, frames: 0 };
    this.input = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    this.view = 'race';
    this.mode = 'sp';
    this.garageIndex = 0;
    this.garageReturn = 'menu';
    this.settingsReturn = 'menu';
  }

  /** Records of a track: time-trial boards per lap count + best-lap reference (splits, ghost). */
  rec(id = this.track ? this.track.id : this.settings.track) {
    const all = (this.settings.records ||= {});
    return (all[id] ||= { tt: {} });
  }

  bestTime() {
    const b = this.rec().tt[this.settings.laps];
    return b && b.length ? b[0].time : null;
  }

  save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.settings)); } catch { /* storage blocked */ }
  }

  // ================================================================== init
  async init() {
    const ui = this.ui;
    if (this.isTouch) document.body.classList.add('is-touch');
    // platform: AdMob in the store apps (VITE_TARGET=app), otherwise the CrazyGames SDK.
    // Initialised in parallel with the scene build; never blocks the game for long.
    if (import.meta.env.VITE_TARGET === 'app') {
      const { AppPlatform } = await import('./platform-app.js');
      this.platform = new AppPlatform();
      document.body.classList.add('is-app');
    } else {
      this.platform = new Platform();
    }
    const platformReady = this.platform.init().then(() => this.platform.loadingStart());
    // reconnect to an online race straight away (before the heavy scene build) so the seat is kept
    this.mp = new Multiplayer(this);
    this.account = new Account(this);
    this.settings.carType = this.account.profile.selected;
    this.mp.earlyReconnect();
    ui.setLoading(0.04, 'Starting engine…');
    await nextFrame();

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    } catch (e) {
      ui.loadingError('WebGL is not available. Try another browser or enable hardware acceleration.');
      throw e;
    }
    this.renderer = renderer;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(renderer.domElement);
    renderer.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.pause(); });

    const scene = (this.scene = new THREE.Scene());
    scene.fog = new THREE.Fog(0xd6e2ec, 260, 1450);
    this.camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 3200);

    this._buildSky();
    this._buildLights();
    ui.setLoading(0.1, 'Mixing the sky…');
    await nextFrame();

    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    if (!TRACK_IDS.includes(this.settings.track)) this.settings.track = DEFAULT_TRACK;
    this.aniso = aniso;
    this.track = new Track({ id: this.settings.track, mobile: this.isTouch, anisotropy: aniso });
    scene.add(this.track.group);
    this._applyTheme(this.track.theme);
    const stages = this.track.stages();
    for (let i = 0; i < stages.length; i++) {
      const [label, fn] = stages[i];
      ui.setLoading(0.12 + (i / stages.length) * 0.6, label + '…');
      await nextFrame();
      fn();
    }

    ui.setLoading(0.75, 'Polishing the paint…');
    await nextFrame();
    if (!CAR_TYPES.some((t) => t.id === this.settings.carType)) this.settings.carType = 'vortex';
    this.phys = new VehiclePhysics(specFor(this.settings.carType));
    this.car = new CarModel(this.settings.carType, this.account.lookFor(this.settings.carType));
    scene.add(this.car.root);
    this.fx = new EffectsManager(scene, this.settings.quality);
    this.speedfx = new SpeedFX(document.getElementById('speedfx'));
    this.speedfx.setQuality(this.settings.quality);
    this.rig = new CameraRig(this.camera);
    this.rig.zoom = this.settings.zoom;
    this.rig.shakeEnabled = this.settings.camShake !== false;
    this.rig.setMode(this.settings.camera || 0);
    this.controls = new Controls();
    this.controls.bindTouch(document.getElementById('touch'));
    this.audio = new AudioEngine();
    this.audio.muted = !!this.settings.muted;
    this.audio.vol = { ...this.settings.vol };
    this.ads = new AdController(this);

    ui.setLoading(0.82, 'Opening the garage…');
    await nextFrame();
    this.garage = new Garage(renderer, { mobile: this.isTouch });
    this.garage.bindInput(renderer.domElement);
    this.postfx = new PostFX(renderer, scene, this.camera);
    this.pickups = new PickupVisuals(scene, this.track);
    this.local = new LocalRace(this);

    this._placeOnGrid();
    this._applyQuality();
    window.addEventListener('resize', () => this._resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this._resize(), 200));
    this._resize();

    ui.setLoading(0.9, 'Warming up shaders…');
    await nextFrame();
    this.rig.update(0.016, this.phys, 'orbit');
    this.car.update(0.016, this.phys);
    renderer.compile(scene, this.camera);
    this.garage.show(this.settings.carType, this.account.lookFor(this.settings.carType));
    this.garage.update(0.016);
    renderer.compile(this.garage.scene, this.garage.camera);
    this._render(0.016);

    ui.initMinimap(this.track.outline(), this.track.bounds);
    this.garageUI = new GarageController(this);
    ui.setSeg('laps-seg', this.settings.laps);
    ui.setSeg('quality-seg', this.settings.quality);
    ui.setQualityHint(this.settings.quality);
    ui.setSeg('camera-seg', this.settings.camera || 0);
    ui.setVolumes(this.settings.vol, this.settings.muted);
    ui.setToggle('shake-toggle', this.settings.camShake !== false);
    ui.setToggle('speedfx-toggle', this.settings.speedFx !== false);
    ui.setCamDist(this.settings.zoom);
    ui.setCar(carType(this.settings.carType));
    ui.setBest(this.bestTime(), this.settings.laps);
    ui.setProfile(this.account.profile);
    this.account.onChange((p) => {
      ui.setProfile(p);
      // keep the displayed car in sync with the server profile while in menus
      if (p.selected !== this.settings.carType || this.state === 'menu') {
        this.settings.carType = p.selected;
        this.save();
        if (this.state === 'menu' || this.state === 'garage') this.applyCar(p.selected, this.account.lookFor(p.selected));
      }
    });
    ui.setToggle('pw-toggle', this.settings.powerups);
    this._bindEvents();

    ui.setLoading(1, 'Ready');
    await platformReady;
    this._bindPlatform();
    await nextFrame();
    this.toMenu();
    this.ready = true;
    this.platform.loadingStop();
    if (import.meta.env.DEV) window.__game = this;
    requestAnimationFrame(this._loop);
    this.mp.tryResume(); // a page reload during an online race puts you back in
    this.account.connect().then(() => this.garageUI.renderDailyButton()); // load the server profile
    this._platformLaunch();
  }

  // ================================================================== CrazyGames platform
  _bindPlatform() {
    const p = this.platform, ui = this.ui;
    // the platform's mute setting has priority over the in-game sound settings
    p.hooks.settings = (st) => this.audio.setExternalMute('platform', st.muteAudio);
    this.audio.setExternalMute('platform', p.settings.muteAudio);
    p.onAuth(() => this.syncCrazyGamesUser());
    p.hooks.back = () => this.handleBack(); // Android hardware back button (store app)
    const privacy = document.getElementById('privacy-row');
    if (privacy) privacy.classList.toggle('hidden', !p.privacyOptionsRequired);
    p.onJoinRoom((code) => { if (code && !this.inActiveRace()) this._joinInvite(code); });
    document.body.classList.toggle('on-crazygames', p.ready);
    this.account.onChange(() => { if (ui.current === 'finish') this.updateResultBonus(); });
    this._renderCgAccount();
  }

  /** Started from an invite link, or CrazyGames "instant multiplayer": go straight to a room. */
  _platformLaunch() {
    // "request the user every game start" (CrazyGames account requirements)
    this.syncCrazyGamesUser();
    const code = this.platform.inviteRoom();
    if (code) { this._joinInvite(code); return; }
    if (this.platform.instantMultiplayer) this.mp.open().then(() => { if (this.mp.connected && !this.mp.room) this.mp.createRoom(); });
  }

  async _joinInvite(code) {
    await this.mp.open();
    if (this.mp.connected) this.mp.joinRoom(code);
  }

  /** Logged in to CrazyGames? Link this device's session to that account (the server verifies the token). */
  async syncCrazyGamesUser() {
    const p = this.platform;
    if (!p.accountsAvailable || this._cgSyncing) { this._renderCgAccount(); return; }
    this._cgSyncing = true;
    try {
      const user = await p.getUser();
      this.cgUser = user;
      if (user) {
        const token = await p.getUserToken();
        const r = await this.account.linkCrazyGames(token);
        this.cgLinkError = r.ok ? null : r.error;
        if (r.ok && r.name) this.ui.setMpName(r.name);
      }
    } finally {
      this._cgSyncing = false;
      this._renderCgAccount();
    }
  }

  _renderCgAccount() {
    const show = this.platform.accountsAvailable;
    document.getElementById('cg-account').classList.toggle('hidden', !show);
    if (!show) return;
    const u = this.cgUser;
    const linked = this.account.profile.linked;
    document.getElementById('cg-status').textContent = !u ? 'Playing as a guest'
      : linked ? `Logged in as ${u.username}`
      : `Logged in as ${u.username} (progress sync unavailable: ${this.cgLinkError || 'offline'})`;
    document.getElementById('cg-login').classList.toggle('hidden', !!u);
  }

  /** Android back button: true if the game handled it; false at the main menu (the app minimises). */
  handleBack() {
    const cur = this.ui.current;
    if (this.platform.adActive || this._trackLoad) return true;
    if (this.state === 'local') { this.pause(); return true; }
    if (this.state === 'paused') { if (cur === 'pause') this.resume(); else this.back(); return true; }
    if (this.state === 'mp' && this.mp.phase === 'race') { this.mp.toggleMenu(); return true; }
    if (cur === 'lobby') { this.mp.leave(); return true; }
    if (cur === 'finish') return true; // results: use the buttons
    if (cur && cur !== 'menu') { this.audio.back(); this.back(); return true; }
    return false;
  }

  /** True while the player is racing (countdown included): no ads, gameplayStart is on. */
  inActiveRace() {
    if (this.state === 'local' || this.state === 'paused') return !!this.local.active && (this.local.phase === 'countdown' || this.local.phase === 'racing');
    if (this.state === 'mp') return this.mp.phase === 'race';
    return false;
  }

  /** Remember which reward the profile had before this race, so the bonus only offers the new one. */
  markRaceStart() {
    this._rewardMark = this.account.ads ? this.account.ads.doubleFor : null;
    this._doubled = false;
  }

  /** Results screen: optional "watch an ad to double your coins" (or a notice why it's unavailable). */
  updateResultBonus() {
    const a = this.account.ads, el = document.getElementById('res-bonus'), note = document.getElementById('res-adnote');
    const fresh = !!(a && a.double > 0 && a.doubleFor && a.doubleFor !== this._rewardMark && !this._doubled);
    const can = fresh && this.ads.canReward;
    el.classList.toggle('hidden', !can);
    if (can) document.getElementById('res-double-n').textContent = `+${a.double}`;
    const blocked = fresh && this.platform.ready && this.platform.adblock;
    note.classList.toggle('hidden', !blocked);
    if (blocked) note.textContent = 'Ad bonuses are unavailable while an ad blocker is active.';
  }

  async _adDouble() {
    const btn = document.getElementById('res-double');
    if (btn.disabled) return;
    btn.disabled = true;
    const r = await this.ads.rewarded('double');
    btn.disabled = false;
    if (r.ok) {
      this._doubled = true;
      this.audio.buy();
      this.ui.toast(`+${r.coins} BONUS COINS`, 2200);
      document.getElementById('res-rewards').insertAdjacentHTML('beforeend', `<p class="rw-note">+${r.coins} bonus coins from the ad. Thanks!</p>`);
    } else if (r.error) {
      this.ui.toast(r.error, 2600);
    }
    this.updateResultBonus();
  }

  /** "Play again" style buttons: the only place a midgame ad may appear. */
  async _continueAfterRace(fn) {
    if (this._continuing) return;
    this._continuing = true;
    try {
      await this.ads.betweenRaces();
    } finally {
      this._continuing = false;
    }
    fn();
  }

  _bindMultiplayer() {
    const ui = this.ui, mp = this.mp;
    ui.on('mp-quick', () => mp.quickMatch());
    ui.on('mp-create', () => mp.createRoom());
    ui.on('mp-join', () => mp.joinRoom(ui.mpCode()));
    ui.on('mp-leave', () => mp.leave());
    ui.on('mp-ready', () => mp.toggleReady());
    ui.on('mp-start', () => mp.start());
    ui.on('mp-copy', async () => {
      // on CrazyGames, share the platform invite link (opens the game straight into this room)
      const code = mp.room && mp.room.code;
      const link = code && this.platform.ready ? await this.platform.inviteLink(code) : null;
      ui.copyCode(link || undefined);
    });
    ui.on('mpLaps', (v) => mp.setLaps(parseInt(v, 10)));
    ui.on('mp-name', (name) => mp.setName(name));
    ui.on('mp-powerups', () => mp.togglePowerups());
    ui.on('mp-again', () => this._continueAfterRace(() => mp.again(true)));
    ui.on('mp-lobby', () => mp.again(false));
    ui.on('mp-garage', () => this.openGarage());
    ui.on('mp-track-prev', () => mp.cycleTrack(-1));
    ui.on('mp-track-next', () => mp.cycleTrack(1));
  }

  _buildSky() {
    const uniforms = {
      top: { value: new THREE.Color(0x2a66c9) },
      horizon: { value: new THREE.Color(0xdbe6ef) },
      bottom: { value: new THREE.Color(0xb7c6ad) },
      sunDir: { value: SUN_DIR.clone() },
      uTime: { value: 0 },
    };
    this.skyUniforms = uniforms;
    const mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = p.xyww;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; uniform vec3 sunDir; uniform float uTime;
        varying vec3 vDir;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
        }
        float fbm(vec2 p) {
          float v = 0.0, a = 0.5;
          for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; }
          return v;
        }
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 col = h > 0.0 ? mix(horizon, top, pow(smoothstep(0.0, 1.0, h), 0.5))
                             : mix(horizon, bottom, smoothstep(0.0, -0.15, h));
          float s = max(dot(d, sunDir), 0.0);
          // clouds on a virtual plane
          if (h > 0.0) {
            vec2 uv = d.xz / (h + 0.08) * 0.9 + vec2(uTime * 0.004, uTime * 0.0015);
            float n = fbm(uv * 1.3);
            float c = smoothstep(0.5, 0.78, n) * smoothstep(0.0, 0.22, h);
            vec3 lit = mix(vec3(0.82, 0.86, 0.93), vec3(1.0, 0.98, 0.94), smoothstep(0.55, 0.85, n));
            lit += vec3(1.0, 0.85, 0.6) * pow(s, 8.0) * 0.5;
            col = mix(col, lit, c * 0.9);
          }
          col += vec3(1.0, 0.9, 0.72) * (pow(s, 1200.0) * 6.0 + pow(s, 16.0) * 0.28 + pow(s, 3.0) * 0.06);
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this._skyMat = mat;
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1500, 32, 16), mat);
    this.sky.renderOrder = -1;
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);

    this._bakeEnvironment();
  }

  /** Reflection/ambient environment map rendered from the current sky. */
  _bakeEnvironment() {
    const envScene = new THREE.Scene();
    const ball = new THREE.SphereGeometry(100, 32, 16);
    envScene.add(new THREE.Mesh(ball, this._skyMat));
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    if (this.scene.environment) this.scene.environment.dispose();
    this.scene.environment = pmrem.fromScene(envScene, 0.02, 0.1, 500).texture;
    this.scene.environmentIntensity = 0.7;
    pmrem.dispose();
    ball.dispose();
  }

  /** Track theme: sky colours, fog, sun and ambient light. */
  _applyTheme(T) {
    const u = this.skyUniforms;
    u.top.value.set(T.sky.top);
    u.horizon.value.set(T.sky.horizon);
    u.bottom.value.set(T.sky.bottom);
    this.scene.fog.color.set(T.fog.color);
    this.scene.fog.near = T.fog.near;
    this.scene.fog.far = T.fog.far;
    this.hemi.color.set(T.hemi.sky);
    this.hemi.groundColor.set(T.hemi.ground);
    this.hemi.intensity = T.hemi.intensity;
    this.sun.color.set(T.sun.color);
    this.sun.intensity = T.sun.intensity;
    this._bakeEnvironment();
  }

  /**
   * Switch to another track: dispose the current scenery, build the new one behind the loading
   * screen, and return to the screen that was showing. Resolves once the track is ready.
   */
  loadTrack(id) {
    if (!TRACK_IDS.includes(id)) id = DEFAULT_TRACK;
    if (this.track && this.track.id === id) return Promise.resolve(false);
    if (this._trackLoad && this._trackLoad.id === id) return this._trackLoad.p;
    const ui = this.ui;
    const p = (async () => {
      const back = ui.current;
      ui.showScreen('loading');
      ui.setLoading(0.05, `Loading ${trackDef(id).name}…`);
      await nextFrame();
      this.pickups.dispose();
      this.track.dispose();
      const track = new Track({ id, mobile: this.isTouch, anisotropy: this.aniso });
      const stages = track.stages();
      for (let i = 0; i < stages.length; i++) {
        const [label, fn] = stages[i];
        ui.setLoading(0.08 + (i / stages.length) * 0.82, label + '…');
        await nextFrame();
        fn();
      }
      this.track = track;
      this.scene.add(track.group);
      this.pickups = new PickupVisuals(this.scene, track);
      this._applyTheme(track.theme);
      this.fx.clear();
      ui.initMinimap(track.outline(), track.bounds);
      if (this.state === 'menu' || this.state === 'garage') this._placeOnGrid();
      ui.setLoading(0.95, 'Warming up shaders…');
      await nextFrame();
      this.renderer.compile(this.scene, this.camera);
      this.settings.track = id;
      this.save();
      ui.setLoading(1, 'Ready');
      ui.showScreen(back === 'loading' ? 'menu' : back);
      this._trackLoad = null;
      return true;
    })();
    this._trackLoad = { id, p };
    return p;
  }

  _buildLights() {
    this.hemi = new THREE.HemisphereLight(0xcfe0ff, 0x56703a, 0.75);
    this.scene.add(this.hemi);
    const sun = (this.sun = new THREE.DirectionalLight(0xffe7c7, 2.6));
    sun.castShadow = true;
    const sc = sun.shadow.camera;
    sc.left = -48; sc.right = 48; sc.top = 48; sc.bottom = -48;
    sc.near = 10; sc.far = 320;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.035;
    sun.shadow.radius = 3;
    this.scene.add(sun, sun.target);
    // light-space basis for shadow texel snapping (prevents shimmering while driving)
    this._lr = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), SUN_DIR).normalize();
    this._lu = new THREE.Vector3().crossVectors(SUN_DIR, this._lr).normalize();
  }

  _applyQuality() {
    const q = QUALITY[this.settings.quality];
    const dpr = window.devicePixelRatio || 1;
    this.pixelRatio = Math.min(dpr, q.pr);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.sun.castShadow = q.shadows;
    if (this.fx) { this.fx.setQuality(this.settings.quality); this.speedfx.setQuality(this.settings.quality); }
    const size = this.isTouch ? 1024 : 2048;
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    }
    this.usePost = q.post;
    this.perf = { t: 0, frames: 0 };
    this._resize();
    this._pausedRendered = false;
  }

  _resize() {
    if (!this.renderer) return;
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.rig.setAspect(w / h);
    this.garage.setAspect(w / h);
    this.postfx.setSize(w, h, this.renderer.getPixelRatio());
    this.viewH = h * this.renderer.getPixelRatio();
    this._pausedRendered = false;
  }

  _bindEvents() {
    const ui = this.ui, c = this.controls;
    ui.on('click', () => { this.audio.unlock(); this.audio.click(); if (!this.ready && !this.audio.music) return; if (!this._driving()) this.audio.setTheme('menu'); });
    ui.on('hover', () => this.audio.hover());
    ui.on('toggle-shake', () => { this.settings.camShake = !this.settings.camShake; this.rig.shakeEnabled = this.settings.camShake; ui.setToggle('shake-toggle', this.settings.camShake); this.save(); });
    ui.on('toggle-speedfx', () => { this.settings.speedFx = !this.settings.speedFx; ui.setToggle('speedfx-toggle', this.settings.speedFx); this.speedfx.setEnabled(this.settings.speedFx); this.save(); });
    ui.on('camDist', (v) => { this.rig.zoom = v; this.settings.zoom = v; this.save(); });
    ui.on('play', () => this.openModes());
    ui.on('mode', (m) => this.pickMode(m));
    ui.on('start', () => this.startRace(this.setupMode));
    ui.on('track-prev', () => this.cycleSetupTrack(-1));
    ui.on('track-next', () => this.cycleSetupTrack(1));
    ui.on('pw-toggle', () => {
      this.settings.powerups = !this.settings.powerups;
      ui.setToggle('pw-toggle', this.settings.powerups);
      this.save();
    });
    // results screen buttons mean different things online and offline
    // (decided by which race produced the results, not by the current state, which can change underneath)
    ui.on('res-primary', () => {
      if (ui.current !== 'finish' && ui.current !== 'lobby') return;
      if (ui.resultsMode === 'online') this._continueAfterRace(() => this.mp.again(true));
      else if (ui.current === 'finish') this._continueAfterRace(() => { if (this.ui.current === 'finish') this.restart(); });
    });
    ui.on('ad-double', () => this._adDouble());
    ui.on('garage-ad', () => this.garageUI.adUnlock());
    ui.on('privacy-options', () => this.platform.showPrivacyOptions && this.platform.showPrivacyOptions());
    ui.on('cg-login', async () => {
      const u = await this.platform.showAuthPrompt(); // only from the player's own click, never automatic
      if (u) this.syncCrazyGamesUser();
    });
    ui.on('res-secondary', () => {
      if (ui.current !== 'finish') return;
      if (ui.resultsMode === 'online') this.mp.again(false);
      else { this.local.stop(); this.toMenu(); }
    });
    ui.on('multiplayer', () => this.mp.open());
    this._bindMultiplayer();
    ui.on('garage', () => this.openGarage());
    ui.on('settings', () => this.openSettings());
    ui.on('back', () => { this.audio.back(); this.back(); });
    ui.on('pause', () => this.togglePause());
    ui.on('resume', () => this.resume());
    ui.on('restart', () => this.restart());
    ui.on('menu', () => {
      if (this.mode === 'mp' || this.mp.phase !== 'off') this.mp.close();
      this.local.stop();
      this.toMenu();
    });
    ui.on('camera', () => this.cycleCamera());
    ui.on('mute', () => this.toggleMute());
    ui.on('car-prev', () => this.garageUI.browse(-1));
    ui.on('car-next', () => this.garageUI.browse(1));
    ui.on('garage-action', () => this.garageUI.action());
    ui.on('daily', () => { this.garageUI.renderDaily(); ui.showScreen('daily'); this.account.refresh().then(() => this.garageUI.renderDaily()); });
    ui.on('daily-claim', () => this.garageUI.claimDaily());
    ui.on('laps', (v) => {
      this.settings.laps = parseInt(v, 10) || 3;
      ui.setBest(this.bestTime(), this.settings.laps);
      this.save();
      if (ui.current === 'setup') this.pickMode(this.setupMode);
    });
    ui.on('quality', (v) => { this.settings.quality = v; ui.setQualityHint(v); this._applyQuality(); this.save(); });
    ui.on('cameraDefault', (v) => {
      this.settings.camera = parseInt(v, 10) || 0;
      this.rig.setMode(this.settings.camera);
      this.save();
    });
    ui.on('volume', (ch, v) => {
      this.audio.unlock();
      this.settings.vol[ch] = v;
      this.audio.setVolumes(this.settings.vol);
      if (this.settings.muted && v > 0) this.toggleMute();
      this.save();
    });

    c.on('camera', () => { if (this._driving()) this.cycleCamera(); });
    c.on('pause', () => {
      const cur = ui.current;
      if (['setup', 'garage', 'settings', 'mp', 'modes'].includes(cur)) this.back();
      else if (cur === 'lobby' || cur === 'finish') return;
      else this.togglePause();
    });
    c.on('respawn', () => (this.state === 'mp' ? this.mp.respawn() : this.local.respawn()));
    c.on('mute', () => this.toggleMute());
    c.on('zoom', (d) => {
      if (!this._driving()) return;
      this.rig.adjustZoom(d);
      this.settings.zoom = this.rig.zoom;
      this.save();
    });
    c.on('confirm', () => {
      if (ui.current === 'menu') this.openModes();
      else if (ui.current === 'setup') this.startRace(this.setupMode);
      else if (this.state === 'local' && this.local.finishShown) this._continueAfterRace(() => this.restart());
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (this.state === 'local' && this.local.phase !== 'finished') this.pause();
        this.audio.suspend();
      } else if (this.state !== 'paused') {
        this.audio.resume();
      }
    });
  }

  _driving() { return this.state === 'local' || this.state === 'mp'; }

  // ================================================================== navigation
  _placeOnGrid() {
    const f = this.track.frameAt(-GRID_SLOT.back, GRID_SLOT.lateral);
    this.phys.reset(f.x, f.z, f.heading);
    this.proj.index = -1;
    this.track.project(this.phys.x, this.phys.z, -1, this.proj);
    this.fx.clear();
    this.acc = 0;
  }

  _setView(v) {
    this.view = v;
    this.garage.active = v === 'garage';
    this._pausedRendered = false;
  }

  toMenu() {
    this.state = 'menu';
    this.audio.setTheme('menu');
    this._setView('race');
    this._placeOnGrid();
    this.pickups.setEnabled(false);
    this.car.setBoost(0);
    this.car.setBraking(false);
    this.track.setStartLights(0);
    this.controls.clear();
    this.ui.setHud(false);
    this.ui.setTouch(false);
    this.ui.wrongWay(false);
    this.ui.countdown(null);
    this.ui.setBest(this.bestTime(), this.settings.laps);
    this.ui.showScreen('menu');
    this.audio.resume();
  }

  openModes() {
    this.state = 'menu';
    this._setView('race');
    this.ui.showScreen('modes');
  }

  /** Mode cards: online modes go to the multiplayer flow, offline ones to the setup screen. */
  pickMode(m) {
    if (m === 'quick') { this.mp.open({ thenQuick: true }); return; }
    if (m === 'private') { this.mp.open(); return; }
    this.setupMode = m;
    if (!TRACK_IDS.includes(this.setupTrackId)) this.setupTrackId = this.track.id;
    const s = this.settings, rec = this.rec(this.setupTrackId);
    this.ui.setupFor(m, {
      laps: s.laps, powerups: s.powerups,
      board: (rec.tt[s.laps] || []).map((b) => ({ ...b, carName: carType(b.car).name })),
      bestLap: rec.tt.bestLap ? rec.tt.bestLap.time : null,
    });
    const geo = this.trackGeometry(this.setupTrackId);
    this.ui.setupTrack({
      ...geo.def, length: geo.length, corners: geo._apexes(1 / 150).length, points: geo.outline(), bounds: geo.bounds,
      index: TRACK_IDS.indexOf(this.setupTrackId), count: TRACK_IDS.length,
    });
    this.ui.showScreen('setup');
  }

  /** Track picker on the setup screen. */
  cycleSetupTrack(d) {
    const i = TRACK_IDS.indexOf(this.setupTrackId);
    this.setupTrackId = TRACK_IDS[(i + d + TRACK_IDS.length) % TRACK_IDS.length];
    this.audio.swoosh();
    this.pickMode(this.setupMode || 'timetrial');
  }

  /** Geometry-only track (no meshes) for previews: cheap, cached. */
  trackGeometry(id) {
    this._geo ||= new Map();
    if (this.track && this.track.id === id) return this.track;
    if (!this._geo.has(id)) this._geo.set(id, new Track({ id }));
    return this._geo.get(id);
  }

  openSetup() { this.pickMode(this.setupMode || 'timetrial'); }

  openGarage() {
    this.garageReturn = ['setup', 'mp'].includes(this.ui.current) ? this.ui.current : 'menu';
    this.state = 'garage';
    this._setView('garage');
    this.ui.showScreen('garage');
    this.garageUI.open();
    this.audio.swoosh();
  }

  /** Put a car with a given look on the grid (menus) or as the race car. */
  applyCar(id, look) {
    const key = id + JSON.stringify(look);
    if (this.car && this._carKey === key) return;
    this._carKey = key;
    if (this.car) this.car.dispose();
    this.car = new CarModel(id, look);
    this.scene.add(this.car.root);
    this.phys.spec = specFor(id);
    if (this.state === 'menu' || this.state === 'garage') this._placeOnGrid();
    this.car.update(0.016, this.phys);
    this.ui.setCar(carType(id));
  }

  onCarSelected(id) {
    this.settings.carType = id;
    this.save();
    this.applyCar(id, this.account.lookFor(id));
    this.mp.setName(this.settings.name || ''); // tells the server our new car if we're in a lobby
  }

  onLoadoutSaved(id) {
    if (id === this.settings.carType) this.applyCar(id, this.account.lookFor(id));
  }

  openSettings() {
    this.settingsReturn = this.state === 'paused' || this.state === 'mp' ? 'pause' : 'menu';
    this.ui.showScreen('settings');
  }

  back() {
    const cur = this.ui.current;
    if (cur === 'garage') {
      this.garageUI.close();
      this.state = 'menu';
      this._setView('race');
      this.applyCar(this.settings.carType, this.account.lookFor(this.settings.carType));
      this.ui.showScreen(this.garageReturn);
      if (this.garageReturn === 'mp') { this.ui.setMpCar(carType(this.settings.carType).name); this.mp.setName(this.settings.name || ''); }
    } else if (cur === 'settings') {
      this.ui.showScreen(this.settingsReturn);
    } else if (cur === 'mp') {
      this.mp.close();
      this.ui.showScreen('modes');
    } else if (cur === 'setup') {
      this.ui.showScreen('modes');
    } else {
      this.ui.showScreen('menu');
    }
  }

  /** Offline race: 'timetrial' or 'practice'. */
  async startRace(mode = this.setupMode || 'timetrial') {
    this.audio.unlock();
    this.audio.resume();
    // load the track picked on the setup screen first (shows the loading screen if it changes)
    if (this.setupTrackId && this.setupTrackId !== this.track.id) {
      if (this._starting) return;
      this._starting = true;
      try { await this.loadTrack(this.setupTrackId); } finally { this._starting = false; }
    }
    this._setView('race');
    this.setupMode = mode;
    this.state = 'local';
    this.markRaceStart();
    this.local.start(mode, { laps: this.settings.laps, powerups: this.settings.powerups });
  }

  restart() {
    if (this.state === 'mp') return;
    this.startRace(this.local.mode || this.setupMode);
  }

  pause() {
    if (this.state !== 'local') return;
    this.prevState = this.state;
    this.state = 'paused';
    this.controls.clear();
    this.ui.showScreen('pause');
    this.ui.setTouch(false);
    this.audio.suspend();
  }

  resume() {
    if (this.state === 'mp') { this.mp.toggleMenu(false); return; }
    if (this.state !== 'paused') return;
    this.state = this.prevState || 'local';
    this.ui.showScreen(null);
    this.ui.setTouch(this.isTouch);
    this.audio.resume();
    this.last = performance.now();
  }

  togglePause() {
    // online races can't be paused: the menu opens on top while the race carries on
    if (this.state === 'mp') { this.mp.toggleMenu(); return; }
    if (this.state === 'paused') {
      if (this.ui.current === 'pause') this.resume();
    } else this.pause();
  }

  cycleCamera() {
    if (!this._driving()) return;
    const name = this.rig.cycle();
    this.ui.cameraName(name);
  }

  toggleMute() {
    this.audio.unlock();
    this.settings.muted = !this.settings.muted;
    this.audio.setMuted(this.settings.muted);
    this.ui.setMuted(this.settings.muted);
    this.save();
  }

  // ================================================================== loop
  _loop = (now) => {
    requestAnimationFrame(this._loop);
    const raw = Math.max(0, (now - this.last) / 1000);
    const dt = Math.min(0.05, raw);
    this.rawDt = Math.min(0.25, raw); // online races keep real time for the input clock
    this.last = now;
    if (this.state === 'paused') {
      this.platform.gameplay(false);
      if (!this._pausedRendered) { this._render(0); this._pausedRendered = true; }
      return;
    }
    this._pausedRendered = false;
    if (this.ready) this.platform.gameplay(this.inActiveRace());
    this.update(dt);
    this._render(dt);
    this._watchPerf(dt);
  };

  _render(dt) {
    const garage = this.view === 'garage';
    const scene = garage ? this.garage.scene : this.scene;
    const cam = garage ? this.garage.camera : this.camera;
    if (this.usePost) {
      this.postfx.setView(scene, cam, garage ? { bloom: 0.4, vignette: 0.42 } : { bloom: 0.28, vignette: 0.3 });
      this.postfx.render(dt);
    } else {
      this.renderer.render(scene, cam);
    }
  }

  update(dt) {
    this.time += dt;
    this.skyUniforms.uTime.value = this.time;
    if (this.view === 'garage') {
      this.garage.update(dt);
      if (this.garage.dragging || this.garage.idle < 0.1) this.ui.hideGarageHint();
      this.audio.update({ active: false });
      return;
    }

    this.pickups.update(dt);

    if (this.state === 'mp') {
      const r = this.mp.update(dt);
      this.offroad = r.offroad;
      this._present(dt, r.rp, r.input, 'race', r.idle);
      return;
    }

    if (this.state === 'local') {
      const r = this.local.update(dt);
      this.offroad = r.offroad;
      this._present(dt, r.rp, r.input, r.view, r.idle);
      return;
    }

    // menus: the selected car sits on the grid with an orbiting camera
    const input = ZERO_INPUT;
    this.car.setBoost(0);
    this._present(dt, this.phys, input, 'orbit', true, { shift: this.ui.current === 'menu' ? 1 : 0 });
  }

  /** Everything after the simulation: car visuals, effects, camera, shadows, audio. */
  _present(dt, phys, input, view, idle, camOpts = {}) {
    this.car.update(dt, phys);
    const driving = this._driving();
    const speed = Math.hypot(phys.vx || 0, phys.vz || 0);
    const g = this._gear(input, phys, idle);
    // lift-off backfire (visual + sound) on a hot engine
    const backfire = driving && this._lastThr > 0.5 && !input.throttle && g.rpm > 0.72 && Math.random() < 0.55;
    this._lastThr = input.throttle;
    this.fx.car(dt, 'me', this.car, {
      vx: phys.vx || 0, vz: phys.vz || 0, speed, slip: phys.slip || 0, drift: phys.drift || 0,
      offroad: !!phys.offroadFx, braking: !!phys.braking, throttle: input.throttle, boost: phys.boostVis || 0,
      impact: phys.impactFx || 0, hitNx: phys.hitNx, hitNz: phys.hitNz, backfire,
    });
    phys.impactFx = 0;
    this.fx.update(dt);
    this.rig.update(dt, phys, view, camOpts);
    if (driving && this.settings.speedFx) this.speedfx.update(dt, Math.abs(phys.forwardSpeed || 0) * 3.6, phys.boostVis || 0);
    else if (this.speedfx.level) this.speedfx.clear();
    // shadow frustum follows the car, snapped to shadow texels
    const texel = 96 / this.sun.shadow.mapSize.x;
    const a = Math.round((phys.x * this._lr.x + phys.z * this._lr.z) / texel) * texel;
    const b = Math.round((phys.x * this._lu.x + phys.z * this._lu.z) / texel) * texel;
    const tx = this._lr.x * a + this._lu.x * b, tz = this._lr.z * a + this._lu.z * b;
    const ty = this._lr.y * a + this._lu.y * b;
    this.sun.target.position.set(tx, ty, tz);
    this.sun.position.set(tx + SUN_DIR.x * 160, ty + SUN_DIR.y * 160, tz + SUN_DIR.z * 160);
    this.sun.target.updateMatrixWorld();
    this.sky.position.copy(this.camera.position);
    this.fx.setViewport(this.viewH, this.camera.fov);
    this.audio.update({
      rpm: g.rpm, throttle: input.throttle, slip: phys.slip || 0, drift: phys.drift || 0, braking: !!phys.braking,
      offroad: !!phys.offroadFx, boost: phys.boostVis || 0, gear: g.gear,
      speed: Math.abs(phys.forwardSpeed || 0), active: this.state !== 'menu' && this.state !== 'garage',
    });
    if (backfire) this.audio.backfire();
    return g;
  }

  _gear(input, phys = this.phys, idle = false) {
    const v = phys.forwardSpeed, a = Math.abs(v);
    if (idle) {
      // revving on the grid
      const want = this.controls.read().throttle > 0 && this.state !== 'menu' ? 1 : 0;
      this._rev = Math.max(0, Math.min(1, (this._rev || 0) + (want ? 0.05 : -0.035)));
      return { gear: 'N', rpm: 0.12 + this._rev * 0.8 };
    }
    if (v < -0.5) return { gear: 'R', rpm: clamp(0.2 + a / 11, 0.2, 1) };
    if (a < 0.5 && !input.throttle) return { gear: 'N', rpm: 0.12 };
    let g = 1;
    while (g < 6 && a > GEAR_TOPS[g]) g++;
    const lo = GEAR_TOPS[g - 1], hi = GEAR_TOPS[g];
    return { gear: String(g), rpm: 0.25 + 0.75 * clamp((a - lo) / (hi - lo), 0, 1) };
  }

  /** Drop resolution, then post-processing, then shadows if the device can't hold ~45 fps. */
  _watchPerf(dt) {
    if (!this._driving() || document.hidden || dt >= 0.045) return;
    const p = this.perf;
    p.t += dt;
    p.frames++;
    if (p.t < 3) return;
    const fps = p.frames / p.t;
    p.t = 0; p.frames = 0;
    if (fps >= 45) return;
    if (this.pixelRatio > 0.8) {
      this.pixelRatio = Math.max(0.75, this.pixelRatio - 0.25);
      this.renderer.setPixelRatio(this.pixelRatio);
      this._resize();
    } else if (this.usePost) {
      this.usePost = false;
    } else if (this.sun.castShadow && fps < 40) {
      this.sun.castShadow = false;
    }
  }
}

export { CAMERA_MODES };
