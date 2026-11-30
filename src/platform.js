// CrazyGames SDK v3 integration (https://docs.crazygames.com/sdk/intro/).
// Every call is guarded: the game must run exactly the same when the SDK is missing
// (blocked script, offline, self-hosted domain where the SDK reports 'disabled') or when
// ads are unavailable (adblock, no fill, Basic Launch, cooldown). Nothing here pretends an
// ad played: rewards are only ever requested after the SDK's own adFinished callback.
//
// env:  'crazygames' (live on CrazyGames) | 'local' (localhost / ?useLocalSdk=true: demo ads
//       and demo users) | 'disabled' (any other domain) | 'none' (SDK script not loaded)

const INIT_TIMEOUT_MS = 8000;
const AD_START_TIMEOUT = { midgame: 6000, rewarded: 12000 }; // no adStarted by then: treat as unavailable
const AD_MAX_MS = 150000;                                      // hard cap on one ad break
const MIDGAME_MIN_GAP_MS = 180000;                             // SDK limit is ~3 min; don't even ask sooner

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

export class Platform {
  constructor() {
    this.env = 'none';
    this.sdk = null;
    this.ready = false;
    this.adblock = false;
    this.adsDisabled = false;   // set after an 'adsDisabled' error (Basic Launch, kids mode…)
    this.adActive = false;
    this.playing = false;
    this.loading = false;
    this.lastAdAt = 0;          // any ad (midgame or rewarded) — midgames count from both
    this.settings = { muteAudio: false, disableChat: false };
    this.hooks = { adStart() {}, adEnd() {}, settings() {} };
    this.log = [];
  }

  _note(msg) {
    this.log.push(`${new Date().toISOString().slice(11, 19)} ${msg}`);
    if (this.log.length > 60) this.log.shift();
    if (this.env === 'local' || import.meta.env.DEV) console.info('[platform]', msg);
  }

  /** Call once on the loading screen. Never throws. */
  async init() {
    const C = window.CrazyGames && window.CrazyGames.SDK;
    if (!C) { this._note('SDK script not loaded: running without CrazyGames features'); return this; }
    try {
      await withTimeout(Promise.resolve(C.init()), INIT_TIMEOUT_MS);
    } catch (e) {
      this.env = C.environment === 'disabled' ? 'disabled' : 'none';
      this._note(`SDK init failed (${(e && e.message) || e}): running without CrazyGames features`);
      return this;
    }
    this.env = C.environment || 'none';
    if (this.env !== 'crazygames' && this.env !== 'local') { this._note(`SDK environment '${this.env}': features off`); return this; }
    this.sdk = C;
    this.ready = true;
    this._note(`SDK ready (${this.env})`);
    try {
      const s = C.game.settings || {};
      this.settings = { muteAudio: !!s.muteAudio, disableChat: !!s.disableChat };
      C.game.addSettingsChangeListener((ns) => {
        this.settings = { muteAudio: !!(ns && ns.muteAudio), disableChat: !!(ns && ns.disableChat) };
        this.hooks.settings(this.settings);
      });
    } catch (e) { this._note('settings unavailable: ' + e.message); }
    this.checkAdblock();
    return this;
  }

  _try(fn, label) {
    if (!this.ready) return undefined;
    try { return fn(this.sdk); } catch (e) { this._note(`${label} failed: ${(e && e.message) || e}`); return undefined; }
  }

  async checkAdblock() {
    if (!this.ready) return false;
    try { this.adblock = !!(await withTimeout(this.sdk.ad.hasAdblock(), 5000)); } catch { this.adblock = false; }
    if (this.adblock) this._note('adblock detected: ad bonuses hidden');
    return this.adblock;
  }

  // ------------------------------------------------------------ game events
  loadingStart() { if (!this.loading) { this.loading = true; this._try((C) => C.game.loadingStart(), 'loadingStart'); } }
  loadingStop() { if (this.loading) { this.loading = false; this._try((C) => C.game.loadingStop(), 'loadingStop'); } }

  /** Idempotent: call every frame with "is the player actively playing right now". */
  gameplay(on) {
    on = !!on && !this.adActive;
    if (on === this.playing) return;
    this.playing = on;
    this._note(on ? 'gameplayStart' : 'gameplayStop');
    this._try((C) => (on ? C.game.gameplayStart() : C.game.gameplayStop()), on ? 'gameplayStart' : 'gameplayStop');
  }

  happytime() { this._try((C) => C.game.happytime(), 'happytime'); }

  // ------------------------------------------------------------ ads
  /** True when a rewarded button would actually work (never show a button that does nothing). */
  get rewardedAvailable() { return this.ready && !this.adblock && !this.adsDisabled; }
  get midgameDue() { return this.ready && !this.adblock && !this.adsDisabled && Date.now() - this.lastAdAt >= MIDGAME_MIN_GAP_MS; }

