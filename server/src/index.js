// Turbo Circuit multiplayer server: HTTP (health + optional static client) + Socket.IO game server.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Server } from 'socket.io';
import { Track } from '../../src/track.js';
import { NET } from '../../src/sim.js';
import { RoomManager, CFG } from './rooms.js';
import { ProfileStore } from './store.js';
import { makeOriginCheck } from './origin.js';

const PORT = Number(process.env.PORT) || 3001;
const HOST = process.env.HOST || '0.0.0.0';
const STATIC_DIR = process.env.STATIC_DIR ? path.resolve(process.env.STATIC_DIR) : '';
const ORIGINS = (process.env.CORS_ORIGIN || '*').split(',').map((s) => s.trim()).filter(Boolean);
// the server's own public URL is always allowed (Render sets RENDER_EXTERNAL_URL; others can set PUBLIC_URL)
for (const own of [process.env.RENDER_EXTERNAL_URL, process.env.PUBLIC_URL]) if (own && !ORIGINS.includes('*')) ORIGINS.push(own.replace(/\/$/, ''));
const MAX_CONNECTIONS = Number(process.env.MAX_CONNECTIONS) || 800;
const MAX_PER_IP = Number(process.env.MAX_PER_IP) || 24;          // schools / households share one IP
const TRUST_PROXY = process.env.TRUST_PROXY === '1';                // behind Render / Fly / Caddy: read X-Forwarded-For

// Origins may use a wildcard host: "https://*.crazygames.com". '*' allows everything (dev only).
const originAllowed = makeOriginCheck(ORIGINS);
const clientIp = (req) => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
const perIp = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
};

const track = new Track(); // default track: built at start so the first race doesn't pay for it
let manager;

function serveStatic(req, res) {
  if (!STATIC_DIR) return false;
  const url = new URL(req.url, 'http://x');
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(STATIC_DIR, '.' + rel);
  if (!file.startsWith(STATIC_DIR + path.sep) && file !== STATIC_DIR) return false; // no path traversal
  let stat;
  try { stat = fs.statSync(file); } catch { return false; }
  if (!stat.isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(file).pipe(res);
  return true;
}

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    const mem = process.memoryUsage();
    res.end(JSON.stringify({
      ok: !shuttingDown, uptime: Math.round(process.uptime()), tickRate: NET.TICK_RATE, ...manager.stats(), sockets: io.engine.clientsCount,
      maxConnections: MAX_CONNECTIONS, accounts: store.size, tick: tickStats(), rssMB: Math.round(mem.rss / 1048576),
    }));
    return;
  }
  if (req.method === 'GET' && serveStatic(req, res)) return;
  res.writeHead(404, { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' });
  res.end('Not found');
});

const io = new Server(server, {
  cors: { origin: (origin, cb) => cb(null, originAllowed(origin)), methods: ['GET', 'POST'] },
  // CORS does not apply to WebSocket upgrades, so the Origin is checked here as well
  allowRequest: (req, cb) => cb(null, originAllowed(req.headers.origin)),
  maxHttpBufferSize: 16 * 1024,
  pingInterval: 10000,
  pingTimeout: 8000,
  perMessageDeflate: false,
  connectionStateRecovery: undefined,
});
const store = new ProfileStore(process.env.DATA_DIR === 'memory' ? null : process.env.DATA_DIR || './data');
manager = new RoomManager(io, store);
manager.tracks.set(track.id, track);
io.on('connection', (socket) => {
  const ip = clientIp(socket.request);
  const n = (perIp.get(ip) || 0) + 1;
  // graceful refusals: the client shows the message instead of retrying blindly
  const refuse = (code, message) => { socket.emit('server_error', { code, message }); socket.disconnect(true); };
  if (shuttingDown) return refuse('restart', 'The server is restarting. Reconnecting shortly…');
  if (io.engine.clientsCount > MAX_CONNECTIONS) return refuse('full', 'The server is full right now. Please try again in a minute.');
  if (n > MAX_PER_IP) return refuse('ip', 'Too many connections from your network.');
  perIp.set(ip, n);
  socket.on('disconnect', () => { const m = (perIp.get(ip) || 1) - 1; if (m > 0) perIp.set(ip, m); else perIp.delete(ip); });
  manager.handleConnection(socket);
});

// tick cost for capacity planning (exposed on /health)
const tickTimes = [];
let tickOver = 0;
function tickStats() {
  if (!tickTimes.length) return { avgMs: 0, p99Ms: 0, overruns: tickOver };
  const sorted = [...tickTimes].sort((a, b) => a - b);
  return { avgMs: +(sorted.reduce((a, b) => a + b, 0) / sorted.length).toFixed(3), p99Ms: +sorted[Math.floor(sorted.length * 0.99)].toFixed(3), overruns: tickOver };
}

// fixed-rate simulation loop with drift correction
const stepMs = 1000 / NET.TICK_RATE;
let next = performance.now();
function loop() {
  const now = performance.now();
  let n = 0;
  while (now >= next && n < 5) {
    const t0 = performance.now();
    manager.tick(Date.now());
    const dt = performance.now() - t0;
    tickTimes.push(dt);
    if (tickTimes.length > 300) tickTimes.shift();
    if (dt > stepMs) tickOver++;
    next += stepMs;
    n++;
  }
  if (now - next > 1000) next = now; // we fell far behind (debugger / sleep): resync
  setTimeout(loop, Math.max(0, next - performance.now()));
}

server.listen(PORT, HOST, () => {
  console.log(`Turbo Circuit server on http://${HOST}:${PORT}  tick=${NET.TICK_RATE}Hz  track=${track.length.toFixed(0)}m`);
  console.log(`  CORS: ${ORIGINS.join(', ')}  static: ${STATIC_DIR || '(none)'}  publicLaps=${CFG.PUBLIC_LAPS} mmWait=${CFG.MM_WAIT_MS}ms`);
  loop();
});

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('Shutting down…');
  // tell clients first: they show "server restarting" and reconnect to the new instance
  io.emit('server_error', { code: 'restart', message: 'The server is restarting. Reconnecting shortly…' });
  store.close(); // flush profiles to disk
  setTimeout(() => {
    io.close();
    server.close(() => process.exit(code));
  }, 300);
  setTimeout(() => process.exit(code), 3000).unref();
}
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
process.on('uncaughtException', (err) => {
  // state may be corrupt: save what we can and exit; the host (Render/Fly/systemd) restarts us
  console.error('[uncaughtException]', err);
  shutdown(1);
});
process.on('SIGTERM', () => shutdown(0));
// supervisors / tests that fork the server can request the same graceful shutdown over IPC
// (Windows has no SIGTERM for child processes)
process.on('message', (m) => { if (m === 'shutdown') shutdown(0); });
process.on('SIGINT', () => shutdown(0));
