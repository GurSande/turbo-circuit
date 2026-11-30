# Turbo Circuit 1.1.0 — 3D arcade racing for CrazyGames (Three.js + authoritative multiplayer)

**Release documents:** [DEPLOY.md](DEPLOY.md) (deployment), [.env.example](.env.example) (configuration), [TESTING_REPORT.md](TESTING_REPORT.md) (QA results), [CRAZYGAMES_SDK.md](CRAZYGAMES_SDK.md) (SDK integration), [PUBLISHING_CHECKLIST.md](PUBLISHING_CHECKLIST.md) (remaining steps). The game is **not published or approved**: deployment, CrazyGames submission and review are separate steps.

## Tracks (1.1)

Four circuits, each with its own layout and scenery. All are generated in code, so there is nothing extra to download.

| Track | Setting | Length | Character | Bot best lap |
|---|---|---|---|---|
| **Turbo Circuit** | Grand Prix park, day | 1.73 km | The classic: city skyline, grandstands, fast back section | 43.8 s |
| **Red Rock Canyon** | Desert, afternoon | 1.90 km | Long straights and fast sweepers between red mesas and cacti | 46.6 s |
| **Sunset Harbor** | Island coast, sunset | 2.02 km | Technical: tight hairpins, palm-lined straights, surrounded by sea | 57.8 s |
| **Alpine Pass** | Snowy mountains, winter | 1.76 km | Flowing bends through snowy pines and chalets, chicane before the line | 47.9 s |

- **Choosing a track**
  - Offline: pick it with the arrows on the Time Trial / Practice setup screen; the game loads
    it (about 1 s) when you press Start.
  - Private rooms: the host picks it in the lobby.
  - Public Quick Race: prefers your last track, or joins any open race.
  - The game remembers the last track you drove.
- **Records:** time-trial leaderboards, best-lap splits and the ghost car are kept **per track**.
  Records from before 1.1 belong to Turbo Circuit.
- **Fairness:** the server runs every room on that room's own track geometry. Offline time
  trials are checked against each track's own lap-time floor (about 81% of the fastest bot lap).
- **Adding a track:**
  1. Add an entry to `src/tracks.js`: control points starting `[0,-60], [0,…]` (the start
     straight), a theme and a `minLap`.
  2. Check the layout with a corner radius of at least 25 m and non-neighbouring sections at
     least 65 m apart.
  3. Run `npm run test:gameplay`, which drives every car on every track.

## Cars

| Category | Car | Price | Unlock | Character | Bot lap* |
|---|---|---|---|---|---|
| Starter | Pico S | free | — | City car, two-tone roof | 46.1 s |
| Starter | Kestrel RS | free | — | Rally hatch, roof lights | 45.1 s |
| Sports | Vortex GT | 1,500 | Lvl 2 | Balanced GT | 43.7 s |
| Sports | Sierra GTS | 2,000 | Lvl 2 | Long-hood coupe, ducktail | 43.6 s |
| Muscle | Brute V8 | 2,500 | Lvl 3 | Stripes, hood scoop, quad exhaust | 43.5 s |
| Muscle | Bandit 70 | 3,200 | Lvl 4 | 70s fastback, best straight-line speed of the muscle cars | 43.6 s |
| Supercar | Zephyr R | 6,000 | Lvl 6 | Low hypercar, race wing | 42.5 s |
| Supercar | Nova X | 7,500 | Lvl 7 | Mid-engine wedge, side intakes | 42.4 s |

*Simulated lap of Turbo Circuit (unit test). Higher tiers are faster, but the whole field is within
~3.7 s/lap so mixed online races stay competitive. The garage shows measured top speed, 0–100 and grip.

## Customisation and economy

- **Slots:** colour (14), paint finish (gloss / metallic / matte / pearl / chrome), wheel style
  (stock + 5), rim colour (7), spoiler (stock / none / lip / ducktail / GT wing / race wing), decals
  (number, twin stripes, checker, speed livery, flames). Previews are live in the 3D garage; owned
  parts apply instantly and paid parts need a confirmed purchase.
