// Unit tests for the shared race rules and power-ups (src/sim.js, src/physics.js).
//   node unit.mjs
import { Track } from '../../src/track.js';
import { NET, POWER, SimCar, RaceProgress, buildPickups, gridFrame, decodeInput, encodeInput, raceRewards } from '../../src/sim.js';
import { VehiclePhysics, CAR_SPEC } from '../../src/physics.js';
import { STARTING_COINS, ITEM, DAILY, OFFLINE_DAILY_CAP, AD_RULES, featuredItems } from '../../src/catalog.js';
import { cleanName, isProfane } from '../../src/sim.js';
import { verifyCgToken, setKeys, setLegacyKey } from '../src/cgauth.js';
import { makeOriginCheck } from '../src/origin.js';
import crypto from 'node:crypto';
import { CAR_TYPES } from '../../src/car.js';
import { newProfile, buyCar, buyItem, setLoadout, selectCar, lookFor, claimDaily, claimOffline, publicProfile, adOffer, adClaim, creditRace, dayOf } from '../src/economy.js';
import { ProfileStore } from '../src/store.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const track = new Track();
const L = track.length;
const results = [];
function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

// ---------------------------------------------------------------- checkpoints & laps
{
  const p = new RaceProgress(track, 2, -9);
  let t = 0, ev;
  const events = [];
  for (let s = L - 9; s < L; s += 2) { ev = p.update(s, t += 0.1); if (ev) events.push(ev); }
  for (let s = 0; s <= L + 1; s += 2) { ev = p.update(s % L, t += 0.1); if (ev) events.push(ev); }
  check('a full lap passes all checkpoints in order and counts', p.lapsDone === 1 && events.filter((e) => e === 'cp').length === NET.CHECKPOINTS - 1 && events.includes('lap'),
    `laps=${p.lapsDone} cps=${events.filter((e) => e === 'cp').length}`);
  check('checkpoint splits are recorded for the lap', p.lastSplits.length === NET.CHECKPOINTS - 1 && p.lastSplits.every((x, i, a) => i === 0 || x > a[i - 1]));
  for (let s = 0; s <= L + 1; s += 2) { ev = p.update(s % L, t += 0.1); if (ev === 'finish') break; }
  check('the race finishes after the set number of laps', p.finished && p.lapsDone === 2 && p.finishTime > 0);
}
{
  // teleporting across the track (a shortcut) must not count: progress per tick is capped
  const p = new RaceProgress(track, 1, 0);
  p.update(0, 0);
  p.update(L * 0.5, 0.1);  // impossible 860 m jump in one tick
  p.update(L * 0.99, 0.2);
  p.update(5, 0.3);
  check('skipping checkpoints (teleport/shortcut) does not complete a lap', p.lapsDone === 0, `dist=${p.dist.toFixed(1)} cp=${p.cp}`);
}
{
  // driving backwards over the line and forward again does not farm laps
  const p = new RaceProgress(track, 3, 0);
  let t = 0;
  for (let k = 0; k < 5; k++) {
    for (let s = 20; s >= -20; s -= 2) p.update(((s % L) + L) % L, t += 0.1);
    for (let s = -20; s <= 20; s += 2) p.update(((s % L) + L) % L, t += 0.1);
  }
  check('crossing the line back and forth does not count laps', p.lapsDone === 0);
}
{
  const p = new RaceProgress(track, Infinity, 0);
  let t = 0;
  for (let lap = 0; lap < 3; lap++) for (let s = 0; s < L; s += 2) p.update(s, t += 0.05);
  p.update(1, t += 0.05);
  check('practice (infinite laps) keeps counting and never finishes', p.lapsDone === 3 && !p.finished);
}

