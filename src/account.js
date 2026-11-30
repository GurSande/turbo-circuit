// Player account on the client: an anonymous id + secret (localStorage) that unlocks a server
// profile. The server is the only authority for coins, unlocks and rewards; this class just
// asks it, caches the last known profile for offline viewing, and queues offline race claims.
import { STARTER_CARS, DEFAULT_LOOK, normalizeLook, levelProgress, ITEM, CAR_SHOP } from './catalog.js';

const ACC_KEY = 'tc-account';
const CACHE_KEY = 'tc-profile-cache';
const PENDING_KEY = 'tc-pending-claims';
const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } };

/** Profile shown before the server has answered (or with no server at all). */
function guestProfile() {
  return {
    id: null, coins: 0, xp: 0, ...levelProgress(0), cars: [...STARTER_CARS], items: [], selected: STARTER_CARS[0],
    looks: Object.fromEntries(STARTER_CARS.map((c) => [c, { ...DEFAULT_LOOK }])),
    daily: { canClaim: false, streak: 0, next: 1, reward: 0 }, offlineLeft: 0, stats: { races: 0, wins: 0, podiums: 0 }, guest: true,
  };
}

export class Account {
  constructor(game) {
    this.game = game;
    this.creds = load(ACC_KEY);
    this.profile = load(CACHE_KEY) || guestProfile();
    this.profile.stale = true;
    this.pending = load(PENDING_KEY) || [];
    this.handlers = [];
  }

  onChange(fn) { this.handlers.push(fn); }

  get online() { return !!(this.game.mp.connected && this.game.mp.myId && !this.profile.stale); }

  /** Called with the server's answer to 'hello'. */
  onHello(r) {
    if (r.newAccount) {
      this.creds = r.newAccount;
      save(ACC_KEY, this.creds);
    }
    if (r.profile) this.setProfile(r.profile);
    this._flushPending();
    // every (re)connect: if the player is logged in to CrazyGames, use their linked profile
    if (this.game.ready) this.game.syncCrazyGamesUser();
  }

  setProfile(p) {
    const prevSel = this.profile && this.profile.selected;
    this.profile = { ...p, stale: false };
    save(CACHE_KEY, p);
    for (const fn of this.handlers) fn(this.profile, prevSel);
  }

  async connect() {
    const ok = await this.game.mp.ensureSession();
    return ok && !this.profile.stale;
  }

  async _call(ev, data) {
    if (!(await this.connect())) return { ok: false, error: 'Offline: connect to the game server to save progress' };
    const r = await this.game.mp.net.call(ev, data);
    if (r && r.profile) this.setProfile(r.profile);
    return r || { ok: false, error: 'No response' };
  }

  // ------------------------------------------------------------ queries
  owns(carId) { return this.profile.cars.includes(carId); }
  ownsItem(id) { return !!ITEM[id] && (ITEM[id].free || this.profile.items.includes(id)); }
  lookFor(carId) { return normalizeLook((this.profile.looks && this.profile.looks[carId]) || DEFAULT_LOOK); }
  canBuyCar(carId) {
    const s = CAR_SHOP[carId];
    if (!s || this.owns(carId)) return { ok: false };
    if (this.profile.level < s.level) return { ok: false, reason: `Level ${s.level}` };
    if (this.profile.coins < s.price) return { ok: false, reason: 'Not enough coins' };
    return { ok: true };
  }

  // ------------------------------------------------------------ actions (server validated)
  buyCar(carId) { return this._call('shop:car', { carId }); }
  buyItem(itemId) { return this._call('shop:item', { itemId }); }
  setLoadout(carId, look) { return this._call('loadout', { carId, look }); }
  select(carId) { return this._call('select', { carId }); }
  claimDaily() { return this._call('daily'); }
  refresh() { return this._call('account'); }

  // rewarded ads: the server issues a one-time offer before the ad and pays only on a valid claim
  adOffer(kind, itemId) { return this._call('ad:offer', { kind, itemId }); }
  adClaim(offerId) { return this._call('ad:claim', { offerId }); }
  get ads() { return this.profile.ads || null; }

  /** CrazyGames login: the server verifies the token and switches to the linked profile. */
  async linkCrazyGames(token) {
    if (!token) return { ok: false, error: 'Not logged in' };
    const r = await this._call('link', { token });
    if (r.ok && r.name) this.game.settings.name = r.name;
    return r;
  }

  /** Offline race results: sent for (capped, plausibility-checked) server rewards; queued if offline. */
  async claimOffline(claim) {
    if (!(await this.connect())) {
      this.pending.push({ ...claim, at: Date.now() });
      if (this.pending.length > 20) this.pending.shift();
      save(PENDING_KEY, this.pending);
      return { ok: false, queued: true, error: 'Offline: rewards will be claimed when you reconnect' };
    }
    return this._call('offline', claim);
  }

  async _flushPending() {
    if (!this.pending.length) return;
    const list = this.pending.splice(0);
    save(PENDING_KEY, this.pending);
    for (const c of list) await this.game.mp.net.call('offline', c).then((r) => { if (r && r.profile) this.setProfile(r.profile); });
  }
}
