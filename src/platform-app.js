// Store-app platform (Android / iOS via Capacitor). Same interface as src/platform.js (the
// CrazyGames one), so src/ads.js, the ad placement rules and the server-validated rewards work
// unchanged. Ads come from Google AdMob, behind Google's consent (UMP) flow and, on iOS, the
// App Tracking Transparency prompt. Only bundled into the app build (VITE_TARGET=app).
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { StatusBar } from '@capacitor/status-bar';
import { AdMob, InterstitialAdPluginEvents, RewardAdPluginEvents } from '@capacitor-community/admob';

// Google's public test ad units: used until real ids are provided at build time
// (VITE_ADMOB_<PLATFORM>_INTERSTITIAL / _REWARDED). Test ads never pay out and are safe to click.
const TEST_IDS = {
  android: { interstitial: 'ca-app-pub-3940256099942544/1033173712', rewarded: 'ca-app-pub-3940256099942544/5224354917' },
  ios: { interstitial: 'ca-app-pub-3940256099942544/4411468910', rewarded: 'ca-app-pub-3940256099942544/1712485313' },
};
const env = import.meta.env;
const REAL_IDS = {
  android: { interstitial: env.VITE_ADMOB_ANDROID_INTERSTITIAL, rewarded: env.VITE_ADMOB_ANDROID_REWARDED },
  ios: { interstitial: env.VITE_ADMOB_IOS_INTERSTITIAL, rewarded: env.VITE_ADMOB_IOS_REWARDED },
};

const AD_START_TIMEOUT = { midgame: 6000, rewarded: 8000 };
const AD_MAX_MS = 150000;
const MIDGAME_MIN_GAP_MS = 180000;
const RELOAD_DELAYS = [5000, 15000, 60000, 180000];

export class AppPlatform {
  constructor() {
    this.os = Capacitor.getPlatform(); // 'android' | 'ios'
    this.env = 'app';
    this.ready = false;
    this.adblock = false;
    this.adsDisabled = false;
    this.adActive = false;
    this.playing = false;
    this.loading = false;
    this.lastAdAt = 0;
    this.settings = { muteAudio: false, disableChat: false };
    this.hooks = { adStart() {}, adEnd() {}, settings() {}, back: () => false };
    this.log = [];
    const real = REAL_IDS[this.os] || {};
    this.testing = !(real.interstitial && real.rewarded);
    this.ids = this.testing ? TEST_IDS[this.os] : real;
    this.loaded = { midgame: false, rewarded: false };
    this.failures = { midgame: 0, rewarded: 0 };
    this.privacyOptionsRequired = false;
  }

  _note(msg) {
    this.log.push(`${new Date().toISOString().slice(11, 19)} ${msg}`);
    if (this.log.length > 60) this.log.shift();
    if (env.DEV || this.testing) console.info('[app]', msg);
  }

  async init() {
    // native shell: full screen, hardware back button
    try { await StatusBar.hide(); } catch { /* not available */ }
    App.addListener('backButton', () => { if (!this.hooks.back()) App.minimizeApp(); });
    try {
      await AdMob.initialize({ initializeForTesting: this.testing });
      // EEA/UK consent (Google UMP), then iOS tracking permission; ads stay non-personalised otherwise
      let info = await AdMob.requestConsentInfo();
      if (info.isConsentFormAvailable && info.status === 'REQUIRED') info = await AdMob.showConsentForm();
      this.privacyOptionsRequired = info.privacyOptionsRequirementStatus === 'REQUIRED';
      if (this.os === 'ios') {
        const st = await AdMob.trackingAuthorizationStatus();
        if (st.status === 'notDetermined') await AdMob.requestTrackingAuthorization();
      }
      if (!info.canRequestAds) { this.adsDisabled = true; this._note('consent: ads not allowed'); return this; }
      this.ready = true;
      this._note(`AdMob ready (${this.os}${this.testing ? ', TEST ads' : ''})`);
      this._wireEvents();
      this._load('midgame');
      this._load('rewarded');
    } catch (e) {
      this._note('AdMob init failed: ' + ((e && e.message) || e));
    }
    return this;
  }