// ---------------------------------------------------------------- input wire format
{
  const d = decodeInput(encodeInput(7, { throttle: 1, brake: 0, steer: -0.5, handbrake: true, nitro: true }));
  check('input round-trips including nitro', d && d.seq === 7 && d.input.nitro === true && d.input.steer === -0.5 && d.input.handbrake);
  const old = decodeInput([3, 1, 0, 0.2, 0]);
  check('5-field inputs (no nitro) are still accepted', old && old.input.nitro === false);
  check('garbage inputs are rejected', decodeInput(['x', 1]) === null && decodeInput([1, 2, 3]) === null && decodeInput(null) === null);
  const c = decodeInput([1, 9, -4, 7, 1, 1]);
  check('out-of-range values are clamped', c.input.throttle === 1 && c.input.brake === 0 && c.input.steer === 1);
}

// ---------------------------------------------------------------- power-ups
const pickups = buildPickups(track);
{
  const pads = pickups.filter((p) => p.type === 'pad');
  const onStraights = pads.every((p) => Math.abs(track.curv[Math.floor(p.s / track.ds)]) < 1 / 180);
  check('pickup layout: boost pads on straights + 9 nitro canisters', pads.length >= 2 && onStraights && pickups.filter((p) => p.type === 'nitro').length === 9,
    `${pads.length} pads at ${pads.map((p) => Math.round(p.s) + ' m').join(', ')}`);
}
check('pickup layout is deterministic', JSON.stringify(buildPickups(new Track()).map((p) => [p.type, p.x.toFixed(3), p.z.toFixed(3)])) === JSON.stringify(pickups.map((p) => [p.type, p.x.toFixed(3), p.z.toFixed(3)])));
const full = { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false };
/** Steer along a lane like a player would (pickups sit on curves too). */
function lane(car, lat, extra = {}) {
  const p = car.phys;
  const f = track.frameAt(car.proj.s + 8 + Math.hypot(p.vx, p.vz) * 0.4, lat);
  let d = Math.atan2(f.x - p.x, f.z - p.z) - p.heading;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return { ...full, steer: Math.max(-1, Math.min(1, d * 2.5)), ...extra };
}
{
  const car = new SimCar(track, 'vortex', { powerups: true });
  car.place(gridFrame(track, 0));
  car.tick({ ...full, nitro: true });
  check('nitro does nothing without a collected canister', car.boostT === 0 && car.stats.nitro === 0);
}
{
  // drive into a nitro canister, then fire it
  const can = pickups.find((p) => p.type === 'nitro');
  const car = new SimCar(track, 'vortex', { powerups: true });
  const clat = track.project(can.x, can.z, -1, {}).lateral;
  car.place(track.frameAt(can.s - 30, clat));
  let got = false;
  for (let i = 0; i < 90 && !got; i++) { car.tick(lane(car, clat)); got = car.nitro === 1; }
  check('driving through a nitro canister collects one charge', got);
  const i = can.i;
  check('the collected canister is on cooldown for that car only', car.cool[i] > 0 && new SimCar(track, 'vortex', { powerups: true }).cool[i] === 0);
  car.tick({ ...full, nitro: true });
  check('firing nitro starts a 2.5 s full boost and uses the charge', car.boostT === POWER.NITRO_TICKS - 1 && car.boostP === 1 && car.nitro === 0 && (car.events & 1));
  let more = 0;
  for (let k = 0; k < 10; k++) { car.tick({ ...full, nitro: true }); if (car.events & 1) more++; }
  check('holding nitro cannot fire it again without a new canister', more === 0);
}
{
  const pad = pickups.find((p) => p.type === 'pad');
  const car = new SimCar(track, 'vortex', { powerups: true });
  const lat = track.project(pad.x, pad.z, -1, {}).lateral;
  car.place(track.frameAt(pad.s - 40, lat));
  let hit = false;
  for (let i = 0; i < 120 && !hit; i++) { car.tick(lane(car, lat)); hit = !!(car.events & 2); }
  check('driving over a boost pad gives a short boost', hit && car.boostT > 0 && car.boostP === POWER.PAD_POWER);
}
{
  // drift boost: get up to speed, hold a handbrake drift, then straighten
  const f = track.frameAt(-150, 0);
  const car = new SimCar(track, 'vortex', { powerups: true });
  car.place(f);
  for (let i = 0; i < 60; i++) car.tick(full);
  for (let i = 0; i < 24; i++) car.tick({ ...full, steer: 0.6, handbrake: true });
  let boosted = false;
  for (let i = 0; i < 40 && !boosted; i++) { car.tick(full); boosted = !!(car.events & 4); }
  check('holding a drift then straightening gives a drift boost', boosted && car.boostP === POWER.DRIFT_POWER, `charge used, boost ${car.boostT} ticks`);
  const short = new SimCar(track, 'vortex', { powerups: true });
  short.place(f);
  for (let i = 0; i < 60; i++) short.tick(full);
  for (let i = 0; i < 6; i++) short.tick({ ...full, steer: 0.6, handbrake: true });
  let sb = false;
  for (let i = 0; i < 40; i++) { short.tick(full); if (short.events & 4) sb = true; }
  check('a short flick (< 0.6 s) does not earn a drift boost', !sb);
}
{
  // balance: permanent full boost can never exceed +15 % of top speed
  const p = new VehiclePhysics(CAR_SPEC);
  let max = 0;
  for (let i = 0; i < 120 * 40; i++) { p.boost = 1; p.step(1 / 120, full, false); max = Math.max(max, p.forwardSpeed); }
  const cap = CAR_SPEC.maxSpeed * 1.15;
  check('boosted top speed is capped at +15 %', max <= cap + 0.01, `${(max * 3.6).toFixed(0)} km/h vs cap ${(cap * 3.6).toFixed(0)} km/h`);
  const q = new VehiclePhysics(CAR_SPEC);
  let base = 0;
  for (let i = 0; i < 120 * 40; i++) { q.step(1 / 120, full, false); base = Math.max(base, q.forwardSpeed); }
  check('without boost the normal top speed applies', base <= CAR_SPEC.maxSpeed + 0.01 && max > base);
}
{
  // determinism + state replay (what client prediction relies on)
  const seq = [];
  for (let i = 0; i < 300; i++) seq.push({ throttle: 1, brake: 0, steer: Math.sin(i / 20) * 0.6, handbrake: i % 50 > 40, nitro: i % 70 === 0 });
  const run = () => { const c = new SimCar(track, 'zephyr', { powerups: true }); c.place(gridFrame(track, 1)); for (const s of seq) c.tick(s); return [...c.getState(), ...c.getExtra().flat()]; };
  const a = run(), b = run();
  check('the simulation is deterministic with power-ups', JSON.stringify(a) === JSON.stringify(b));
  const c1 = new SimCar(track, 'zephyr', { powerups: true });
  c1.place(gridFrame(track, 1));
  for (let i = 0; i < 150; i++) c1.tick(seq[i]);
  const snapState = c1.getState(), snapExtra = JSON.parse(JSON.stringify(c1.getExtra()));
  for (let i = 150; i < 300; i++) c1.tick(seq[i]);
  const c2 = new SimCar(track, 'zephyr', { powerups: true });
  c2.setState(snapState, snapExtra);
  for (let i = 150; i < 300; i++) c2.tick(seq[i]);
  const d = Math.hypot(c1.phys.x - c2.phys.x, c1.phys.z - c2.phys.z);
  check('restoring a snapshot and replaying inputs reproduces the run', d < 1e-6 && c1.nitro === c2.nitro && c1.boostT === c2.boostT, `diff ${d.toExponential(2)} m`);
}

