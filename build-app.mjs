// Builds the Turbo Circuit store app (Capacitor).
//   node build-app.mjs debug   SERVER_URL=http://<pc-ip>:3001   -> app-debug.apk (test ads, LAN test server allowed)
//   node build-app.mjs release SERVER_URL=https://<server>       -> app-release.aab (Play upload; signed if android/keystore.properties exists)
// Optional env: ADMOB_APP_ID, VITE_ADMOB_ANDROID_INTERSTITIAL, VITE_ADMOB_ANDROID_REWARDED (else Google's test ads).
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const mode = process.argv[2] === 'release' ? 'release' : 'debug';
const server = process.env.SERVER_URL || '';
if (mode === 'release' && !/^https:\/\//.test(server)) {
  console.error('Release builds need SERVER_URL=https://<your deployed game server> (online play is blocked over http).');
  process.exit(1);
}
const run = (cmd, opts = {}) => { console.log('> ' + cmd); execSync(cmd, { stdio: 'inherit', ...opts }); };

// 1. Capacitor config: debug may reach a plain-HTTP test server on the LAN; release may not
const cfgFile = 'capacitor.config.json';
const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
cfg.android.allowMixedContent = mode === 'debug';
fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n');

// 2. web build for the app (no CrazyGames SDK, AdMob platform)
run(`node node_modules/vite/bin/vite.js build --config ${fs.existsSync('vite.config.mjs') ? 'vite.config.mjs' : 'vite.config.js'}`, {
  env: { ...process.env, VITE_TARGET: 'app', VITE_SERVER_URL: server },
});

// 3. copy into the native project
run('npx cap sync android');

// 4. Gradle
const gradleProps = process.env.ADMOB_APP_ID ? ` -PADMOB_APP_ID=${process.env.ADMOB_APP_ID}` : '';
const task = mode === 'release' ? 'bundleRelease' : 'assembleDebug';
const gradlew = process.platform === "win32" ? `"${path.resolve("android", "gradlew.bat")}"` : "./gradlew";
run(`${gradlew} ${task}${gradleProps} --console=plain`, { cwd: path.resolve("android"), shell: true });

const out = mode === 'release'
  ? 'android/app/build/outputs/bundle/release/app-release.aab'
  : 'android/app/build/outputs/apk/debug/app-debug.apk';
fs.mkdirSync('app-builds', { recursive: true });
const dest = path.join('app-builds', mode === 'release' ? 'turbo-circuit-1.1.0.aab' : 'turbo-circuit-1.1.0-debug.apk');
fs.copyFileSync(out, dest);
console.log(`\nbuilt ${dest} (${(fs.statSync(dest).size / 1048576).toFixed(1)} MB)`);
