# Deploying Turbo Circuit online (HTTPS / WSS)

Online multiplayer only works for real players once the Node.js game server runs on a public
host with TLS. **Until it is deployed, multiplayer has only been verified on localhost.**

## What gets deployed

| Piece | Built by | Output |
|---|---|---|
| Game client (static files) | `npm run build` (Vite) | `dist/` |
| Multiplayer server (single file, deps bundled) | `npm run server:build` (esbuild) | `server/dist/server.mjs` |

The server can also serve the client (`STATIC_DIR=dist`), which is the simplest setup:
one URL, one certificate, and the client connects to its own origin (`wss://<host>/socket.io/`).

Configuration lives in environment variables; see [.env.example](.env.example).

## Player progression data (important)

Coins, XP, owned cars and cosmetics, and daily streaks are stored by the server in
`$DATA_DIR/profiles.json` (default `./data`, or `/data` in the Docker image). The file is written
atomically every 2 s and on shutdown. **`DATA_DIR` must be on persistent storage**, or every
redeploy wipes all players' progress:

- **Render:** add a Disk (e.g. 1 GB) mounted at `/data` to the web service (needs a paid plan).
- **Fly.io:** `fly volumes create turbo_data --size 1` and add to `fly.toml`:
  `[mounts] source = "turbo_data"  destination = "/data"`.
- **VPS:** set `DATA_DIR=/opt/turbo-circuit/data` and include it in backups.

Accounts are anonymous: the browser keeps an account id plus secret in localStorage, and the server
stores only a SHA-256 hash of the secret. Clearing browser data loses access to that account (there
is no login or recovery yet). One JSON file comfortably handles thousands of players; move to a
database before scaling beyond one server.

## Requirements for the host

- **WebSockets** on a long-running process (not serverless functions).
- **One instance.** Rooms and races live in the server's memory. Two instances behind a load
  balancer would split players between them. If you ever need more, run several independent
  servers (e.g. one per region) rather than scaling one horizontally.
- **Always on.** Free tiers that sleep will drop races in progress.
- **TLS.** Browsers block `ws://` from an `https://` page, so use `https://` + `wss://`.
  Render, Fly.io and Railway terminate TLS for you; on a VPS use Caddy (below).

## Capacity planning

Measured with `node server/dist/capacity.mjs`, which runs full 8-player rooms (all racing, one
input per player per tick) through the real `RoomManager` on one CPU core of a desktop PC
(Windows, AMD laptop CPU). The benchmark fakes the sockets, so network encoding isn't included.
Tick times varied between runs depending on other load on the machine; the table shows the
**worst** run:

| Rooms racing | Players | Tick avg / p99 (budget 33 ms) | One core used | Snapshot traffic out |
|---|---|---|---|---|
| 10 | 80 | 1.4 / 5.6 ms | 4 % | 16 Mbit/s |
| 25 | 200 | 3.2 / 5.6 ms | 10 % | 41 Mbit/s |
| 50 | 400 | 6.5 / 9.4 ms | 19 % | 81 Mbit/s |
| 100 | 800 | 12.2 / 16.2 ms | 37 % | 162 Mbit/s |

- **Bandwidth.**
  - Each racing player receives about **203 kbit/s** (~25 KB/s): 30 snapshots per second at
    about 86 bytes per car.
  - Phase 8 cut this by 20% (from 255 kbit/s). Each car's power-up state is now sent only to
    its owner instead of to everyone.
  - A 3-lap, 8-player race of about 3 minutes sends about 37 MB in total. Check your host's
    egress allowance and price.
- **CPU.** Socket.IO encoding and sending add CPU on top of the simulation; expect roughly 2–3×
  the tick numbers above on a real host.
- **Defaults** fit one shared vCPU with headroom:
  - `MAX_ROOMS=60` (480 racers), `MAX_CONNECTIONS=800` and `MAX_PER_IP=24` (schools and
    families share an IP).
  - When a limit is hit, new players get "server is full, try again in a minute" instead of a
    broken game.
  - Raise the limits only after watching `/health` under real load.
- **Monitor `/health`:** it reports rooms, racing rooms, sockets, memory, and the tick average,
  p99 and overrun count.
  - If `tick.p99Ms` approaches 33, or `overruns` keeps growing, the instance is overloaded.
    Lower `MAX_ROOMS` or move to a bigger instance.
- **Scaling out:** add independent instances per region (see "One instance" above). Don't
  load-balance one game across instances.

## Option A: Render (simplest)

1. Push this folder to a GitHub repository.
2. On Render: **New → Blueprint**, pick the repo. It reads `render.yaml`
   (Docker build, health check `/health`, one instance).
3. When the URL is known (e.g. `https://turbo-circuit.onrender.com`), set `CORS_ORIGIN` to it.
4. Open the URL; Multiplayer should show **Online**.

## Option B: Fly.io

```
fly launch --copy-config --no-deploy
fly deploy
fly status
```

`fly.toml` keeps one machine always running and forces HTTPS. Change `app` and `CORS_ORIGIN`.

## Option C: Your own VPS (Ubuntu) with Caddy

```
# build locally (or on the server)
npm install
npm run build:all
# copy server/dist/server.mjs, dist/ and .env to /opt/turbo-circuit on the VPS:
#   /opt/turbo-circuit/server.mjs, /opt/turbo-circuit/public/, /opt/turbo-circuit/.env
#   with STATIC_DIR=/opt/turbo-circuit/public and PORT=8080
sudo cp deploy/turbo-circuit.service /etc/systemd/system/
sudo systemctl enable --now turbo-circuit
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile   # edit the domain first
sudo systemctl reload caddy
```

