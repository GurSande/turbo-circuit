// Phase 8: server crash and restart test.
// Starts its own server (forked, port 3101, temporary DATA_DIR), puts two players in a race,
// then (1) kills the server hard mid-race and restarts it, and (2) asks it for a graceful
// shutdown. Checks that clients notice, reconnect on their own, keep their saved progress and
// can race again.
//   node crash.mjs  (run from the folder that holds server.mjs, i.e. server-dist / server/dist)
import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(here, 'server.mjs');
const PORT = 3101;
const URL = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-crash-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
async function waitFor(fn, ms, step = 50) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(step); }
  return null;
}

let proc = null;
async function startServer() {
  proc = fork(SERVER, [], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, PUBLIC_LAPS: '1', MM_WAIT_MS: '4000', RESULTS_MS: '3000', CORS_ORIGIN: '*' },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  proc.stderr.on('data', () => {});
  const up = await waitFor(async () => { try { return (await fetch(URL + '/health')).ok; } catch { return false; } }, 15000, 200);
  if (!up) throw new Error('server did not start');
}

/** A client that behaves like the game: auto-reconnects, re-sends hello with its account + token. */
class Player {
  constructor(name) {
    this.name = name;
    this.events = [];
    this.sock = io(URL, { transports: ['websocket'], reconnection: true, reconnectionDelay: 300, reconnectionDelayMax: 1500, forceNew: true });
    this.sock.on('connect', () => this.hello());
    this.sock.on('disconnect', (reason) => {
      this.events.push('disconnect:' + reason);
      // same rule as src/net.js: a server-side close is retried by the client itself
      if (reason === 'io server disconnect') setTimeout(() => this.sock.connect(), 800);
    });
    this.sock.on('server_error', (e) => this.events.push('server_error:' + e.code));
    this.sock.on('room', (r) => { this.room = r; });
    this.sock.on('snap', (s) => { this.snap = s; });
    this.sock.on('results', (r) => { this.results = r.results; });
  }
  call(ev, d) { return this.sock.timeout(5000).emitWithAck(ev, d).catch(() => ({ ok: false, error: 'timeout' })); }
  async hello() {
    const r = await this.call('hello', { name: this.name, carType: 'pico', token: this.token, account: this.account });
    if (!r.ok) return;
    this.id = r.id; this.token = r.token; this.profile = r.profile; this.lastHello = r;
    if (r.newAccount) this.account = r.newAccount;
    this.hellos = (this.hellos || 0) + 1;
  }
  drive() {
    clearInterval(this.t);
    let seq = 0;
    this.t = setInterval(() => { if (this.sock.connected) this.sock.emit('input', [seq++, 1, 0, 0, 0, 0]); }, 33);
  }
  close() { clearInterval(this.t); this.sock.disconnect(); }
}

async function race(a, b) {
  const created = await a.call('create', { laps: 1 });
  await b.call('join', { code: created.room.code });
  await b.call('ready', { ready: true });
  const go = await a.call('start');
  a.drive(); b.drive();
  return go.ok && (await waitFor(() => a.snap && a.snap.st === 'racing', 8000));
}

try {
  await startServer();
  const a = new Player('CrashA'), b = new Player('CrashB');
  await waitFor(() => a.hellos && b.hellos, 5000);
  const daily = await a.call('daily');
  check('setup: a player earns coins (daily reward) before the crash', daily.ok && daily.coins > 0);
  const coins = a.profile.coins + daily.coins;
  await sleep(2600); // profiles are flushed to disk every 2 s
  check('setup: two players are racing', !!(await race(a, b)));

  // ---------------- hard crash (like an out-of-memory kill or a host failure)
  proc.kill('SIGKILL');
  const noticed = await waitFor(() => a.events.some((e) => e.startsWith('disconnect')) && b.events.some((e) => e.startsWith('disconnect')), 5000);
  check('a hard server crash is noticed by every client', !!noticed, a.events.join(','));
  const hellosBefore = a.hellos;
  await sleep(1500);
  await startServer();
  const back = await waitFor(() => a.hellos > hellosBefore && b.hellos > 1, 15000, 100);
  check('clients reconnect to the restarted server on their own', !!back);
  check('saved progress survives the crash (coins earned before it)', a.profile && a.profile.coins === coins, `${a.profile && a.profile.coins} coins, expected ${coins}`);
  check('the race that was running is reported as gone (not a frozen screen)', a.lastHello && a.lastHello.room === null && !a.lastHello.resumed);
  check('a new race can be started straight away', !!(await race(a, b)));

  // ---------------- graceful restart (redeploy)
  a.events.length = 0;
  b.events.length = 0;
  const coins2 = (await a.call('daily')).ok ? -1 : a.profile.coins; // already claimed today: balance must stay the same
  proc.send('shutdown');
  const told = await waitFor(() => a.events.includes('server_error:restart') && b.events.includes('server_error:restart'), 5000);
  check('a graceful restart tells every client "server restarting" first', !!told, a.events.join(','));
  await waitFor(() => proc.exitCode !== null, 5000);
  check('the server exits cleanly after flushing profiles', proc.exitCode === 0, `exit code ${proc.exitCode}`);
  const h0 = a.hellos;
  await startServer();
  const back2 = await waitFor(() => a.hellos > h0, 20000, 100);
  check('clients reconnect after the restart without a page reload', !!back2);
  check('profiles are intact after the graceful restart', a.profile && (coins2 === -1 || a.profile.coins === coins2));
  check('daily reward cannot be claimed twice across a restart', !(await a.call('daily')).ok);

  // ---------------- server full
  const fullErr = await (async () => {
    // a fresh server with room for 2 connections only
    proc.send('shutdown');
    await waitFor(() => proc.exitCode !== null, 5000);
    proc = fork(SERVER, [], { env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, MAX_CONNECTIONS: '2', CORS_ORIGIN: '*' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    proc.stderr.on('data', () => {});
    await waitFor(async () => { try { return (await fetch(URL + '/health')).ok; } catch { return false; } }, 15000, 200);
    await waitFor(() => a.sock.connected && b.sock.connected, 10000);
    const c = io(URL, { transports: ['websocket'], reconnection: false, forceNew: true });
    const e = await new Promise((r) => { c.on('server_error', r); setTimeout(() => r(null), 4000); });
    c.close();
    return e;
  })();
  check('a full server refuses politely with a readable message', fullErr && fullErr.code === 'full', fullErr ? fullErr.message : 'no message');
  a.close(); b.close();
} catch (e) {
  check('crash test ran', false, e.message);
} finally {
  if (proc && proc.exitCode === null) proc.kill('SIGKILL');
  await sleep(300);
  fs.rmSync(DATA, { recursive: true, force: true });
}
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} crash/restart checks passed`);
process.exit(failed ? 1 : 0);