// ---------------------------------------------------------------- rewards
{
  const r1 = raceRewards({ mode: 'online', rank: 1, players: 8, finished: true, laps: 3, bestOfRace: true });
  const r8 = raceRewards({ mode: 'online', rank: 8, players: 8, finished: true, laps: 3 });
  const dnf = raceRewards({ mode: 'online', rank: 8, players: 8, finished: false, laps: 3 });
  check('rewards: winning pays more than last place, which pays more than a DNF', r1.coins > r8.coins && r8.coins > dnf.coins && r1.xp > r8.xp, `${r1.coins}/${r8.coins}/${dnf.coins} coins`);
}

// ---------------------------------------------------------------- car balance (bot lap per car)
{
  const lapFor = (id) => {
    const car = new SimCar(track, id);
    car.place(gridFrame(track, 0));
    const prog = new RaceProgress(track, 1, -9);
    const aLat = car.phys.spec.maxLatAccel * 0.9;
    let t = 0;
    for (let i = 0; i < 30 * 120; i++) {
      const p = car.phys, s = car.proj.s, v = Math.max(5, p.forwardSpeed);
      const f = track.frameAt(s + 6 + v * 0.45, 0);
      let d = Math.atan2(f.x - p.x, f.z - p.z) - p.heading;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      let maxC = 0;
      for (let x = 0; x < 60 + v; x += 4) maxC = Math.max(maxC, Math.abs(track.curv[Math.floor(((s + x) % L) / track.ds)]));
      const vt = Math.sqrt(aLat / Math.max(maxC, 1e-4));
      car.tick({ throttle: v < vt ? 1 : 0, brake: v > vt + 4 ? 1 : 0, steer: Math.max(-1, Math.min(1, d * 2.5)), handbrake: false });
      t += NET.DT;
      if (prog.update(car.proj.s, t) === 'finish') return prog.finishTime;
    }
    return Infinity;
  };
  const times = Object.fromEntries(CAR_TYPES.map((c) => [c.id, lapFor(c.id)]));
  const avg = (cat) => { const l = CAR_TYPES.filter((c) => c.category === cat).map((c) => times[c.id]); return l.reduce((a, b) => a + b, 0) / l.length; };
  const line = CAR_TYPES.map((c) => `${c.id} ${times[c.id].toFixed(2)}`).join(' | ');
  check('every car completes a bot lap in a sane time (39–50 s)', Object.values(times).every((x) => x > 39 && x < 50), line);
  check('higher tiers are faster on average (starter > sports, muscle > super)', avg('starter') > avg('sports') && avg('starter') > avg('muscle') && avg('super') < avg('sports') && avg('super') < avg('muscle'),
    ['starter', 'sports', 'muscle', 'super'].map((c) => `${c} ${avg(c).toFixed(2)}`).join(', '));
  const spread = Math.max(...Object.values(times)) - Math.min(...Object.values(times));
  check('top-to-bottom spread stays small enough for mixed online races (< 6 s / lap)', spread < 6, `${spread.toFixed(2)} s`);
}