Point your domain's DNS A record at the VPS first; Caddy then gets a Let's Encrypt certificate
automatically and proxies both HTTPS and WSS.

## Hosting the client on CrazyGames (separate from the server)

1. Deploy the server (A, B or C) and note its **https** URL, e.g. `https://race.example.com`.
   CrazyGames serves games over HTTPS, and browsers block `ws://` / `http://` connections from
   an HTTPS page. A build with an `http://` server URL logs an error and says online play is
   misconfigured.
2. Build the client pointing at it:
   ```
   VITE_SERVER_URL=https://race.example.com npm run build
   ```
3. On the server set:
   - `CORS_ORIGIN=https://*.crazygames.com,https://crazygames.com`. The origin is also checked
     on the WebSocket upgrade. If CrazyGames serves the game from another origin, it appears in
     the browser console as a blocked connection; add it.
   - `CG_GAME_ID=<your game id>`, shown in the Developer Portal under the game name. It is needed
     for "Log in with CrazyGames": the server verifies the SDK's RS256 token against CrazyGames'
     published keys and requires this game id. Without it, login linking is refused politely and
     guests keep playing.
   - `TRUST_PROXY=1` when behind Render, Fly or Caddy.
4. Zip and upload `dist/` in the Developer Portal. Use the **Preview / QA tool** there; it is
   the only place the real ad flow and real user tokens can be tested. Also select "Progress
   save" if asked: progress is stored on this server, keyed to the CrazyGames user id once the
   player logs in.

### What to check in the CrazyGames QA tool

- **Loading:** `loadingStart` / `loadingStop` fire around the loading screen.
- **Gameplay events:** `gameplayStart` fires when a race countdown begins, and `gameplayStop`
  fires on pause, results and menus.
- **Midgame ad:** appears only after a finished race, when you press **Play Again**. It never
  appears from a menu button or during a race, and audio is muted only while the ad plays.
- **Rewarded ads:**
  - **Double coins** (results screen) and **Get … free** (garage, today's three featured parts)
    pay only after the ad finishes.
  - On an ad error or no fill, nothing is paid and the game continues.
  - The buttons are hidden when ads aren't available (adblock, Basic Launch, daily limit
    reached).
- **Mute setting:** CrazyGames' `muteAudio` setting silences the game, overriding in-game volume.
- **Invites:** in a private lobby, the copy button copies the CrazyGames invite link, and
  opening that link joins the room. The room stays joinable only while the lobby is open.

The local equivalent is `npm run dev` on `localhost`. The SDK then runs in its `local`
environment: demo ads appear as an overlay, and getUser returns a demo user whose token has
gameId `yourGameId`. Set `CG_GAME_ID=yourGameId` on a local server to test login linking with
it. That demo token verifies against CrazyGames' real legacy public key.

## Verifying a deployment

```
curl https://race.example.com/health
# {"ok":true,"uptime":...,"tickRate":30,"rooms":0,"players":0,"connected":0}

# Full multiplayer test suite against the live server (12 clients), 2/4/8-player races, latency and ad checks.
# Use short timers on a test deployment: PUBLIC_LAPS=1 MM_WAIT_MS=6000 RESULTS_MS=4000
npm run server:build
SERVER_URL=https://race.example.com node server/dist/loadtest.mjs 12
SERVER_URL=https://race.example.com node server/dist/loadtest.mjs --prediction
SERVER_URL=https://race.example.com node server/dist/loadtest.mjs --ads
SERVER_URL=https://race.example.com node server/dist/loadtest.mjs 8 --matrix
```

Then do a real cross-network check: two people on different networks (for example one on mobile
data) Quick Match into the same race, watch each other drive, and finish.

## Security notes

- The server is authoritative: clients send only inputs (`[seq, throttle, brake, steer, handbrake]`).
  Position, collisions, checkpoints (8 per lap, in order), laps, finish order and times are
  computed on the server. Clients have no message that can set them.
- Inputs are validated and clamped. The server consumes exactly one input per 30 Hz tick, so
  flooding gains nothing. Malformed or excessive input gets the client kicked.
- Lobby actions are rate-limited, names are sanitised, car / paint IDs are whitelisted, and
  messages are capped at 16 KB.
- Restrict `CORS_ORIGIN` in production (don't leave it at `*`). The origin is checked for
  polling **and** WebSocket upgrades (CORS alone doesn't cover WebSockets).
- Connection limits: `MAX_CONNECTIONS`, `MAX_PER_IP`, and `EVENTS_PER_SEC` (a flood guard on
  non-input events). Refused clients get a `server_error` with a readable reason.
- **Graceful errors:**
  - One room throwing an exception is closed on its own, and its players are told; the rest of
    the server keeps running.
  - On SIGTERM (redeploys) clients are told "server restarting", profiles are flushed, and
    clients reconnect automatically with backoff.
  - An uncaught exception saves profiles and exits so the host restarts the process.
- **Ad rewards:**
  - CrazyGames gives no server-side receipt for a watched ad, so a claim can't be proven
    cryptographically.
  - The server limits what a scripted client could get:
    - the reward needs a one-time offer issued before the ad;
    - it must be claimed between 4 s and 5 min after the offer;
    - the amount is decided by the server;
    - double-coins is capped at 250 per race, there is a 20 s cooldown, 10 bonuses per day, and
      3 free cosmetics per day;
    - ads never give XP, so car level gates can't be skipped.
- **Names** are filtered for profanity, including letter swaps. The game has no chat. A logged-in
  player's CrazyGames username replaces the typed name.
