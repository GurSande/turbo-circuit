// Garage + daily reward screens. All purchases go through the Account (server validated);
// this module only renders state and previews looks in the 3D showroom.
import { CAR_TYPES, carType, specFor } from './car.js';
import { VehiclePhysics } from './physics.js';
import { CATEGORIES, CAR_SHOP, ITEMS, ITEM, SLOTS, DAILY } from './catalog.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Number(n).toLocaleString();
const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const COIN = '<svg class="coin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>';

/** Real numbers from the physics model (same code the race uses). */
function measure(id) {
  const p = new VehiclePhysics(specFor(id));
  const inp = { throttle: 1, brake: 0, steer: 0, handbrake: false };
  let t100 = null, top = 0;
  for (let i = 1; i <= 120 * 45; i++) {
    p.step(1 / 120, inp, false);
    if (t100 == null && p.forwardSpeed * 3.6 >= 100) t100 = i / 120;
    top = Math.max(top, p.forwardSpeed);
  }
  return { top: top * 3.6, t100, grip: specFor(id).maxLatAccel / 9.81 };
}

export class GarageController {
  constructor(game) {
    this.game = game;
    this.account = game.account;
    this.tab = 'cars';
    this.cat = 'all';
    this.slot = 'color';
    this.viewId = null;
    this.draft = null;
    this.confirm = null;
    this.metrics = Object.fromEntries(CAR_TYPES.map((t) => [t.id, measure(t.id)]));
    const vals = Object.values(this.metrics);
    this.range = {
      top: [Math.min(...vals.map((m) => m.top)), Math.max(...vals.map((m) => m.top))],
      t100: [Math.min(...vals.map((m) => m.t100)), Math.max(...vals.map((m) => m.t100))],
      grip: [Math.min(...vals.map((m) => m.grip)), Math.max(...vals.map((m) => m.grip))],
    };
    this._bind();
    this.account.onChange(() => { if (this.isOpen) this.render(); this.renderDailyButton(); });
  }

