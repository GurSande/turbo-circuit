# Turbo Circuit 1.1.0: testing report (Phase 8 QA + 1.1 tracks)

Date: 30 November 2026. All tests ran on one Windows 11 PC (AMD Radeon integrated graphics)
against a **local** game server. The game is **not deployed, not submitted to CrazyGames, and not
approved**. Results on real players' devices and networks, and on CrazyGames itself, still have
to be checked (see [PUBLISHING_CHECKLIST.md](PUBLISHING_CHECKLIST.md)).

Raw logs for every run are in `test-logs/` in the release package.

## Summary

| Suite | Command | Result |
|---|---|---|
| Gameplay (driving, steering, braking, drifting, collisions, checkpoints, laps, completion) | `npm run test:gameplay` | **31/31** |
| Unit (race rules, power-ups, economy, ad rewards, CrazyGames tokens, origins, name filter) | `npm run test:unit` | **87/87** |
| Online: full suite, 12 clients (private + public rooms, anti-cheat, reconnection, economy, power-ups, ads) | `loadtest.mjs 12` | **86/86** |
| Online: 2, 4 and 8-player races to the finish | `loadtest.mjs 8 --matrix` | **18/18** |
| Online: prediction under 0 / 60 / 120 ms latency | `--prediction` | **3/3** |
| Online: power-ups | `--powerups` | **15/15** |
| Online: accounts and economy | `--economy` | **17/17** |
| Online: ads and server errors | `--ads` | **12/12** |
| Server crash, graceful restart, server full | `npm run test:crash` | **13/13** |
| Real browsers (Chrome, Edge, Firefox; desktop, phone and tablet sizes) | `browser-qa.mjs` (dev tooling) | **9/9 configurations** |
| Capacity benchmark | `npm run test:capacity` | See Performance |

The online suites ran against the final server build, after the Phase 8 network change described
under Performance.

## Version 1.1: four tracks

1.1 adds three tracks to Turbo Circuit. Every suite was re-run on the 1.1 build against a fresh,
isolated local server. Logs are in `test-logs/1.1/`.

| Suite | 1.0 | 1.1 |
|---|---|---|
| Gameplay (now also all 8 cars × 3 laps on **every** track) | 31/31 | **51/51** |
| Unit | 87/87 | **87/87** |
| Online: tracks (new: host track choice, validation, a 2-player race on each track, matchmaking preference, per-track offline lap floors) | — | **11/11** |
| Online: full suite, 12 clients (now includes the tracks scenario) | 86/86 | **97/97** |
| Online: 2 / 4 / 8-player races | 18/18 | **18/18** |
| Online: prediction (0 / 60 / 120 ms) | 3/3 | **3/3** |
| Online: power-ups | 15/15 | **15/15** |
| Online: economy | 17/17 | **17/17** |
| Online: ads and server errors | 12/12 | **12/12** |
| Server crash / restart / full | 13/13 | **13/13** |

Per-track results (bot driver, all 8 cars, 3 laps each, on the shared simulation the server
runs):

| Track | Length | Fastest bot lap | Best-lap spread across 8 cars | Anti-cheat lap floor | Online 1-lap race (2 bots) |
|---|---|---|---|---|---|
| Turbo Circuit | 1.73 km | 43.8 s | 1.1 s | 36 s (82%) | 47.9 / 48.1 s |
| Red Rock Canyon | 1.90 km | 46.6 s | 1.2 s | 38 s (81%) | 50.9 / 51.0 s |
| Sunset Harbor | 2.02 km | 57.8 s | 1.7 s | 47 s (81%) | 62.2 / 62.3 s |
| Alpine Pass | 1.76 km | 47.9 s | 1.2 s | 39 s (81%) | 52.2 / 52.3 s |

On every track, every car finishes, all checkpoints are passed in order, cars stay inside the
barriers, and 11–13 power-up pickups are laid out.

The 1-lap online times include the standing start, which is why they're slower than the best
laps.

