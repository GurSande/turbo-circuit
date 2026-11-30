// Economy catalog shared by the client (display) and the server (authority: prices, unlock
// rules and rewards are only ever taken from here on the server, never from a client message).
// No real-money purchases: everything is bought with race coins earned in game.

export const STARTING_COINS = 500;
export const STARTER_CARS = ['pico', 'kestrel'];

export const CATEGORIES = [
  { id: 'starter', name: 'Starter' },
  { id: 'sports', name: 'Sports' },
  { id: 'muscle', name: 'Muscle' },
  { id: 'super', name: 'Supercar' },
];

/** Car prices / unlock levels (car shapes + handling live in car.js). */
export const CAR_SHOP = {
  pico: { price: 0, level: 1 },
  kestrel: { price: 0, level: 1 },
  vortex: { price: 1500, level: 2 },
  sierra: { price: 2000, level: 2 },
  brute: { price: 2500, level: 3 },
  bandit: { price: 3200, level: 4 },
  zephyr: { price: 6000, level: 6 },
  nova: { price: 7500, level: 7 },
};

/** Cosmetics. `free: true` items are owned by everyone. Prices in coins. */
export const ITEMS = [
  // vehicle colour
  ...[
    ['c_red', 'Racing Red', 0xd3122a], ['c_yellow', 'Volt Yellow', 0xf5c21b], ['c_blue', 'Ocean Blue', 0x1d5fd6],
    ['c_lime', 'Lime', 0x55c23a], ['c_white', 'Pearl White', 0xeef0f2], ['c_black', 'Midnight', 0x1a1d24],
  ].map(([id, name, hex]) => ({ id, slot: 'color', name, hex, price: 0, free: true })),
  ...[
    ['c_orange', 'Sunset Orange', 0xff6a13], ['c_purple', 'Ultraviolet', 0x7b3fe4], ['c_teal', 'Lagoon Teal', 0x13b5a8],
    ['c_pink', 'Hot Pink', 0xff3d9a], ['c_gold', 'Champagne', 0xc9a24a], ['c_silver', 'Liquid Silver', 0xa9b1bb],
    ['c_green', 'Racing Green', 0x0f5a33], ['c_cyan', 'Ice Cyan', 0x6fe3ff],
  ].map(([id, name, hex]) => ({ id, slot: 'color', name, hex, price: 200 })),
  // paint finish
  { id: 'f_gloss', slot: 'finish', name: 'Gloss', price: 0, free: true },
  { id: 'f_metallic', slot: 'finish', name: 'Metallic', price: 400 },
  { id: 'f_matte', slot: 'finish', name: 'Matte', price: 600 },
  { id: 'f_pearl', slot: 'finish', name: 'Pearlescent', price: 900 },
  { id: 'f_chrome', slot: 'finish', name: 'Chrome', price: 2000 },
  // wheel style
  { id: 'w_stock', slot: 'wheel', name: 'Stock', price: 0, free: true },
  { id: 'w_classic', slot: 'wheel', name: 'Classic 5', price: 300, spokes: 5, style: 'classic' },
  { id: 'w_multi', slot: 'wheel', name: 'Multi-spoke', price: 450, spokes: 10, style: 'thin' },
  { id: 'w_turbine', slot: 'wheel', name: 'Turbine', price: 600, spokes: 7, style: 'turbine' },
  { id: 'w_dish', slot: 'wheel', name: 'Deep Dish', price: 750, spokes: 6, style: 'dish' },
  { id: 'w_mesh', slot: 'wheel', name: 'Mesh', price: 900, spokes: 16, style: 'mesh' },
  // rim colour
  { id: 'r_stock', slot: 'rim', name: 'Stock', price: 0, free: true },
  { id: 'r_silver', slot: 'rim', name: 'Silver', hex: 0xc4cad2, price: 0, free: true },
  { id: 'r_black', slot: 'rim', name: 'Gloss Black', hex: 0x22252b, price: 150 },
  { id: 'r_white', slot: 'rim', name: 'White', hex: 0xf2f2f2, price: 150 },
  { id: 'r_red', slot: 'rim', name: 'Red', hex: 0xd61f1f, price: 250 },
  { id: 'r_bronze', slot: 'rim', name: 'Bronze', hex: 0x9a6a36, price: 300 },
  { id: 'r_gold', slot: 'rim', name: 'Gold', hex: 0xd4a72c, price: 400 },
  // spoiler
  { id: 's_stock', slot: 'spoiler', name: 'Stock', price: 0, free: true },
  { id: 's_none', slot: 'spoiler', name: 'None', price: 0, free: true },
  { id: 's_lip', slot: 'spoiler', name: 'Lip', price: 250, kind: 'lip' },
  { id: 's_duck', slot: 'spoiler', name: 'Ducktail', price: 350, kind: 'duck' },
  { id: 's_wing', slot: 'spoiler', name: 'GT Wing', price: 500, kind: 'wing' },
  { id: 's_big', slot: 'spoiler', name: 'Race Wing', price: 900, kind: 'big' },
  // decals
  { id: 'd_none', slot: 'decal', name: 'None', price: 0, free: true },
  { id: 'd_number', slot: 'decal', name: 'Race Number', price: 300 },
  { id: 'd_stripes', slot: 'decal', name: 'Twin Stripes', price: 400 },
  { id: 'd_checker', slot: 'decal', name: 'Checker', price: 500 },
  { id: 'd_livery', slot: 'decal', name: 'Speed Livery', price: 600 },
  { id: 'd_flames', slot: 'decal', name: 'Flames', price: 700 },
];
export const ITEM = Object.fromEntries(ITEMS.map((i) => [i.id, i]));
export const SLOTS = [
  { id: 'color', name: 'Color' }, { id: 'finish', name: 'Paint' }, { id: 'wheel', name: 'Wheels' },
  { id: 'rim', name: 'Rim color' }, { id: 'spoiler', name: 'Spoiler' }, { id: 'decal', name: 'Decals' },
];
export const DEFAULT_LOOK = { color: 'c_red', finish: 'f_gloss', wheel: 'w_stock', rim: 'r_stock', spoiler: 's_stock', decal: 'd_none' };

