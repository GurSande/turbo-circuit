// Capacity benchmark: runs R full rooms of 8 racing players through the real RoomManager
// (same code as production, sockets faked) and measures the cost of one 30 Hz server tick
// plus the outgoing snapshot bandwidth. Used for the numbers in DEPLOY.md.
//   node capacity.mjs [rooms=10,25,50,100]
import { Track } from '../../src/track.js';
import { NET, encodeInput } from '../../src/sim.js';
import { RoomManager } from '../src/rooms.js';
import { ProfileStore } from '../src/store.js';

const sizes = (process.argv[2] || '10,25,50,100').split(',').map(Number);
const track = new Track();
let bytesOut = 0;
const fieldBytes = new Array(20).fill(0);
let carSamples = 0;

function fakeIo() {
  return { to: () => ({ emit: (ev, d) => {
    if (ev !== 'snap') return;
    bytesOut += JSON.stringify(d).length * roomSize(d);
    for (const c of d.c) { carSamples++; c.forEach((v, i) => { fieldBytes[i] += JSON.stringify(v).length + 1; }); }
  } }) };
}
const roomSize = (snap) => (snap && snap.c ? snap.c.length : 1); // a room broadcast goes to every player in it

function fakeSocket(i) {
  const handlers = {};
  return {
    id: 's' + i, data: {}, request: { headers: {}, socket: {} }, handlers,
    on(ev, fn) { handlers[ev] = fn; }, onAny() {}, emit(ev, d) { if (ev === 'mx') bytesOut += JSON.stringify(d).length; }, join() {}, leave() {}, to: () => ({ emit() {} }), disconnect() {},
    call(ev, data) { return new Promise((res) => handlers[ev](data, res)); },
  };
}

async function bench(R) {
  bytesOut = 0;
  const store = new ProfileStore(null);
  const mgr = new RoomManager(fakeIo(), track, store);
  const drivers = [];
  let now = Date.now();
  for (let r = 0; r < R; r++) {
    const socks = [];
    for (let k = 0; k < NET.MAX_PLAYERS; k++) {
      const s = fakeSocket(r * 8 + k);
      mgr.handleConnection(s);
      await s.call('hello', { name: `Bot${r}_${k}`, carType: 'pico' });
      socks.push(s);
    }
    const created = await socks[0].call('create', { laps: 3 });
    for (const s of socks.slice(1)) { await s.call('join', { code: created.room.code }); await s.call('ready', { ready: true }); }
    await socks[0].call('start');
    for (const [k, s] of socks.entries()) drivers.push({ s, seq: 0, phase: (r * 8 + k) * 0.37 });
  }
  // countdown
  const step = 1000 / NET.TICK_RATE;
  for (let t = 0; t < NET.COUNTDOWN_MS + 200; t += step) { now += step; mgr.tick(now); }
  // race: every driver sends one input per tick (throttle + gentle weaving), like real clients
  const times = [];
  bytesOut = 0;
  const ticks = NET.TICK_RATE * 20;
  for (let i = 0; i < ticks; i++) {
    now += step;
    for (const d of drivers) {
      const steer = Math.sin(i / 25 + d.phase) * 0.35;
      d.s.handlers.input(encodeInput(d.seq++, { throttle: 1, brake: 0, steer, handbrake: false, nitro: false }));
    }
    const t0 = performance.now();
    mgr.tick(now);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  const p99 = times[Math.floor(times.length * 0.99)];
  const racing = [...mgr.rooms.values()].filter((r) => r.state === 'racing').length;
  const kbps = (bytesOut / (ticks / NET.TICK_RATE)) * 8 / 1000;
  return { R, players: R * 8, racing, avg, p99, load: (avg / step) * 100, kbpsTotal: kbps, kbpsPerPlayer: kbps / (R * 8) };
}

console.log(`tick budget ${(1000 / NET.TICK_RATE).toFixed(1)} ms (30 Hz). One CPU core, in-process, no network.`);
console.log('rooms  players  racing  avg ms  p99 ms  core %  snapshot out (Mbit/s)  per player (kbit/s)');
for (const R of sizes) {
  const r = await bench(R);
  console.log(`${String(r.R).padStart(5)}  ${String(r.players).padStart(7)}  ${String(r.racing).padStart(6)}  ${r.avg.toFixed(2).padStart(6)}  ${r.p99.toFixed(2).padStart(6)}  ${r.load.toFixed(0).padStart(5)}%  ${(r.kbpsTotal / 1000).toFixed(1).padStart(21)}  ${r.kbpsPerPlayer.toFixed(0).padStart(19)}`);
}
const names = ['id', 'x', 'z', 'heading', 'vx', 'vz', 'yawRate', 'steer', 'drift', 'offroad', 'ack', 'flags', 'laps', 'rank', 'slip', 'impact', 'extra', 'dist', 'cp', 'events'];
console.log('\nbytes per car per snapshot: ' + (fieldBytes.reduce((a, b) => a + b, 0) / carSamples).toFixed(1));
console.log(names.map((n, i) => `${n} ${(fieldBytes[i] / carSamples).toFixed(1)}`).join(', '));
process.exit(0);
