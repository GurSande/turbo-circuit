// Persistent player profiles: a JSON file written atomically (tmp file + rename), debounced.
// Accounts are anonymous: an id plus a random secret that only the player's browser holds;
// the server stores just a SHA-256 hash of the secret.
// For production, DATA_DIR must be on a persistent disk / volume (see DEPLOY.md).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { newProfile } from './economy.js';

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rid = (n) => crypto.randomBytes(n * 2).toString('base64url').replace(/[-_]/g, '').slice(0, n);

export class ProfileStore {
  constructor(dir, { flushMs = 2000 } = {}) {
    this.file = dir ? path.join(dir, 'profiles.json') : null;
    this.map = new Map();
    this.byCg = new Map(); // CrazyGames userId -> profile id
    this.dirty = false;
    if (this.file) {
      fs.mkdirSync(dir, { recursive: true });
      try {
        const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        for (const p of data.profiles || []) { this.map.set(p.id, p); if (p.cg) this.byCg.set(p.cg.userId, p.id); }
      } catch (e) {
        if (e.code !== 'ENOENT') console.error('[store] could not read profiles, starting empty:', e.message);
      }
      this.timer = setInterval(() => this.flush(), flushMs);
      this.timer.unref?.();
    } else {
      console.warn('[store] no DATA_DIR set: profiles are kept in memory only and lost on restart');
    }
  }

  get size() { return this.map.size; }

  create() {
    let id;
    do { id = 'p_' + rid(12); } while (this.map.has(id));
    const secret = rid(40);
    const profile = newProfile(id);
    profile.secretHash = sha(secret);
    this.map.set(id, profile);
    this.mark();
    return { profile, secret };
  }

  /** Returns the profile if the secret matches, else null (constant-time compare). */
  auth(id, secret) {
    if (typeof id !== 'string' || typeof secret !== 'string' || secret.length > 200) return null;
    const p = this.map.get(id);
    if (!p) return null;
    const a = Buffer.from(sha(secret)), b = Buffer.from(p.secretHash);
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? p : null;
  }

  /** Profile linked to a CrazyGames user, if any. */
  forCgUser(userId) {
    const id = this.byCg.get(userId);
    return id ? this.map.get(id) || null : null;
  }

  /** Attach a CrazyGames identity (verified by cgauth.js) to a profile. */
  linkCg(profile, cg) {
    profile.cg = { userId: cg.userId, username: cg.username, linkedAt: Date.now() };
    this.byCg.set(cg.userId, profile.id);
    this.mark();
  }

  mark() { this.dirty = true; }

  flush() {
    if (!this.dirty || !this.file) return;
    this.dirty = false;
    const tmp = this.file + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, saved: new Date().toISOString(), profiles: [...this.map.values()] }));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      this.dirty = true;
      console.error('[store] save failed:', e.message);
    }
  }

  close() { clearInterval(this.timer); this.flush(); }
}
