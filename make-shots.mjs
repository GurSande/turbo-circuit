// Store screenshots: drives each track in headless Chrome (dev server + src/qa.js shot mode)
// and saves 1920x1080 PNGs into store-assets/out/.   node make-shots.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9998;
const SPEC = process.env.SHOTS || 'circuit:7,canyon:11,harbor:16,alpine:13';
const OUT = 'store-assets/out';
fs.mkdirSync(OUT, { recursive: true });
let done;
const finished = new Promise((r) => (done = r));
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
    res.end('ok');
    try {
      for (const s of JSON.parse(body).shots) {
        const file = path.join(OUT, `screenshot-${s.track}.png`);
        fs.writeFileSync(file, Buffer.from(s.png.split(',')[1], 'base64'));
        console.log('saved', file);
      }
    } catch (e) { console.error('bad upload', e.message); }
    done();
  });
});
await new Promise((r) => server.listen(PORT, r));
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-shot-'));
const url = `http://localhost:5173/?qa=${encodeURIComponent(`http://localhost:${PORT}/s`)}&shot=${SPEC}`;
const child = spawn(CHROME, ['--headless=new', `--user-data-dir=${prof}`, '--no-first-run', '--hide-scrollbars', '--force-device-scale-factor=1',
  '--window-size=1920,1080', '--autoplay-policy=no-user-gesture-required', url], { stdio: 'ignore' });
await Promise.race([finished, new Promise((r) => setTimeout(r, 240000))]);
child.kill();
server.close();
setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* still locked */ } process.exit(0); }, 1500);
