// Generates app icons, splash screens and store graphics in one headless Chrome run:
// store-assets/art.html draws them on canvases and posts PNGs back here.   node make-assets.mjs
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9997;
const RES = 'android/app/src/main/res';
const OUT = 'store-assets/out';
fs.mkdirSync(OUT, { recursive: true });

const jobs = [];
const add = (name, kind, w, h) => jobs.push({ name, kind, w, h });
const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [d, k] of Object.entries(dens)) {
  add(`${RES}/mipmap-${d}/ic_launcher.png`, 'icon', 48 * k, 48 * k);
  add(`${RES}/mipmap-${d}/ic_launcher_round.png`, 'round', 48 * k, 48 * k);
  add(`${RES}/mipmap-${d}/ic_launcher_foreground.png`, 'foreground', 108 * k, 108 * k);
}
const splash = { mdpi: [480, 320], hdpi: [800, 480], xhdpi: [1280, 720], xxhdpi: [1600, 960], xxxhdpi: [1920, 1280] };
for (const [d, [w, h]] of Object.entries(splash)) {
  add(`${RES}/drawable-land-${d}/splash.png`, 'splash', w, h);
  add(`${RES}/drawable-port-${d}/splash.png`, 'splash', h, w);
}
add(`${RES}/drawable/splash.png`, 'splash', 480, 320);
add(`${OUT}/play-icon-512.png`, 'icon', 512, 512);
add(`${OUT}/app-store-icon-1024.png`, 'icon', 1024, 1024);
add(`${OUT}/play-feature-graphic-1024x500.png`, 'feature', 1024, 500);

let done;
const finished = new Promise((r) => (done = r));
const server = http.createServer((req, res) => {
  if (req.method === 'GET') { // the page itself and the screenshot, served same-origin
    const isPage = req.url.startsWith('/art.html');
    res.writeHead(200, { 'Content-Type': isPage ? 'text/html; charset=utf-8' : 'image/png' });
    fs.createReadStream(isPage ? 'store-assets/art.html' : path.join(OUT, 'screenshot-canyon.png')).pipe(res);
    return;
  }
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
    res.end('ok');
    for (const a of JSON.parse(body)) {
      fs.mkdirSync(path.dirname(a.name), { recursive: true });
      fs.writeFileSync(a.name, Buffer.from(a.png.split(',')[1], 'base64'));
    }
    console.log(`wrote ${JSON.parse(body).length} images`);
    done();
  });
});
await new Promise((r) => server.listen(PORT, r));
fs.writeFileSync(`${RES}/values/ic_launcher_background.xml`, '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0D1322</color>\n</resources>\n');
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-art-'));
const url = `http://localhost:${PORT}/art.html?post=${encodeURIComponent(`http://localhost:${PORT}/a`)}&shot=${encodeURIComponent(`http://localhost:${PORT}/shot.png`)}&jobs=${encodeURIComponent(JSON.stringify(jobs))}`;
const child = spawn(CHROME, ['--headless=new', `--user-data-dir=${prof}`, '--no-first-run', '--allow-file-access-from-files', url], { stdio: 'ignore' });
await Promise.race([finished, new Promise((r) => setTimeout(r, 60000))]);
child.kill();
server.close();
setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* locked */ } process.exit(0); }, 1000);
