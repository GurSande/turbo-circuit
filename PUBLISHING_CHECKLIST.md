# Publishing checklist — Turbo Circuit on CrazyGames

**Status: not published, not submitted, not approved.** Everything below the line "You do" needs
your accounts (hosting, CrazyGames Developer Portal) and has not been done. Platform submission
and CrazyGames review are separate steps after this package.

## Done in this package

- [x] Production client build in `dist/`: 3 files, about 840 KB (217 KB gzipped JS), relative
      paths only. CrazyGames' limits are 50 MB initial download (20 MB mobile homepage) and
      1500 files.
- [x] SDK v3 loaded before the game code; init, loading, gameplay, ads, user and room calls
      wrapped and guarded. See [CRAZYGAMES_SDK.md](CRAZYGAMES_SDK.md).
- [x] The game works with no SDK, with SDK `disabled`, with adblock, and with unfilled or
      disabled ads (tested).
- [x] Midgame ads only between races; rewarded ads optional, clearly labelled, with non-ad
      alternatives; audio muted only while an ad plays; platform `muteAudio` respected.
- [x] No ad can start during a race, offline or online (client guard + server ad-break rule).
- [x] Rewarded claims validated server-side (one-time offer, timing window, server-set
      amounts, daily caps).
- [x] No custom fullscreen button, no external links or cross-promotion, no real-money
      purchases, no external login. "Log in with CrazyGames" is optional, never automatic, and
      guests can play.
- [x] English UI. Mouse/keyboard and touch controls. Landscape and portrait layouts.
- [x] Fixed-step physics (30 Hz ticks × 4 substeps), so behaviour doesn't depend on refresh
      rate.
- [x] Player names profanity-filtered (the only user-generated text; no chat).
- [x] Multiplayer server: WSS-ready, origin checks on polling and WebSocket upgrade, connection
      / per-IP / flood limits, graceful errors, crash recovery, persistent profiles.
- [x] Test results in [TESTING_REPORT.md](TESTING_REPORT.md).

## You do: 1. Deploy the multiplayer server (required for online play)

- [ ] Choose a host with persistent disk and WebSockets: Render (paid plan with Disk), Fly.io
      (volume), or a VPS + Caddy. Steps are in [DEPLOY.md](DEPLOY.md).
- [ ] Set environment variables (see [.env.example](.env.example)):
  - [ ] `DATA_DIR` on the persistent disk (e.g. `/data`)
  - [ ] `CORS_ORIGIN=https://<your-server-host>,https://*.crazygames.com,https://crazygames.com`
  - [ ] `CG_GAME_ID=<id from the Developer Portal>` (after step 3 creates the game)
  - [ ] `TRUST_PROXY=1` (behind Render / Fly / Caddy)
  - [ ] Keep `MAX_ROOMS`, `MAX_CONNECTIONS` and `MAX_PER_IP` at the defaults until `/health`
        shows real load
- [ ] `curl https://<server>/health` returns `{"ok":true,...}`.
- [ ] Run the test suites against the deployed server with test timers (DEPLOY.md, "Verifying a
      deployment"): `loadtest.mjs 12`, `--matrix`, `--prediction`, `--ads`.
- [ ] Real cross-network test: two or more people on different networks (one on mobile data)
      race each other.

## You do: 2. Build the CrazyGames client

- [ ] `VITE_SERVER_URL=https://<server> npm run build`. It **must be https**; an http URL is
      blocked by browsers on CrazyGames, and the game shows a "misconfigured" message.
- [ ] Zip the **contents** of `dist/` (with `index.html` at the zip root).

## You do: 3. CrazyGames Developer Portal

- [ ] Create the game, upload the zip, and fill in metadata: title, description, controls,
      category, and tags (multiplayer, racing). Covers and screenshots are your own
      captures of the game. Mention the **4 tracks** (Turbo Circuit, Red Rock Canyon, Sunset
      Harbor, Alpine Pass) in the description, and take a screenshot of each.
- [ ] Note the **game id** and set `CG_GAME_ID` on the server (step 1), then restart it.
- [ ] Select the multiplayer options (lobby size **8**) and, if asked, "Progress save" (handled
      by our server).
- [ ] Open the **Preview / QA tool** and check:
  - [ ] Loading start/stop and gameplay start/stop events appear at the right moments
        (gameplay starts at the race countdown and stops on pause, results and menus).
  - [ ] Finish a race and press Play Again: a midgame ad plays (or is skipped by the platform's
        frequency limit), the game is muted only during the ad, and the next race starts
        afterwards.
  - [ ] Rewarded: Double coins and Garage → Customize → featured part "FREE ▶" pay only after
        the ad finishes, and nothing is paid if the ad is closed early or fails.
  - [ ] Turn the platform mute on: the game is silent.
  - [ ] Log in with CrazyGames from Settings → Account: the status shows your username, and
        progress follows you to another browser.
  - [ ] Private room: invite a second account through the platform invite; it joins the lobby.
  - [ ] Quick Race and Private Room work against the deployed server (two devices), and a race
        on each of the 4 tracks loads and finishes.
  - [ ] Phone (landscape and portrait) and tablet: touch controls, readable UI, stable frame
        rate.
  - [ ] Safari / iOS: **not tested in this package** (no Apple device available). CrazyGames
        may disable Safari; check it in the QA tool if you want iOS players.
- [ ] Fix anything the QA tool reports, rebuild, and re-upload.

## You do: 4. Submit

- [ ] Submit for review in the Developer Portal. CrazyGames reviews it (Basic Launch first is
      possible); approval and publishing are their decision.
- [ ] After launch, watch `/health` (tick p99, overruns, sockets) and the server logs.
- [ ] Back up `DATA_DIR/profiles.json` regularly.