**Download size:** the three tracks are generated in code, so the build grows only from 840 KB to
860 KB (JS 217 → 223 KB gzipped).

**Layout checks** (`check-track.mjs` in the dev tooling):

| Track | Tightest corner radius | Closest non-neighbouring sections |
|---|---|---|
| Turbo Circuit | 39 m | 79 m |
| Red Rock Canyon | 45 m | 75 m |
| Sunset Harbor | 26 m (hairpin) | 68 m |
| Alpine Pass | 26 m (chalet chicane) | 74 m |

**In the browser:**

- **Scenery:** checked visually on each new track: desert mesas and cacti; island with
  beach, sea and palms; snow, pines and chalets.
- **Load time:** switching tracks takes about **0.8–0.9 s**, behind the loading screen.
  The previous track's GPU resources are disposed.
- **End to end:** I picked Red Rock Canyon on the Time Trial setup screen and pressed Start.
  The game loaded the canyon, ran a 1-lap time trial, saved the record only under that track,
  and the server paid the reward under the canyon's lap floor.
- **Headless browsers:** the 9 configurations (section 3) were re-run on the 1.1 build:
  **9/9 PASS**, 0 errors, with load and frame times in the same range as 1.0. They use the
  default track at start-up; the other tracks were checked in the browser pane, not headless.

**Not tested for 1.1:**

- the new tracks on real phones (frame rate with the denser harbour palms or the canyon mesas);
- a real multiplayer session where the host changes track with players on slow connections.
  The track loads in the lobby before the race, but a very slow device could still be loading
  when a public race's countdown starts. The server doesn't wait: that player's car stays on
  the grid until their game has finished loading.

## 1. Gameplay

Run on the shared simulation (`src/sim.js`, `src/physics.js`), the same code the browser and the
authoritative server execute.

| Area | Result |
|---|---|
| Driving | All 8 cars accelerate, 0–100 km/h in 2.1–2.8 s. They reach 176–217 km/h and never exceed their cap (the fastest cars settle about 5% under their nominal cap because of air drag; the garage shows the measured value). Coasting slows gradually. Off-road slows the car (65 vs 200 km/h) |
| Steering | Left and right are symmetric (±0.62 rad in 1 s at speed). A stopped car doesn't spin. Releasing the wheel straightens the car |
| Braking | 108 km/h to standstill in 17.5 m / 1.2 s. Braking doesn't flip into reverse. Holding brake at a standstill reverses at up to 40 km/h |
| Drifting | Handbrake + steer starts a drift (drift 1.0), which recovers 0.9 s after release. A held drift pays a drift boost |
| Collisions | Driving flat out into the barriers for 12 s: the car never leaves the circuit (max 11.65 m from centre, wall at 13 m), 38 impacts registered, no NaN. Car-to-car: contact detected, cars separate and bounce, momentum conserved. 21 solid trackside obstacles |
| Checkpoints | Cutting the track, driving the wrong way, and teleporting along the track all fail to count laps or distance |
| Laps and completion | Every car completes a 3-lap race with all checkpoints in order. Best laps 43.8–44.9 s (spread 1.1 s, all above the 36 s anti-cheat floor) |
| Determinism | Same inputs give an identical result (required for client prediction) |

**Bug found and fixed:** reverse speed could overshoot its 40 km/h limit by a fraction of one
physics step (`src/physics.js`, now clamped like the forward top speed).

## 2. Multiplayer

