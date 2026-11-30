// Authoritative economy rules. Every coin and unlock change happens here, using prices and
// rules from the shared catalog only. Clients never send prices, balances or reward amounts.
import {
  STARTING_COINS, STARTER_CARS, CAR_SHOP, ITEM, SLOTS, DEFAULT_LOOK, DAILY, DAILY_XP, levelFromXp, levelProgress,
  OFFLINE_DAILY_CAP, MIN_LAP_SECONDS, normalizeLook, AD_RULES, featuredItems,
} from '../../src/catalog.js';
import crypto from 'node:crypto';
import { TRACK, DEFAULT_TRACK } from '../../src/tracks.js';
import { raceRewards } from '../../src/sim.js';

export const dayOf = (ms) => Math.floor(ms / 86400000); // UTC day number

export function newProfile(id) {
  return {
    id, created: Date.now(), coins: STARTING_COINS, xp: 0,
    cars: [...STARTER_CARS], items: [], selected: STARTER_CARS[0], looks: {},
    daily: { day: -1, streak: 0 }, offline: { day: -1, coins: 0 },
    stats: { races: 0, wins: 0, podiums: 0 }, history: [],
  };
}

const owns = (p, itemId) => !!ITEM[itemId] && (ITEM[itemId].free || p.items.includes(itemId));
const fail = (error) => ({ ok: false, error });
const log = (p, entry) => { p.history.push({ t: Date.now(), ...entry }); if (p.history.length > 50) p.history.shift(); };

export function lookFor(p, carId) { return normalizeLook(p.looks[carId] || DEFAULT_LOOK); }

/** What the client may see about its own profile (no secret hash). */
export function publicProfile(p, now = Date.now()) {
  const today = dayOf(now);
  const nextStreak = p.daily.day === today - 1 ? (p.daily.streak % DAILY.length) + 1 : 1;
  return {
    id: p.id, coins: p.coins, xp: p.xp, ...levelProgress(p.xp),
    cars: p.cars, items: p.items, selected: p.selected,
    looks: Object.fromEntries(p.cars.map((c) => [c, lookFor(p, c)])),
    daily: { canClaim: p.daily.day !== today, streak: p.daily.day === today ? p.daily.streak : nextStreak - 1, next: nextStreak, reward: DAILY[nextStreak - 1] },
    offlineLeft: Math.max(0, OFFLINE_DAILY_CAP - (p.offline.day === today ? p.offline.coins : 0)),
    stats: p.stats,
    ads: adStatus(p, now),
    linked: p.cg ? { username: p.cg.username } : null,
  };
}

// ---------------------------------------------------------------- rewarded ads
// CrazyGames offers no server-side proof that an ad was watched, so the client's "adFinished"
// can't be verified cryptographically. What the server CAN do, and does here:
//  - a reward needs a one-time offer issued by the server *before* the ad started,
//  - the offer must be claimed no sooner than MIN_WATCH_MS and no later than OFFER_TTL_MS,
//  - the reward amount is decided here (never sent by the client) and capped,
//  - per-day and cooldown limits bound what even a scripted client can get.
const adDay = (p, now) => {
  const today = dayOf(now);
  if (!p.ads || p.ads.day !== today) p.ads = { day: today, count: 0, cosmetics: 0, last: (p.ads && p.ads.last) || 0 };
  return p.ads;
};

function setLastReward(p, coins, now = Date.now()) {
  p.lastReward = { id: crypto.randomBytes(6).toString('hex'), coins, at: now, doubled: false };
}

function canDouble(p, now) {
  const r = p.lastReward;
  return !!(r && !r.doubled && r.coins > 0 && now - r.at <= AD_RULES.DOUBLE_WINDOW_MS);
}

export function adStatus(p, now = Date.now()) {
  const a = adDay(p, now);
  const left = Math.max(0, AD_RULES.PER_DAY - a.count);
  return {
    left,
    cosmeticsLeft: Math.min(left, Math.max(0, AD_RULES.COSMETICS_PER_DAY - a.cosmetics)),
    featured: featuredItems(dayOf(now)),
    double: left > 0 && canDouble(p, now) ? Math.min(AD_RULES.DOUBLE_MAX, p.lastReward.coins) : 0,
    doubleFor: p.lastReward ? p.lastReward.id : null,
    cooldownUntil: a.last ? a.last + AD_RULES.COOLDOWN_MS : 0,
  };
}

function checkOffer(p, kind, itemId, now) {
  const a = adDay(p, now);
  if (a.count >= AD_RULES.PER_DAY) return 'Daily bonus limit reached, come back tomorrow';
  if (now - a.last < AD_RULES.COOLDOWN_MS) return 'Bonus available again in a few seconds';
  if (kind === 'double') {
    if (!canDouble(p, now)) return 'No recent race reward to double';
  } else if (kind === 'cosmetic') {
    if (!featuredItems(dayOf(now)).includes(itemId)) return 'That item is not featured today';
    if (owns(p, itemId)) return 'You already own this';
    if (a.cosmetics >= AD_RULES.COSMETICS_PER_DAY) return 'Free unlock limit reached for today';
  } else return 'Unknown bonus';
  return null;
}

/** Step 1, before the ad plays: reserve a one-time offer. */
export function adOffer(p, d, now = Date.now()) {
  const kind = d && d.kind, itemId = d && d.itemId;
  const err = checkOffer(p, kind, itemId, now);
  if (err) return fail(err);
  p.adOffer = {
    id: crypto.randomBytes(12).toString('base64url'), kind, itemId: kind === 'cosmetic' ? itemId : null, at: now,
    rewardId: kind === 'double' ? p.lastReward.id : null,
  };
  return { ok: true, offerId: p.adOffer.id };
}