  _wireEvents() {
    AdMob.addListener(InterstitialAdPluginEvents.Loaded, () => { this.loaded.midgame = true; this.failures.midgame = 0; });
    AdMob.addListener(InterstitialAdPluginEvents.FailedToLoad, () => this._retry('midgame'));
    AdMob.addListener(RewardAdPluginEvents.Loaded, () => { this.loaded.rewarded = true; this.failures.rewarded = 0; });
    AdMob.addListener(RewardAdPluginEvents.FailedToLoad, () => this._retry('rewarded'));
  }

  _load(type) {
    if (!this.ready || this.loaded[type]) return;
    const opts = { adId: type === 'midgame' ? this.ids.interstitial : this.ids.rewarded, isTesting: this.testing, immersiveMode: true };
    const p = type === 'midgame' ? AdMob.prepareInterstitial(opts) : AdMob.prepareRewardVideoAd(opts);
    p.then(() => { this.loaded[type] = true; }).catch(() => this._retry(type));
  }

  _retry(type) {
    this.loaded[type] = false;
    const n = this.failures[type]++;
    setTimeout(() => this._load(type), RELOAD_DELAYS[Math.min(n, RELOAD_DELAYS.length - 1)]);
  }

  /** Settings → "Privacy choices" (required where the consent form applies). */
  async showPrivacyOptions() { try { await AdMob.showPrivacyOptionsForm(); } catch { /* not required */ } }

  // ------------------------------------------------------------ game events (no-ops in the app)
  loadingStart() {}
  loadingStop() {}
  gameplay(on) { this.playing = !!on && !this.adActive; }
  happytime() {}
  checkAdblock() { return Promise.resolve(false); }

  // ------------------------------------------------------------ ads
  get rewardedAvailable() { return this.ready && !this.adsDisabled && this.loaded.rewarded; }
  get midgameDue() { return this.ready && !this.adsDisabled && this.loaded.midgame && Date.now() - this.lastAdAt >= MIDGAME_MIN_GAP_MS; }

  /** Resolves (never rejects) with { ok:true } only when the ad completed (rewarded: reward earned). */
  requestAd(type) {
    if (!this.ready) return Promise.resolve({ ok: false, code: 'unavailable' });
    if (this.adActive) return Promise.resolve({ ok: false, code: 'busy' });
    if (!this.loaded[type]) { this._load(type); return Promise.resolve({ ok: false, code: 'unfilled' }); }
    this.adActive = true;
    this.loaded[type] = false;
    this._note(`show ${type}`);
    const ev = type === 'midgame' ? InterstitialAdPluginEvents : RewardAdPluginEvents;
    return new Promise((resolve) => {
      let started = false, rewarded = false, done = false;
      const handles = [];
      const finish = (res) => {
        if (done) return;
        done = true;
        clearTimeout(startT);
        clearTimeout(maxT);
        handles.forEach((h) => h.then((x) => x.remove()).catch(() => {}));
        this.adActive = false;
        if (started) { this.lastAdAt = Date.now(); this.hooks.adEnd(); }
        this._note(`${type}: ${res.ok ? 'completed' : res.code}`);
        this._load(type); // preload the next one
        resolve(res);
      };
      const startT = setTimeout(() => { if (!started) finish({ ok: false, code: 'timeout' }); }, AD_START_TIMEOUT[type]);
      const maxT = setTimeout(() => finish({ ok: false, code: 'timeout' }), AD_MAX_MS);
      handles.push(AdMob.addListener(ev.Showed, () => { started = true; this.hooks.adStart(); }));
      handles.push(AdMob.addListener(ev.FailedToShow, () => finish({ ok: false, code: 'other' })));
      if (type === 'rewarded') handles.push(AdMob.addListener(ev.Rewarded, () => { rewarded = true; }));
      handles.push(AdMob.addListener(ev.Dismissed, () => finish(type === 'rewarded' ? (rewarded ? { ok: true } : { ok: false, code: 'closed' }) : { ok: true })));
      const show = type === 'midgame' ? AdMob.showInterstitial() : AdMob.showRewardVideoAd();
      show.catch(() => finish({ ok: false, code: 'other' }));
    });
  }

  // ------------------------------------------------------------ no CrazyGames account / rooms in the app
  get accountsAvailable() { return false; }
  async getUser() { return null; }
  async getUserToken() { return null; }
  async showAuthPrompt() { return null; }
  onAuth() {}
  get instantMultiplayer() { return false; }
  inviteRoom() { return null; }
  async inviteLink() { return null; }
  updateRoom() {}
  leftRoom() {}
  onJoinRoom() {}
}