/** Daily login reward by streak day (1..7, then it loops). */
export const DAILY = [100, 150, 200, 250, 300, 400, 600];
export const DAILY_XP = 25;

/** Level from XP: level L needs 200·L·(L−1) total XP (1→0, 2→400, 3→1200, 4→2400 …). */
export function levelFromXp(xp) {
  let L = 1;
  while (200 * (L + 1) * L <= xp) L++;
  return L;
}
export function levelProgress(xp) {
  const L = levelFromXp(xp);
  const lo = 200 * L * (L - 1), hi = 200 * (L + 1) * L;
  return { level: L, into: xp - lo, need: hi - lo };
}

/** Offline (unverifiable) rewards are capped per day; online rewards come from the server race. */
export const OFFLINE_DAILY_CAP = 400;
export const MIN_LAP_SECONDS = 36; // faster than any car can lap the circuit: impossible times are rejected

/** Make a complete look from partial input, falling back to defaults for unknown ids. */
export function normalizeLook(look = {}) {
  const out = { ...DEFAULT_LOOK };
  for (const s of SLOTS) {
    const id = look[s.id];
    if (ITEM[id] && ITEM[id].slot === s.id) out[s.id] = id;
  }
  return out;
}

/**
 * Optional rewarded-ad bonuses (Phase 7). Ads only ever give coins or cosmetics, never XP,
 * so they can't skip the level gates on faster cars, and every reward can also be earned
 * by playing. The server enforces all of these limits.
 */
export const AD_RULES = {
  PER_DAY: 10,                 // rewarded claims per player per UTC day (all kinds)
  COSMETICS_PER_DAY: 3,        // of which free cosmetic unlocks
  DOUBLE_MAX: 250,             // "double coins" pays the race's coins again, up to this
  DOUBLE_WINDOW_MS: 10 * 60e3, // ...for a race that finished in the last 10 minutes
  MIN_WATCH_MS: 4000,          // an offer claimed sooner than this can't have played an ad
  OFFER_TTL_MS: 5 * 60e3,
  COOLDOWN_MS: 20000,          // between two rewarded claims
};

/** Three cosmetics a day that can be unlocked for free by watching an ad (or bought as usual). */
export function featuredItems(day) {
  const pool = ITEMS.filter((i) => !i.free && i.price <= 900);
  let s = (day * 2654435761) >>> 0;
  const out = [];
  while (out.length < 3) {
    s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    const it = pool[s % pool.length];
    if (!out.includes(it.id)) out.push(it.id);
  }
  return out;
}