// ---------------------------------------------------------------- economy (server authority)
{
  const p = newProfile('p_test');
  check('new players start with 500 coins and the two starter cars', p.coins === STARTING_COINS && p.cars.join() === 'pico,kestrel');
  check('cannot buy a car above your level', !buyCar(p, 'vortex').ok && /level 2/.test(buyCar(p, 'vortex').error));
  p.xp = 400; // level 2
  check('cannot buy a car you cannot afford', !buyCar(p, 'vortex').ok && p.coins === 500);
  p.coins = 2000;
  const r = buyCar(p, 'vortex');
  check('buying a car deducts the catalog price and unlocks it', r.ok && p.coins === 500 && p.cars.includes('vortex'));
  check('cannot buy the same car twice', !buyCar(p, 'vortex').ok && p.coins === 500);
  check('unknown cars / items are rejected', !buyCar(p, 'tank').ok && !buyItem(p, 'x_gold_plated').ok);
  check('free items cannot be "bought"', !buyItem(p, 'c_red').ok && p.coins === 500);
  check('cannot buy a cosmetic you cannot afford', !buyItem(p, 'f_matte').ok && p.coins === 500);
  p.coins = 1000;
  check('buying a cosmetic deducts its price', buyItem(p, 'f_matte').ok && p.coins === 1000 - ITEM.f_matte.price && p.items.includes('f_matte'));
  const bad = setLoadout(p, 'vortex', { color: 'c_gold', finish: 'f_matte' });
  check('a loadout with unowned parts is rejected', !bad.ok && /Champagne/.test(bad.error));
  check('a loadout with owned / free parts is saved', setLoadout(p, 'vortex', { color: 'c_blue', finish: 'f_matte', wheel: 'w_stock' }).ok && lookFor(p, 'vortex').finish === 'f_matte');
  check('cannot customise or select a car you do not own', !setLoadout(p, 'nova', {}).ok && !selectCar(p, 'nova').ok);
  check('loadout slots must match (no wheel id in the colour slot)', !setLoadout(p, 'vortex', { color: 'w_mesh' }).ok);
  // daily streak
  const q = newProfile('p_daily');
  const day = 20000 * 86400000;
  const d1 = claimDaily(q, day + 1000);
  check('daily reward pays day-1 coins', d1.ok && d1.coins === DAILY[0] && q.coins === STARTING_COINS + DAILY[0]);
  check('daily reward can only be claimed once per day', !claimDaily(q, day + 50000).ok);
  const d2 = claimDaily(q, day + 86400000 + 5);
  check('claiming the next day continues the streak', d2.ok && d2.streak === 2 && d2.coins === DAILY[1]);
  const d3 = claimDaily(q, day + 4 * 86400000);
  check('missing a day resets the streak', d3.ok && d3.streak === 1);
  // offline claims
  const o = newProfile('p_off');
  check('impossible offline times are rejected', !claimOffline(o, { mode: 'timetrial', laps: 3, time: 50 }).ok);
  check('bad offline claims are rejected', !claimOffline(o, { mode: 'online', laps: 3, time: 140 }).ok && !claimOffline(o, { mode: 'timetrial', laps: 2, time: 90 }).ok);
  const c1 = claimOffline(o, { mode: 'timetrial', laps: 3, time: 135 }, day);
  check('a plausible time trial pays out', c1.ok && c1.coins > 0);
  let total = c1.coins;
  for (let i = 0; i < 20; i++) total += claimOffline(o, { mode: 'timetrial', laps: 5, time: 230 }, day).coins;
  check('offline coins are capped per day (so faked results are limited)', total === OFFLINE_DAILY_CAP, `${total} coins in one day`);
  check('the cap resets the next day', claimOffline(o, { mode: 'timetrial', laps: 1, time: 45 }, day + 86400000).coins > 0);
  const pub = publicProfile(p);
  check('public profile never exposes the secret hash', !('secretHash' in pub) && pub.level === 2);
}
{
  // persistence + authentication
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-store-'));
  const s1 = new ProfileStore(dir);
  const { profile, secret } = s1.create();
  profile.coins = 1234;
  s1.mark();
  s1.close();
  const s2 = new ProfileStore(dir);
  const back = s2.auth(profile.id, secret);
  check('profiles survive a server restart', back && back.coins === 1234);
  check('a wrong secret cannot open the account', !s2.auth(profile.id, secret + 'x') && !s2.auth(profile.id, ''));
  check('the secret is stored only as a hash', !fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8').includes(secret));
  s2.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------- Phase 7: rewarded ads
{
  const T0 = Date.UTC(2026, 10, 29, 12);
  const p = newProfile('ads');
  creditRace(p, { rewards: { coins: 120, xp: 50 }, place: 2, dnf: false });
  p.lastReward.at = T0;
  const c0 = p.coins;
  check('no reward can be claimed without an offer', !adClaim(p, { offerId: 'made-up' }, T0).ok && p.coins === c0);
  const o = adOffer(p, { kind: 'double' }, T0);
  check('an offer is issued for a fresh race reward', o.ok && typeof o.offerId === 'string');
  const early = adClaim(p, { offerId: o.offerId }, T0 + 500);
  check('a claim faster than an ad can play is refused (and burns the offer)', !early.ok && !adClaim(p, { offerId: o.offerId }, T0 + 6000).ok && p.coins === c0);
  const o2 = adOffer(p, { kind: 'double' }, T0 + 1000);
  const good = adClaim(p, { offerId: o2.offerId }, T0 + 1000 + AD_RULES.MIN_WATCH_MS + 10);
  check('a valid claim pays the race coins again, decided by the server', good.ok && good.coins === 120 && p.coins === c0 + 120);
  check('the same offer cannot be claimed twice', !adClaim(p, { offerId: o2.offerId }, T0 + 9000).ok && p.coins === c0 + 120);
  check('the same race cannot be doubled twice', !adOffer(p, { kind: 'double' }, T0 + 60000).ok);
  creditRace(p, { rewards: { coins: 900, xp: 50 }, place: 1, dnf: false });
  p.lastReward.at = T0 + 60000;
  const o3 = adOffer(p, { kind: 'double' }, T0 + 60000);
  const big = adClaim(p, { offerId: o3.offerId }, T0 + 66000);
  check('doubling is capped', big.ok && big.coins === AD_RULES.DOUBLE_MAX);
  creditRace(p, { rewards: { coins: 100, xp: 50 }, place: 1, dnf: false });
  p.lastReward.at = T0;
  check('an old race (outside the window) cannot be doubled', !adOffer(p, { kind: 'double' }, T0 + AD_RULES.DOUBLE_WINDOW_MS + 70000).ok);
  check('ads never give XP (car level gates cannot be skipped)', !('xp' in good) && !('xp' in big));

  const q = newProfile('ads2');
  const day = dayOf(T0);
  const feat = featuredItems(day);
  check('three distinct paid cosmetics are featured each day', feat.length === 3 && new Set(feat).size === 3 && feat.every((id) => ITEM[id] && !ITEM[id].free));
  check('the featured items change between days', JSON.stringify(featuredItems(day + 1)) !== JSON.stringify(feat) || JSON.stringify(featuredItems(day + 2)) !== JSON.stringify(feat));
  const notFeatured = Object.keys(ITEM).find((id) => !ITEM[id].free && !feat.includes(id));
  check('only featured items can be unlocked with an ad', !adOffer(q, { kind: 'cosmetic', itemId: notFeatured }, T0).ok);
  const co = adOffer(q, { kind: 'cosmetic', itemId: feat[0] }, T0);
  const cc = adClaim(q, { offerId: co.offerId }, T0 + 5000);
  check('a featured cosmetic unlocks after a valid ad claim, without spending coins', cc.ok && q.items.includes(feat[0]) && q.coins === STARTING_COINS);
  check('an owned item cannot be offered again', !adOffer(q, { kind: 'cosmetic', itemId: feat[0] }, T0 + 60000).ok);
  check('claims respect the cooldown', !adOffer(q, { kind: 'cosmetic', itemId: feat[1] }, T0 + 5000 + 1000).ok);

  // daily cap across kinds
  const r = newProfile('ads3');
  let n = 0;
  for (let i = 0; i < AD_RULES.PER_DAY + 3; i++) {
    const t = T0 + i * 60000;
    creditRace(r, { rewards: { coins: 50, xp: 10 }, place: 1, dnf: false });
    r.lastReward.at = t;
    const of = adOffer(r, { kind: 'double' }, t);
    if (of.ok && adClaim(r, { offerId: of.offerId }, t + 5000).ok) n++;
  }
  check('rewarded claims are capped per day', n === AD_RULES.PER_DAY, `${n} claims`);
  check('the profile tells the client what is left (hides buttons that would do nothing)', publicProfile(r, T0 + 3600e3).ads.left === 0);
}

// ---------------------------------------------------------------- Phase 7: CrazyGames token verification
{
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'ingame-auth', alg: 'RS256', use: 'sig' };
  setKeys({ keys: [jwk] });
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const sign = (payload, { kid = 'ingame-auth', alg = 'RS256', key = privateKey } = {}) => {
    const h = b64({ alg, typ: 'JWT', kid }), pl = b64(payload);
    const sig = alg === 'RS256' ? crypto.sign('RSA-SHA256', Buffer.from(h + '.' + pl), key).toString('base64url') : '';
    return `${h}.${pl}.${sig}`;
  };
  const now = Date.now(), t = Math.floor(now / 1000);
  const claims = { userId: 'u123', gameId: '4242', username: 'speedy.racer', profilePictureUrl: 'https://x/y.png', iat: t - 10, exp: t + 3600 };
  const ok = await verifyCgToken(sign(claims), { gameId: '4242', now });
  check('a valid CrazyGames token is accepted', ok.userId === 'u123' && ok.username === 'speedy.racer', JSON.stringify(ok));
  check('a token for another game is rejected', !!(await verifyCgToken(sign({ ...claims, gameId: '999' }), { gameId: '4242', now })).error);
  check('an expired token is rejected', !!(await verifyCgToken(sign({ ...claims, exp: t - 3600 }), { gameId: '4242', now })).error);
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  check('a token signed with another key is rejected', !!(await verifyCgToken(sign(claims, { key: other }), { gameId: '4242', now })).error);
  check('an unsigned (alg none) token is rejected', !!(await verifyCgToken(sign(claims, { alg: 'none' }), { gameId: '4242', now })).error);
  const tampered = sign(claims).split('.');
  tampered[1] = b64({ ...claims, userId: 'admin' });
  check('a tampered payload is rejected', !!(await verifyCgToken(tampered.join('.'), { gameId: '4242', now })).error);
  setLegacyKey(publicKey.export({ type: 'spki', format: 'pem' }));
  check('tokens without a key id are checked against the legacy key', (await verifyCgToken(sign(claims, { kid: null }), { gameId: '4242', now })).userId === 'u123');
  setLegacyKey(other ? crypto.createPublicKey(other).export({ type: 'spki', format: 'pem' }) : null);
  check('...and rejected when the legacy key does not match', !!(await verifyCgToken(sign(claims, { kid: null }), { gameId: '4242', now })).error);
  check('without a configured game id, linking is refused', !!(await verifyCgToken(sign(claims), { gameId: '', now })).error);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-cg-'));
  const s1 = new ProfileStore(dir);
  const { profile } = s1.create();
  s1.linkCg(profile, ok);
  s1.close();
  const s2 = new ProfileStore(dir);
  check('a linked CrazyGames user finds the same profile after a restart', !!s2.forCgUser('u123') && s2.forCgUser('u123').id === profile.id);
  s2.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------- Phase 7: allowed origins
{
  const allow = makeOriginCheck(['https://*.crazygames.com', 'https://crazygames.com']);
  check('CrazyGames origins are allowed', allow('https://games.crazygames.com') && allow('https://a.b.crazygames.com') && allow('https://crazygames.com'));
  check('other websites are refused', !allow('https://evil.example') && !allow('https://crazygames.com.evil.example') && !allow('http://games.crazygames.com') && !allow('https://xcrazygames.com'));
  check("'*' allows everything (development)", makeOriginCheck(['*'])('https://anything.test'));
}

// ---------------------------------------------------------------- Phase 7: name moderation
{
  const bad = ['fuck', 'Sh1t Racer', 'f.u.c.k', 'FUUUCK', 'a$$', 'big dick', 'n1gg4', 'Hitler'];
  const fine = ['Speedy', 'Dickens', 'Cucumber', 'Grapes', 'Bass Drop', 'Peacock', 'Classic', 'Nigel', 'Scott'];
  const fineHits = fine.filter((n) => isProfane(n));
  check('offensive player names are blocked (incl. letter swaps)', bad.every((n) => isProfane(n)), `missed: ${bad.filter((n) => !isProfane(n)).join(', ')}`);
  check('ordinary names are not blocked by the filter', fineHits.length === 0, `false positives: ${fineHits.join(', ')}`);
  check('a blocked name falls back to a generated one', cleanName('Sh1t Racer') === null && cleanName('Speedy') === 'Speedy');
}

const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} unit checks passed`);
process.exit(failed ? 1 : 0);