- **Coins:** online race rewards (paid by the server into your profile), daily login rewards
  (7-day streak: 100 → 600), and capped offline rewards for Time Trial / Practice.
- **Spending:** cars (some also need a minimum level) and cosmetics. **No real-money purchases.**
- **Server authority:** profiles live on the game server (`server/src/store.js`, `economy.js`). Prices,
  level gates, ownership, loadouts, daily streaks and rewards are validated there, so a client can't
  set coins or prices. Offline results are plausibility-checked and capped at 400 coins/day.
  See [DEPLOY.md](DEPLOY.md) for the persistent storage that profiles need.

## Race modes

| Mode | Where | What |
|---|---|---|
| Quick Race | online | Public matchmaking, 2–8 racers, power-ups on |
| Private Room | online | Room code, host picks laps and power-ups, ready check |
| Practice | offline | Unlimited laps, lap times, checkpoint splits, optional power-ups |
| Time Trial | offline | 1/3/5 laps vs your records, ghost of your best lap, splits, top-5 board; power-ups off |

All modes use the same 30 Hz simulation ([src/sim.js](src/sim.js)): starting grid, countdown and
start lights, 8 ordered checkpoints per lap, finish-line detection, race timer, live positions.
Online, the server decides positions, laps, finish order, statistics and rewards.

## Power-ups (optional, balanced)

- **Nitro:** drive through a canister (3 rows on track, per-player respawn after 10 s) to hold one
  charge, then fire it with `N` / `Shift` / NITRO for 2.5 s of full boost.
- **Speed boost pads:** 1.2 s boost at 80 % power on the straights.
- **Drift boost:** hold a real drift for at least 0.6 s, then straighten out for up to 1.5 s at 60 %.
- **Balance:** a boost adds engine pull, but top speed is capped at +15 % (verified by tests).
  Pickups are per player, so nobody can deny them to others. Nitro can't be fired without a
  collected charge. Power-ups are always off in Time Trial.

## Results and rewards

The results screen shows final position, names, completion times and gaps, fastest lap, your
statistics (best and per-lap times, top and average speed, drift time, collisions, boosts used) and
rewards (coins and XP), with **Play Again** and **Return to Lobby** (offline: Main Menu). Online
rewards are computed by the server; the wallet (coins / XP / level) is stored in this browser.

Browser-based 3D arcade circuit racer built with Three.js (r170) + Vite 5. Everything
(cars, 1.7 km circuit, scenery, textures, audio) is generated procedurally, so the build
has no binary assets: about 180 KB gzipped. Fonts (Rajdhani, Russo One) load from Google Fonts
with system-font fallbacks.


## CrazyGames SDK and ads (Phase 7)

The CrazyGames SDK v3 (`https://sdk.crazygames.com/crazygames-sdk-v3.js`) is loaded in
`index.html` and wrapped by `src/platform.js`. Every call is guarded, so the game runs the same
in all of these cases:

- the SDK script is blocked or offline;
- the domain isn't CrazyGames (the SDK reports `disabled`);
- ads are unavailable: adblock, no fill, cooldown, or Basic Launch.