  /**
   * Plays an ad. Resolves (never rejects) with { ok:true } only on the SDK's adFinished,
   * otherwise { ok:false, code } ('unavailable' | 'adblock' | 'adsDisabled' | 'unfilled' |
   * 'adCooldown' | 'timeout' | 'busy' | 'other').
   */
  requestAd(type) {
    if (!this.ready) return Promise.resolve({ ok: false, code: 'unavailable' });
    if (this.adblock) return Promise.resolve({ ok: false, code: 'adblock' });
    if (this.adsDisabled) return Promise.resolve({ ok: false, code: 'adsDisabled' });
    if (this.adActive) return Promise.resolve({ ok: false, code: 'busy' });
    this.adActive = true;
    if (this.playing) this.gameplay(false);
    this._note(`requestAd(${type})`);
    return new Promise((resolve) => {
      let started = false, done = false;
      const finish = (res) => {
        if (done) return;
        done = true;
        clearTimeout(startT);
        clearTimeout(maxT);
        this.adActive = false;
        if (started) { this.lastAdAt = Date.now(); this.hooks.adEnd(); }
        if (res.code === 'adsDisabled') this.adsDisabled = true;
        if (res.code === 'adblock') this.adblock = true;
        this._note(`ad ${type}: ${res.ok ? 'finished' : 'not shown (' + res.code + ')'}`);
        resolve(res);
      };
      const startT = setTimeout(() => { if (!started) finish({ ok: false, code: 'timeout' }); }, AD_START_TIMEOUT[type] || 8000);
      const maxT = setTimeout(() => finish({ ok: false, code: 'timeout' }), AD_MAX_MS);
      const callbacks = {
        adStarted: () => { if (done) return; started = true; this._note(`ad ${type} started`); this.hooks.adStart(); },
        adFinished: () => finish({ ok: true }),
        adError: (err) => finish({ ok: false, code: (err && err.code) || 'other' }),
      };
      try {
        const r = this.sdk.ad.requestAd(type, callbacks);
        if (r && typeof r.catch === 'function') r.catch((err) => finish({ ok: false, code: (err && err.code) || 'other' }));
      } catch (err) {
        finish({ ok: false, code: (err && err.code) || 'other' });
      }
    });
  }

  // ------------------------------------------------------------ user (CrazyGames account)
  get accountsAvailable() { return this.ready && !!this._try((C) => C.user.isUserAccountAvailable, 'isUserAccountAvailable'); }

  async getUser() {
    if (!this.accountsAvailable) return null;
    try { return await this.sdk.user.getUser(); } catch (e) { this._note('getUser: ' + ((e && e.code) || e)); return null; }
  }

  /** Fresh token every time (the docs say not to store it). */
  async getUserToken() {
    if (!this.accountsAvailable) return null;
    try { return await this.sdk.user.getUserToken({ signingKeyType: 'IN_GAME_AUTH' }); } catch (e) { this._note('getUserToken: ' + ((e && e.code) || e)); return null; }
  }

  /** Only ever called from the player's own click on "Log in with CrazyGames". */
  async showAuthPrompt() {
    if (!this.accountsAvailable) return null;
    try { return await this.sdk.user.showAuthPrompt(); } catch (e) { this._note('showAuthPrompt: ' + ((e && e.code) || e)); return null; }
  }

  onAuth(fn) { this._try((C) => C.user.addAuthListener(fn), 'addAuthListener'); }

  // ------------------------------------------------------------ multiplayer rooms / invites
  get instantMultiplayer() { return !!this._try((C) => C.game.isInstantMultiplayer, 'isInstantMultiplayer'); }
  inviteRoom() {
    const v = this._try((C) => (C.game.getInviteParam ? C.game.getInviteParam('room') : C.game.inviteParams && C.game.inviteParams.room), 'getInviteParam');
    return typeof v === 'string' ? v : null;
  }
  /** The docs show both a sync and an awaited form, so accept either. */
  async inviteLink(code) {
    let v = this._try((C) => C.game.inviteLink({ room: code }), 'inviteLink');
    if (v && typeof v.then === 'function') { try { v = await v; } catch { v = null; } }
    return typeof v === 'string' ? v : null;
  }
  updateRoom(code, joinable) {
    this._try((C) => C.game.updateRoom(code ? { roomId: code, isJoinable: !!joinable, inviteParams: { room: code } } : { isJoinable: false }), 'updateRoom');
  }
  leftRoom() { this._try((C) => C.game.leftRoom(), 'leftRoom'); }
  onJoinRoom(fn) { this._try((C) => C.game.addJoinRoomListener((params) => fn(params && params.room)), 'addJoinRoomListener'); }
}