| Requirement | Covered by | Result |
|---|---|---|
| 2-player race | `--matrix` | Starts, both finish, ranks 1–2 by time, rewards credited, both clients agree |
| 4-player race | `--matrix` | Same checks with 4 players: pass |
| 8-player race | `--matrix`, full suite | Same with 8 (a full room). Full suite: every snapshot has all 8 cars, identical world state on two clients, 30 snapshots/s, positions 1–8 unique |
| Private rooms | Full suite | 6-char codes, case-insensitive join, wrong code rejected, 9th player refused, only the host starts or changes settings, host migration, no joining after the countdown |
| Public matchmaking | Full suite, `--ads` | First 8 players share a room (9th+ go to a new one), a full room starts at once, everyone gets the same start time |
| Reconnection | Full suite | A dropped player is flagged to others, reconnects with the same token into the same seat, continues from the same spot, and finishes |
| Disconnection | Full suite, crash test | Leaving removes the player from the race and results. Public lobbies don't hold seats for absent players. Private seats are held for the 30 s grace period |
| Network latency | `--prediction` | 0 / 60 / 120 ms one-way: corrections median 0.001 m, max 0.002 m. Snapshot interpolation for remote cars is unchanged from Phase 3 |
| Server crashes | crash test | Hard kill mid-race: all clients notice and reconnect on their own, saved coins survive, the lost race is reported (no frozen screen), and a new race starts. Graceful restart: clients are told "server restarting" first, profiles are flushed, exit code 0, auto-reconnect, no double daily reward. Full server: polite "server is full" message. A crash inside one room closes only that room (code path in `RoomManager.tick`; not fault-injected in tests) |
| Anti-cheat (regression) | Full suite | Input flooding gives no speed (125 vs 123 km/h); malformed input gets the client kicked; event floods are cut off with a reason |
| Ads never interrupt a race | `--ads`, browser | A player in an ad break isn't put into a starting public race and can re-queue afterwards. The client refuses ads during a race |

## 3. Devices and browsers

Each configuration loads the dev build headless in a real installed browser with a throwaway
profile. It waits for the game, drives a practice race on the start straight, renders 120
frames, and records errors. The browser was in the CrazyGames SDK `local` environment.

| Configuration | Result | Quality | Load | Frame CPU avg / p95 | Draw calls | Triangles | Top speed | JS errors |
|---|---|---|---|---|---|---|---|---|
| Chrome 158, desktop 1366×768 | PASS | high | 4.0 s | 5.7 / 7.0 ms | 220 | 130k | 167 km/h | 0 |
| Chrome 158, desktop 1920×1080 | PASS | high | 5.1 s | 6.6 / 7.6 ms | 197 | 129k | 167 km/h | 0 |
| Chrome 158, desktop, medium | PASS | medium | 4.8 s | 5.0 / 6.2 ms | 230 | 134k | 167 km/h | 0 |
| Chrome 158, desktop, low | PASS | low | 4.7 s | 4.3 / 5.0 ms | 168 | 82k | 167 km/h | 0 |
| Edge 158, desktop 1366×768 | PASS | high | 5.5 s | 8.5 / 9.7 ms | 198 | 129k | 167 km/h | 0 |
| Firefox 161, desktop 1366×768 | PASS | high | 9.9 s | 15.3 / 19.0 ms | 184 | 140k | 167 km/h | 0 |
| Phone size, landscape 844×390, touch | PASS | low | 3.6 s | 5.0 / 6.0 ms | 168 | 58k | 167 km/h | 0 |
| Phone size, portrait 390×844, touch | PASS | low | 4.1 s | 4.4 / 5.9 ms | 162 | 47k | 167 km/h | 0 |
| Tablet size 1024×768, touch | PASS | low | 3.2 s | 5.0 / 6.2 ms | 164 | 58k | 167 km/h | 0 |

How to read this:

- "Frame CPU" is the time to simulate and draw one frame on this PC, headless. It is **not**
  the frame rate on a real device; 16.7 ms is the 60 FPS budget. Headless browsers don't
  present frames to a display, so real FPS couldn't be measured here.
- Earlier phases checked layouts at phone and tablet sizes in the browser pane, with
  screenshots.
- **The phone and tablet rows are desktop Chrome emulating the screen size, touch input and a
  mobile user agent.** They prove layout, touch detection, the automatic low preset and the
  absence of errors, not performance on real phone hardware.
- No real phone or tablet was measured during this QA pass.

**Not tested:**

- **Safari / iOS / iPadOS:** no Apple device or Safari is available on this PC. CrazyGames may
  disable games on Safari; check it in their QA tool.