| SDK feature | Where |
|---|---|
| `init`, `loadingStart` / `loadingStop` | Loading screen (the SDK starts while the 3D scene is built) |
| `gameplayStart` / `gameplayStop` | Sent every frame from "is the player racing" (countdown + race); stops on pause, results, menus and during ads |
| `happytime` | Winning an online race; beating your time-trial record |
| Midgame ad | Only after a finished race, when you press **Play Again**. Never from menu buttons, never during a race. At most one every 3 minutes, and not right after a rewarded ad |
| Rewarded ad: bonus | Results screen: **Watch ad · double coins** (optional) |
| Rewarded ad: cosmetic | Garage → Customize: three featured parts a day can be unlocked **free with an ad** or bought with coins |
| Audio | Muted only once an ad starts, restored on finish or error. The platform's `muteAudio` setting overrides in-game volume |
| User module | Settings → Account: **Log in with CrazyGames** (only on the player's own click). The server verifies the token (RS256, published keys, `gameId` check) and links progress to the CrazyGames user id. The CrazyGames username is used in races |
| Multiplayer rooms | `updateRoom` keeps a private lobby joinable through CrazyGames; the copy button copies the platform invite link; invite links and instant-multiplayer launches go straight into a room; `leftRoom` on leaving |

**Fairness:**

- Ads only give coins or cosmetics, never XP, so the level gates on faster cars still apply.
- Everything an ad gives can also be earned by playing.
- No ad ever interrupts a race. The client refuses an ad while racing, and the server keeps
  anyone in an ad break out of a starting public race.

**Reward validation:** the reward is paid only after the SDK's `adFinished`, through a server
offer/claim:

- a one-time offer, claimed 4 s to 5 min after it is issued;
- the amount is decided by the server;
- daily and cooldown limits.

CrazyGames has no server-side ad receipt, so these limits bound what a modified client could
get; they can't prove an ad was watched.

**Testing on localhost:** `npm run dev` runs the SDK in its `local` mode, with overlay test ads
and a demo user. Useful URL parameters:

- `?muteAudio=true`
- `?user_response=logged_out`
- `?user_account_available=false`
- `?useLocalSdk=true` (on another host)

The real ad flow can only be tested in the CrazyGames Developer Portal preview / QA tool after
uploading. See DEPLOY.md for the checklist.

## Audio and effects (Phase 6)

All sound is synthesised at runtime with the Web Audio API. There are no sample files, so the audio is entirely original.

- **Engine:** two saw oscillators plus a sub square, soft-clipped and filtered, with firing-rate tremolo, a rumble layer, a dip on each gear shift and backfires when you lift off at high revs.
- **Tyres and surface:** screech, a pulsing drift layer, brake squeal, wind at speed and gravel when off-road.
- **One-shots:** collisions (scaled by impact), nitro ignition, boost pads, drift boost, pickups, countdown beeps and a GO chord, victory and finish stings, and menu click, hover, back, buy and error sounds.
- **Music:** a step sequencer (Am–F–C–G) with a calm menu theme and a faster race theme that ducks under the engine.

Visual effects:

- tyre and drift smoke;
- skid marks;
- exhaust puffs;
- dust off-road;
- nitro flames and embers;
- backfire flashes;
- collision sparks at the contact point;
- smoothly fading brake lights;
- motion-blurred wheels at speed;
- speed lines above 130 km/h;
- a nitro edge glow and FOV kick.

**Multiplayer:** remote cars show the same effects. They are derived from fields already in each snapshot (slip, drift, flags for brake/off-road/boost, impact, and event bits for nitro and pickups), so the effects add **no network traffic**. Collision and nitro sounds from other cars are scaled by distance.

**Mobile:** particle counts, emission rate and skid-mark length scale with the quality preset, and the low preset also drops exhaust puffs:

| Preset | Smoke | Glow | Skid segments | Emission rate | Exhaust puffs |
|---|---|---|---|---|---|
| Low | 110 | 70 | 400 | 35% | off |
| Medium | 220 | 140 | 700 | 70% | on |
| High | 380 | 240 | 1000 | 100% | on |

Particles use a single shader-points draw call per pool.

**Settings:**

- volume sliders for Master, Music, Effects and Engine;
- Quality;
- a camera distance slider;
- toggles for camera shake and speed effects.

## Run

```
npm install
npm run dev            # client on http://localhost:5173
npm run server:dev     # multiplayer server on http://localhost:3001 (short test timers)
npm run build:all      # client -> dist/, server -> server/dist/server.mjs
npm start              # production: server on :8080 also serving dist/
npm run test:mp        # 73-check multiplayer + economy suite (needs a running server)
node server/dist/unit.mjs   # 54 unit checks: race rules, power-ups, car balance, economy, storage
```

In dev, the client finds the server at `<same host>:3001`. For production and hosting
(HTTPS/WSS, Render, Fly.io, VPS, CrazyGames) see [DEPLOY.md](DEPLOY.md).

## Multiplayer

- **Architecture:** authoritative Node.js + Socket.IO server ([server/src](server/src)). Clients send
  only inputs at 30 Hz. The server simulates every car with the same code as the browser
  ([src/sim.js](src/sim.js), [src/physics.js](src/physics.js), [src/track.js](src/track.js)) and sends
  30 Hz snapshots.
- **Netcode** ([src/multiplayer.js](src/multiplayer.js)): your own car is predicted locally and
  reconciled by rewinding to the server state and replaying unacknowledged inputs. Other cars are
  interpolated ~110 ms in the past. Measured prediction error is about 1 mm with up to 240 ms round trip.
- **Rooms:** Quick Match (public matchmaking, 2–8 players: waits 20 s for more once 2 are in,
  3 s if everyone is ready, instant at 8), private rooms with 6-character codes, ready status,
  host start and laps, leave, host hand-over. If you disconnect or reload the page, your seat is
  kept for 30 s.
- **Anti-cheat:** server-side movement, 8 ordered checkpoints per lap, server lap counting and
  finish order. Input validation, rate limits, and kicks for malformed or flooded input.

> **Windows note:** this folder lives under `Documents`, which has *Controlled Folder Access*
> enabled. That blocks `node`/`npm` from writing `node_modules` or `dist` here. Either allow
> `node.exe` in Windows Security > Ransomware protection > Allow an app, or use the tooling copy
> at `C:\Users\sande\dev-tooling\water-racing-game` (deps installed there):
> `node C:/Users/sande/dev-tooling/water-racing-game/node_modules/vite/bin/vite.js --config C:/Users/sande/dev-tooling/water-racing-game/vite.config.mjs`
> (add `build` after `vite.js` to build; output goes to `dev-tooling/water-racing-game/dist`).

## Screens

Multiplayer: hub (nickname, Quick Match, Create room, Join by code) → Lobby → Countdown → Race → Results → back to the lobby.

Loading → Main menu (Play, Multiplayer, Garage, Settings, quick volume) →
Race setup (track card, laps, car) → Countdown → Race → Pause (resume, restart, settings, menu) →
Results. The Garage is a separate 3D showroom scene (turntable, studio lights, neon). Drag to rotate,
scroll/pinch to zoom, arrows to browse, swatches to paint, Select to race it.

## Cars

| Car | Speed | Accel | Handling | Character |
|---|---|---|---|---|
| Vortex GT | 7 | 7 | 7 | Balanced grand tourer |
| Brute V8 | 8 | 9 | 5 | Muscle car, stripes, hood scoop, quad exhaust |
| Zephyr R | 10 | 7 | 8 | Low hypercar, big wing, full-width tail bar |
| Kestrel RS | 6 | 8 | 10 | Rally hot hatch, roof lights, door number |

Stats map to real physics differences (`CAR_TYPES[].physics` in `src/car.js`, merged over
`CAR_SPEC` in `src/physics.js`). In a 1-lap bot test all four finish within ~3.5 s of each other.

## Graphics presets (Settings → Quality)

| Preset | Resolution | Shadows | Post-processing |
|---|---|---|---|
| Low (phones default) | 1× | off (blob shadow) | off |
| Medium | up to 1.5× | soft PCF | off |
| High (desktop default) | up to 2× | soft PCF, texel-snapped | MSAA HDR, bloom, grade, vignette |

If a race runs under ~45 fps the game steps down resolution, then post-processing, then shadows.

## Controls

| Desktop | Action |
|---|---|
| W / ↑ | Accelerate |
| S / ↓ | Brake, then reverse |
| A D / ← → | Steer |
| Space | Handbrake / drift |
| C | Cycle camera (Chase, Far Chase, Hood, Top Down) |
| + / − / mouse wheel | Camera distance |
| R | Reset onto the track |
| P / Esc | Pause (Esc also goes back in menus) |
| M | Mute |
| Enter | Confirm (menu → setup → start) |

Touch devices show on-screen steering (slide your thumb between ◀ ▶), GAS, BRAKE and DRIFT.

## Code map

| File | Role |
|---|---|
| `src/main.js` | Bootstrap |
| `src/game.js` | Renderer, cloud sky, lights, quality presets, navigation/state machine, race rules, fixed-step loop |
| `src/garage.js` | 3D showroom scene and its orbit/drag/pinch controls |
| `src/postfx.js` | Bloom + colour grade + vignette composer (High preset) |
| `src/tracks.js` | Track catalogue: layouts, themes, lap-time floors (shared by client and server) |
| `src/track.js` | Track builder for any layout + theme: spline road/kerbs/gravel/barriers, start gantry + lights, grandstands, pits, control tower, billboards, footbridge, braking boards, chevrons, themed trees / cacti / palms, buildings / mesas / chalets, island + sea, hills |
| `src/car.js` | Car catalogue and procedural car builder (body, cabin, glass, lights, spoilers, wheels, extras) |
| `src/physics.js` | Arcade vehicle model and wall/obstacle collision |
| `src/camera.js` | Follow camera modes, zoom, speed FOV, shake, menu framing |
| `src/controls.js` | Keyboard + multi-touch input |
| `src/ui.js` | HUD, menus, garage panel, settings, results |
| `src/audio.js` | Synthesised audio: layered engine with gear shifts, tyre screech, drift, brakes, wind, gravel, nitro, collisions, countdown, victory, UI sounds, menu and race music; master / music / engine / effects buses |
| `src/effects.js` | Particle effects (tyre and drift smoke, exhaust, dust, nitro embers, backfires, collision sparks) and skid marks, with per-quality budgets |
| `src/speedfx.js` | Screen-space speed lines and nitro edge glow |
| `src/textures.js` | Canvas-generated textures |
| `src/sim.js` | Shared deterministic race simulation, power-ups, pickups, wire format, checkpoint/lap rules, rewards (client + server) |
| `src/localrace.js` | Offline modes: Time Trial (ghost, splits, leaderboard) and Practice |
| `src/catalog.js` | Shared economy catalog: car prices and unlock levels, cosmetics, daily rewards, levels |
| `src/account.js` | Client account: credentials, cached profile, server-validated actions, offline claim queue |
| `src/garageui.js` | Garage screens (cars, customise, stats, purchases) and the daily reward screen |
| `server/src/economy.js` | Authoritative economy rules (purchases, loadouts, daily, race and offline rewards) |
| `server/src/store.js` | Persistent profile store (atomic JSON file, hashed secrets) |
| `src/powerups.js` | Boost pad and nitro canister visuals |
| `server/test/unit.mjs` | Unit tests for race rules and power-ups |
| `src/net.js` | Socket.IO client wrapper, clock sync, ping |
| `src/multiplayer.js` | Online session: lobby flow, prediction/reconciliation, interpolation, name tags |
| `src/config.js` | Server URL (`VITE_SERVER_URL`), HTTPS/WSS check |
| `src/platform.js` | CrazyGames SDK v3 wrapper (init, gameplay events, ads, user, rooms) with safe fallbacks |
| `src/ads.js` | Ad placement rules: midgame between races, rewarded bonuses, in-race guard |
| `server/src/cgauth.js` | Verifies CrazyGames user tokens (RS256, JWKS + legacy key, gameId) |
| `server/src/origin.js` | Allowed origins for CORS and WebSocket upgrades |
| `server/test/capacity.mjs` | Capacity benchmark (rooms × tick cost × bandwidth) |
| `server/src/index.js` | HTTP (health + static client) and Socket.IO server, 30 Hz tick loop |
| `server/src/rooms.js` | Rooms, matchmaking, authoritative simulation, anti-cheat |
| `server/test/loadtest.mjs` | Multiplayer test suite (`--prediction`, `--powerups`, `--economy`, `--ads`, `--join CODE --count n`) |
| `server/build.mjs` | esbuild bundler for server + test |
