// Verifies CrazyGames user tokens (SDK v3 user.getUserToken) on the server.
// Docs: https://docs.crazygames.com/sdk/user/ — RS256 JWTs, keys published as a JWKS, and the
// token's gameId MUST equal this game's id (otherwise a token from any other game would work).
// Only node:crypto is used: no extra dependency.
import crypto from 'node:crypto';

const JWKS_URL = process.env.CG_JWKS_URL || 'https://userportal.crazygames.com/.well-known/jwks.json';
const GAME_ID = (process.env.CG_GAME_ID || '').trim();
const CACHE_MS = 60 * 60e3;
const LEEWAY_S = 30;

let keys = new Map();   // kid -> KeyObject
let fetchedAt = 0;
let inflight = null;
let warned = false;

const b64json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

/** Tests (and offline setups) can install keys directly instead of fetching the JWKS. */
export function setKeys(jwks) {
  keys = new Map(jwks.keys.map((k) => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })]));
  fetchedAt = Date.now();
}

async function refreshKeys(force) {
  if (!force && keys.size && Date.now() - fetchedAt < CACHE_MS) return;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const ctl = AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined;
      const res = await fetch(JWKS_URL, { signal: ctl });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setKeys(await res.json());
    } catch (e) {
      console.warn('[cgauth] could not fetch CrazyGames keys:', e.message);
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

// Legacy key (tokens with kid "ingame-auth-legacy" or no kid): a PEM in { publicKey } at this URL.
const LEGACY_URL = process.env.CG_LEGACY_KEY_URL || 'https://sdk.crazygames.com/publicKey.json';
let legacy = null, legacyAt = 0;
async function legacyKey(force) {
  if (legacy && !force && Date.now() - legacyAt < CACHE_MS) return legacy;
  try {
    const res = await fetch(LEGACY_URL, { signal: AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { publicKey } = await res.json();
    legacy = crypto.createPublicKey(publicKey);
    legacyAt = Date.now();
  } catch (e) {
    console.warn('[cgauth] could not fetch the CrazyGames legacy key:', e.message);
  }
  return legacy;
}
export function setLegacyKey(pem) { legacy = pem ? crypto.createPublicKey(pem) : null; legacyAt = Date.now(); }

export const cgConfigured = () => !!GAME_ID;

/**
 * Returns { userId, username, profilePictureUrl } for a valid token, or { error }.
 * `gameId` can be passed explicitly (tests); otherwise CG_GAME_ID is required.
 */
export async function verifyCgToken(token, { gameId = GAME_ID, now = Date.now() } = {}) {
  if (!gameId) {
    if (!warned) { console.warn('[cgauth] CG_GAME_ID is not set: CrazyGames account linking is disabled'); warned = true; }
    return { error: 'Account linking is not configured on this server' };
  }
  if (typeof token !== 'string' || token.length > 4096) return { error: 'Invalid token' };
  const parts = token.split('.');
  if (parts.length !== 3) return { error: 'Invalid token' };
  let header, payload;
  try { header = b64json(parts[0]); payload = b64json(parts[1]); } catch { return { error: 'Invalid token' }; }
  if (header.alg !== 'RS256') return { error: 'Invalid token' }; // never accept 'none' / HS* confusion
  const signed = Buffer.from(parts[0] + '.' + parts[1]), sig = Buffer.from(parts[2], 'base64url');
  let ok = false;
  if (!header.kid || header.kid === 'ingame-auth-legacy') {
    let key = await legacyKey(false);
    ok = !!key && crypto.verify('RSA-SHA256', signed, key, sig);
    if (!ok && key) { key = await legacyKey(true); ok = !!key && crypto.verify('RSA-SHA256', signed, key, sig); } // rotated?
  } else {
    await refreshKeys(false);
    let key = keys.get(header.kid);
    if (!key) { await refreshKeys(true); key = keys.get(header.kid); }
    if (!key) return { error: 'Unknown signing key' };
    ok = crypto.verify('RSA-SHA256', signed, key, sig);
  }
  if (!ok) return { error: 'Bad signature' };
  const t = Math.floor(now / 1000);
  if (typeof payload.exp !== 'number' || payload.exp + LEEWAY_S < t) return { error: 'Token expired' };
  if (typeof payload.iat === 'number' && payload.iat - LEEWAY_S > t) return { error: 'Token not valid yet' };
  if (String(payload.gameId) !== String(gameId)) return { error: 'Token is for another game' };
  if (!payload.userId) return { error: 'Invalid token' };
  return {
    userId: String(payload.userId),
    username: typeof payload.username === 'string' ? payload.username.slice(0, 24) : 'Player',
    profilePictureUrl: typeof payload.profilePictureUrl === 'string' ? payload.profilePictureUrl : null,
  };
}