- **Real low-end phones** (frame rate, heat, memory).
- **Chromebook with 4 GB RAM** (a CrazyGames requirement).

The game has an adaptive quality system: it lowers resolution, then post-processing, then
shadows below about 45 FPS. It was seen working: the 1920×1080, Edge and Firefox runs dropped
to 0.75 pixel ratio on their own. It hasn't been verified on slow real hardware.

## 4. Performance

| Item | Measured / done |
|---|---|
| Download | 3 files, 840 KB (JS 782 KB, 217 KB gzipped; CSS 47 KB; HTML 27 KB). No binary assets: all models, textures, sounds and music are generated at runtime |
| 3D models | Procedural low-poly geometry. 279 meshes, 22 of them instanced (trees, buildings, crowd, barriers). 47k–58k triangles on the phone preset, about 130k on desktop high. No change in Phase 8 |
| Textures | 36 canvas-generated textures, the largest 1024×256 and 512×512, about 17 MB of GPU memory including mipmaps. Nothing is downloaded, so file compression (KTX2/Basis) wouldn't reduce download size. No change in Phase 8 |
| Draw calls | 160–230 per frame (low → high: shadows and post-processing add passes). Already batched with instancing; not reduced further in Phase 8 |
| Network traffic | **Improved in Phase 8:** each car's power-up state is sent only to its owner. Snapshot traffic per racing player fell from 255 to **203 kbit/s (−20%)**, from 118 to 86 bytes per car per snapshot. Prediction accuracy is unchanged (verified above) |
| Loading time | 3.2–5.5 s in headless Chromium, 9.9 s in headless Firefox (includes CrazyGames SDK init and building the circuit). Not changed in Phase 8 |
| Frame-rate stability | Fixed 120 Hz physics and 30 Hz netcode, independent of display refresh rate. Adaptive quality as above. p95 frame CPU stays within 1.3× the average in every run |
| Server capacity | 100 full racing rooms (800 players): 4–12 ms per 30 Hz tick (budget 33 ms) on one core, depending on machine load. Defaults lowered to `MAX_ROOMS=60` / `MAX_CONNECTIONS=800` for a single shared vCPU (see DEPLOY.md) |

## 5. CrazyGames SDK (Phase 7, re-verified)

Tested in the SDK's `local` environment (v3.8.0):

- init, loading and gameplay events;
- rewarded ad, then a server-paid reward (coins and a cosmetic);
- midgame only on Play Again, after the 3-minute gap;
- mute only during ads, and the `muteAudio` override;
- login linking with the demo token, verified against CrazyGames' real legacy key;
- the guest, logged-out and accounts-unavailable cases;
- `disabled` environment (LAN address), missing SDK, adblock, unfilled, cooldown, ads disabled,
  and a silent SDK.

**Not tested:** real ad videos, real user tokens (JWKS `kid` path), invites and the platform's QA
checks. These need an upload to the CrazyGames Developer Portal.

## 6. Not tested yet (for you to run before or after launch)

1. A deployed server over HTTPS/WSS, and races between players on different networks
   (Wi-Fi + mobile data).
2. Safari / iOS, and real low-end Android phones and tablets.
3. The CrazyGames Preview / QA tool: ads, login, invites, mute, events.
4. Long-running soak (hours) and real-world peak load on the deployed host; watch `/health`.

## How to re-run

```
npm install
npm run server:build
npm test                                   # unit + gameplay + crash (starts its own server)
npm run server:dev                         # in another terminal (short test timers)
SERVER_URL=http://localhost:3001 npm run test:mp
SERVER_URL=http://localhost:3001 npm run test:matrix
SERVER_URL=http://localhost:3001 npm run test:prediction
SERVER_URL=http://localhost:3001 npm run test:ads
npm run test:capacity
```

The browser runs use a development-only probe (`src/qa.js`, loaded only by the dev server
with `?qa=<collector>`, never part of the production build).