  _bind() {
    $('cat-chips').innerHTML = [{ id: 'all', name: 'All' }, ...CATEGORIES].map((c) => `<button data-cat="${c.id}">${c.name}</button>`).join('');
    $('slot-chips').innerHTML = SLOTS.map((s) => `<button data-slot="${s.id}">${s.name}</button>`).join('');
    $('cat-chips').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) { this.cat = b.dataset.cat; this.renderList(); } });
    $('slot-chips').addEventListener('click', (e) => { const b = e.target.closest('[data-slot]'); if (b) { this.slot = b.dataset.slot; this.renderItems(); } });
    $('car-list').addEventListener('click', (e) => { const li = e.target.closest('[data-car]'); if (li) { this.game.audio.click(); this.showCar(li.dataset.car); } });
    $('item-grid').addEventListener('click', (e) => { const b = e.target.closest('[data-item]'); if (b) { this.game.audio.click(); this.pickItem(b.dataset.item); } });
    document.querySelectorAll('[data-gtab]').forEach((b) => b.addEventListener('click', () => { this.game.audio.click(); this.setTab(b.dataset.gtab); }));
  }

  get isOpen() { return this.game.ui.current === 'garage'; }

  open() {
    this.viewId = this.account.profile.selected;
    this.draft = null;
    this.confirm = null;
    this.setTab('cars');
    this.account.refresh(); // pick up anything that changed on the server
  }

  close() {
    this.draft = null;
    this.confirm = null;
  }

  setTab(t) {
    this.tab = t;
    this.draft = null;
    this.confirm = null;
    document.querySelectorAll('[data-gtab]').forEach((b) => b.classList.toggle('on', b.dataset.gtab === t));
    $('pane-cars').classList.toggle('hidden', t !== 'cars');
    $('pane-custom').classList.toggle('hidden', t !== 'custom');
    this.render();
  }

  browse(d) {
    const list = this._cars();
    const i = Math.max(0, list.findIndex((t) => t.id === this.viewId));
    this.showCar(list[(i + d + list.length) % list.length].id);
  }

  showCar(id) {
    this.viewId = id;
    this.draft = null;
    this.confirm = null;
    this.render();
    this.game.audio.swoosh();
  }

  pickItem(id) {
    if (!this.account.owns(this.viewId)) return;
    const look = { ...(this.draft || this.account.lookFor(this.viewId)), [ITEM[id].slot]: id };
    this.confirm = null;
    const unowned = SLOTS.map((s) => look[s.id]).filter((x) => !this.account.ownsItem(x));
    if (!unowned.length) {
      // everything owned: apply straight away (the server re-validates)
      this.draft = look;
      this.render();
      this.account.setLoadout(this.viewId, look).then((r) => {
        if (r.ok) { this.draft = null; this.game.onLoadoutSaved(this.viewId); }
        else this.note(r.error, true);
        this.render();
      });
      return;
    }
    this.draft = look; // preview only until bought
    this.render();
  }

  async action() {
    const id = this.viewId, acc = this.account;
    if (!acc.online) { this.note('Offline: connect to the game server to buy and save.', true); return; }
    if (this.tab === 'cars' || !acc.owns(id)) {
      if (acc.owns(id)) {
        if (acc.profile.selected === id) return;
        const r = await acc.select(id);
        if (r.ok) this.game.onCarSelected(id);
        else this.note(r.error, true);
        return;
      }
      const chk = acc.canBuyCar(id);
      if (!chk.ok) { this.note(chk.reason, true); return; }
      if (this.confirm !== 'car:' + id) { this.confirm = 'car:' + id; this.render(); return; }
      const r = await acc.buyCar(id);
      this.confirm = null;
      if (r.ok) { this.note(`${carType(id).name} unlocked!`); this.game.audio.buy(); }
      else this.note(r.error, true);
      this.render();
      return;
    }
    // customise tab: buy the previewed part(s), then save the look
    const look = this.draft;
    if (!look) return;
    const item = SLOTS.map((s) => look[s.id]).find((x) => !acc.ownsItem(x));
    if (item) {
      if (this.confirm !== 'item:' + item) { this.confirm = 'item:' + item; this.render(); return; }
      const r = await acc.buyItem(item);
      this.confirm = null;
      if (!r.ok) { this.note(r.error, true); this.render(); return; }
      this.game.audio.buy();
    }
    if (SLOTS.every((s) => acc.ownsItem(look[s.id]))) {
      const r = await acc.setLoadout(id, look);
      if (r.ok) { this.draft = null; this.game.onLoadoutSaved(id); this.note('Saved'); }
      else this.note(r.error, true);
    }
    this.render();
  }

  /** Featured items the player could unlock with a rewarded ad right now. */
  _adItems() {
    const a = this.account.ads;
    if (!a || !a.cosmeticsLeft || !this.game.ads.canReward) return [];
    return a.featured.filter((id) => !this.account.ownsItem(id));
  }

  /** The unowned featured part in the current preview, if any (what the FREE button unlocks). */
  _adTarget() {
    if (this.tab !== 'custom' || !this.draft || !this.account.owns(this.viewId)) return null;
    const ids = this._adItems();
    return SLOTS.map((sl) => this.draft[sl.id]).find((x) => ids.includes(x)) || null;
  }

  async adUnlock() {
    const item = this._adTarget();
    const btn = $('garage-ad');
    if (!item || btn.disabled) return;
    btn.disabled = true;
    const r = await this.game.ads.rewarded('cosmetic', item);
    btn.disabled = false;
    this.confirm = null;
    if (!r.ok) { this.note(r.error, true); this.render(); return; }
    this.game.audio.buy();
    this.note(`${ITEM[item].name} unlocked!`);
    const look = this.draft;
    if (look && SLOTS.every((sl) => this.account.ownsItem(look[sl.id]))) {
      const s2 = await this.account.setLoadout(this.viewId, look);
      if (s2.ok) { this.draft = null; this.game.onLoadoutSaved(this.viewId); }
    }
    this.render();
  }

  note(text, bad = false) {
    const el = $('garage-note');
    el.textContent = text || '';
    el.classList.toggle('bad', bad);
    clearTimeout(this._noteT);
    if (text) this._noteT = setTimeout(() => { el.textContent = ''; }, 3500);
  }

  _cars() { return CAR_TYPES.filter((t) => this.cat === 'all' || t.category === this.cat); }

  // ------------------------------------------------------------ rendering
  render() {
    if (!this.viewId) return;
    const acc = this.account, p = acc.profile;
    $('g-level').textContent = p.level;
    $('g-coins').textContent = fmt(p.coins);
    $('garage-offline').classList.toggle('hidden', acc.online);
    this.renderList();
    if (this.tab === 'custom') this.renderItems();
    this.renderPanel();
    this.game.garage.show(this.viewId, this.draft || acc.lookFor(this.viewId));
  }

  renderList() {
    const acc = this.account, p = acc.profile;
    document.querySelectorAll('#cat-chips [data-cat]').forEach((b) => b.classList.toggle('on', b.dataset.cat === this.cat));
    $('car-list').innerHTML = this._cars().map((t) => {
      const shop = CAR_SHOP[t.id];
      const owned = acc.owns(t.id);
      const state = p.selected === t.id ? '<span class="st sel">IN USE</span>'
        : owned ? '<span class="st own">OWNED</span>'
        : p.level < shop.level ? `<span class="st lock">LVL ${shop.level}</span>`
        : `<span class="st price">${COIN}${fmt(shop.price)}</span>`;
      const cat = CATEGORIES.find((c) => c.id === t.category).name;
      return `<li data-car="${t.id}" class="${t.id === this.viewId ? 'on' : ''} ${owned ? '' : 'locked'}">
        <span class="cn"><b>${esc(t.name)}</b><small>${cat}</small></span>${state}</li>`;
    }).join('');
  }

  renderItems() {
    const acc = this.account;
    const owned = acc.owns(this.viewId);
    const saved = acc.lookFor(this.viewId);
    const look = this.draft || saved;
    document.querySelectorAll('#slot-chips [data-slot]').forEach((b) => b.classList.toggle('on', b.dataset.slot === this.slot));
    const items = ITEMS.filter((i) => i.slot === this.slot);
    const adIds = this._adItems();
    $('item-grid').classList.toggle('disabled', !owned);
    $('item-grid').classList.toggle('colors', this.slot === 'color' || this.slot === 'rim');
    $('item-grid').innerHTML = items.map((i) => {
      const has = acc.ownsItem(i.id);
      const badge = has ? (saved[i.slot] === i.id ? '<em class="eq">✓</em>' : '') : `<em class="pr">${COIN}${fmt(i.price)}</em>`;
      const free = !has && adIds.includes(i.id) ? '<em class="fr">FREE ▶</em>' : '';
      const sw = i.hex != null ? `<i class="sw" style="background:${hex(i.hex)}"></i>` : '';
      return `<button data-item="${i.id}" class="${look[i.slot] === i.id ? 'on' : ''} ${has ? '' : 'locked'}" title="${esc(i.name)}">${free}${sw}<span>${esc(i.name)}</span>${badge}</button>`;
    }).join('');
  }

  renderPanel() {
    const acc = this.account, p = acc.profile, t = carType(this.viewId), shop = CAR_SHOP[t.id], m = this.metrics[t.id], R = this.range;
    $('garage-cat').textContent = CATEGORIES.find((c) => c.id === t.category).name.toUpperCase();
    $('garage-name').textContent = t.name;
    $('garage-tag').textContent = t.tagline;
    $('garage-num').textContent = `#${t.number}`;
    const bar = (v) => Math.max(1, Math.round(v * 10));
    const norm = (v, [a, b], inv) => (inv ? (b - v) / (b - a || 1) : (v - a) / (b - a || 1)) * 0.7 + 0.3;
    const rows = [
      ['Top speed', bar(norm(m.top, R.top)), `${Math.round(m.top)} km/h`],
      ['Acceleration', bar(norm(m.t100, R.t100, true)), `0–100 ${m.t100.toFixed(1)}s`],
      ['Handling', bar(norm(m.grip, R.grip)), `${m.grip.toFixed(2)} g`],
    ];
    $('garage-stats').innerHTML = rows.map(([k, v, txt]) =>
      `<div class="stat"><span>${k}</span><div class="bar">${Array.from({ length: 10 }, (_, i) => `<i class="${i < v ? 'on' : ''}"></i>`).join('')}</div><b>${txt}</b></div>`).join('');
    const btn = $('garage-action');
    const owned = acc.owns(t.id);
    let label = 'SELECT', dis = false, primary = true, note = '';
    if (!owned) {
      if (p.level < shop.level) { label = `LOCKED · LVL ${shop.level}`; dis = true; note = `Reach level ${shop.level} to unlock`; }
      else if (p.coins < shop.price) { label = `BUY · ${fmt(shop.price)}`; dis = true; note = `You need ${fmt(shop.price - p.coins)} more coins`; }
      else label = this.confirm === 'car:' + t.id ? `CONFIRM · ${fmt(shop.price)}` : `BUY · ${fmt(shop.price)}`;
      if (this.tab === 'custom') note = 'Buy this car to customise it';
    } else if (this.tab === 'custom') {
      const look = this.draft;
      const item = look && SLOTS.map((s) => look[s.id]).find((x) => !acc.ownsItem(x));
      if (item) {
        const it = ITEM[item];
        label = this.confirm === 'item:' + item ? `CONFIRM · ${fmt(it.price)}` : `BUY ${it.name.toUpperCase()} · ${fmt(it.price)}`;
        if (p.coins < it.price) { dis = true; note = `You need ${fmt(it.price - p.coins)} more coins`; }
      } else { label = 'SAVED ✓'; dis = true; primary = false; }
    } else if (p.selected === t.id) { label = 'IN USE ✓'; dis = true; primary = false; }
    if (!acc.online) dis = true;
    // optional rewarded alternative to paying coins for today's featured parts
    const adItem = this._adTarget();
    $('garage-ad').classList.toggle('hidden', !adItem);
    if (adItem) $('garage-ad').querySelector('span').textContent = `GET ${ITEM[adItem].name.toUpperCase()} FREE · WATCH AD`;
    btn.innerHTML = label.includes('·') ? label.replace('·', `· ${COIN}`) : label;
    btn.disabled = dis;
    btn.classList.toggle('primary', primary);
    btn.classList.toggle('confirm', !!this.confirm);
    if (note && !$('garage-note').classList.contains('bad')) $('garage-note').textContent = note;
    else if (!note && !this._noteT) $('garage-note').textContent = '';
  }

  // ------------------------------------------------------------ daily reward
  renderDailyButton() {
    const d = this.account.profile.daily;
    $('daily-btn').classList.toggle('ready', !!(d && d.canClaim && this.account.online));
  }

  renderDaily() {
    const d = this.account.profile.daily || { canClaim: false, streak: 0, next: 1 };
    const today = d.canClaim ? d.next : d.streak; // the day you are on
    $('daily-track').innerHTML = DAILY.map((c, i) => {
      const day = i + 1;
      const cls = day < today || (!d.canClaim && day === today) ? 'done' : day === today ? 'today' : '';
      return `<li class="${cls}"><small>DAY ${day}</small>${COIN}<b>${fmt(c)}</b>${cls === 'done' ? '<em>✓</em>' : ''}</li>`;
    }).join('');
    const b = $('daily-claim');
    b.disabled = !d.canClaim || !this.account.online;
    b.innerHTML = !this.account.online ? 'OFFLINE' : d.canClaim ? `CLAIM ${COIN} ${fmt(d.reward)}` : 'COME BACK TOMORROW';
  }

  async claimDaily() {
    const r = await this.account.claimDaily();
    if (r.ok) this.game.audio.buy(); else this.game.audio.error();
    this.renderDaily();
    return r;
  }
}