/** Step 2, only after the SDK reported adFinished: grant what the offer was for. */
export function adClaim(p, d, now = Date.now()) {
  const o = p.adOffer;
  if (!o || !d || typeof d.offerId !== 'string' || d.offerId !== o.id) return fail('This bonus has expired');
  p.adOffer = null; // single use, whatever happens next
  if (now - o.at < AD_RULES.MIN_WATCH_MS) return fail('The ad did not finish');
  if (now - o.at > AD_RULES.OFFER_TTL_MS) return fail('This bonus has expired');
  const err = checkOffer(p, o.kind, o.itemId, now);
  if (err) return fail(err);
  if (o.kind === 'double' && p.lastReward.id !== o.rewardId) return fail('This bonus has expired');
  const a = adDay(p, now);
  a.count++;
  a.last = now;
  if (o.kind === 'double') {
    const coins = Math.min(AD_RULES.DOUBLE_MAX, p.lastReward.coins);
    p.lastReward.doubled = true;
    p.coins += coins;
    log(p, { type: 'ad-double', coins });
    return { ok: true, kind: 'double', coins };
  }
  a.cosmetics++;
  p.items.push(o.itemId);
  log(p, { type: 'ad-item', itemId: o.itemId });
  return { ok: true, kind: 'cosmetic', itemId: o.itemId };
}

export function buyCar(p, carId) {
  const shop = CAR_SHOP[carId];
  if (!shop) return fail('Unknown car');
  if (p.cars.includes(carId)) return fail('You already own this car');
  if (levelFromXp(p.xp) < shop.level) return fail(`Reach level ${shop.level} to unlock this car`);
  if (p.coins < shop.price) return fail(`You need ${shop.price - p.coins} more coins`);
  p.coins -= shop.price;
  p.cars.push(carId);
  log(p, { type: 'car', carId, coins: -shop.price });
  return { ok: true };
}

export function buyItem(p, itemId) {
  const item = ITEM[itemId];
  if (!item) return fail('Unknown item');
  if (owns(p, itemId)) return fail('You already own this');
  if (p.coins < item.price) return fail(`You need ${item.price - p.coins} more coins`);
  p.coins -= item.price;
  p.items.push(itemId);
  log(p, { type: 'item', itemId, coins: -item.price });
  return { ok: true };
}

/** Save a car's customisation: every part must be owned (or free). */
export function setLoadout(p, carId, look) {
  if (!p.cars.includes(carId)) return fail('You do not own this car');
  if (!look || typeof look !== 'object') return fail('Invalid look');
  const clean = {};
  for (const s of SLOTS) {
    const id = look[s.id] ?? DEFAULT_LOOK[s.id];
    if (!ITEM[id] || ITEM[id].slot !== s.id) return fail(`Invalid ${s.name.toLowerCase()}`);
    if (!owns(p, id)) return fail(`Buy ${ITEM[id].name} first`);
    clean[s.id] = id;
  }
  p.looks[carId] = clean;
  return { ok: true };
}

export function selectCar(p, carId) {
  if (!p.cars.includes(carId)) return fail('You do not own this car');
  p.selected = carId;
  return { ok: true };
}

export function claimDaily(p, now = Date.now()) {
  const today = dayOf(now);
  if (p.daily.day === today) return fail('Daily reward already claimed today');
  const streak = p.daily.day === today - 1 ? (p.daily.streak % DAILY.length) + 1 : 1;
  const coins = DAILY[streak - 1];
  p.daily = { day: today, streak };
  p.coins += coins;
  p.xp += DAILY_XP;
  log(p, { type: 'daily', streak, coins });
  return { ok: true, coins, xp: DAILY_XP, streak };
}

/** Online race: rewards computed by the server race itself (rooms.js). */
export function creditRace(p, res) {
  const { coins, xp } = res.rewards;
  p.coins += coins;
  p.xp += xp;
  p.stats.races++;
  if (res.place === 1 && !res.dnf) p.stats.wins++;
  if (res.place <= 3 && !res.dnf) p.stats.podiums++;
  log(p, { type: 'race', place: res.place, coins });
  setLastReward(p, coins);
}

/**
 * Offline (time trial / practice) results can't be watched by the server, so they are checked
 * for plausibility and capped per day. A faked result can earn at most OFFLINE_DAILY_CAP a day.
 */
export function claimOffline(p, claim, now = Date.now()) {
  if (!claim || typeof claim !== 'object') return fail('Invalid claim');
  const { mode, laps, time } = claim;
  const track = TRACK[claim.track || DEFAULT_TRACK];
  if (!track) return fail('Unknown track');
  const minLap = Math.max(track.minLap, MIN_LAP_SECONDS * 0.5);
  if (mode !== 'timetrial' && mode !== 'practice') return fail('Invalid mode');
  if (![1, 3, 5].includes(laps) && !(mode === 'practice' && Number.isInteger(laps) && laps >= 1 && laps <= 50)) return fail('Invalid laps');
  if (typeof time !== 'number' || !Number.isFinite(time) || time < laps * minLap || time > laps * 600) return fail('Implausible time');
  const today = dayOf(now);
  if (p.offline.day !== today) p.offline = { day: today, coins: 0 };
  const r = raceRewards({ mode, laps, finished: true });
  const coins = Math.max(0, Math.min(r.coins, OFFLINE_DAILY_CAP - p.offline.coins));
  p.offline.coins += coins;
  p.coins += coins;
  p.xp += r.xp;
  log(p, { type: 'offline', mode, laps, coins });
  setLastReward(p, coins, now);
  return { ok: true, coins, xp: r.xp, capped: coins < r.coins };
}
