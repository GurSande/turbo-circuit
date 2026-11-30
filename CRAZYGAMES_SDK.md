# CrazyGames SDK integration — Turbo Circuit

This document describes how Turbo Circuit uses the **CrazyGames HTML5 SDK v3**
([docs.crazygames.com](https://docs.crazygames.com/)). The integration was written against those
docs and tested in the SDK's `local` environment (localhost). **It has not yet run on CrazyGames
itself.** The real ad flow, real user tokens and the platform's QA checks can only be tested after
uploading the build in the Developer Portal (see [PUBLISHING_CHECKLIST.md](PUBLISHING_CHECKLIST.md)).

## Files

| File | Role |
|---|---|
| `index.html` | Loads `https://sdk.crazygames.com/crazygames-sdk-v3.js` in `<head>`, before the game code (as required) |
| `src/platform.js` | The only file that talks to `window.CrazyGames.SDK`. Guards every call and never throws |
| `src/ads.js` | When ads may appear, rewarded-ad flow (offer → ad → claim), in-race guard |
| `src/game.js` | Wiring: init, gameplay events, mute, login, invites, results bonus |
| `src/garageui.js` | Featured cosmetics unlockable with a rewarded ad |
| `src/multiplayer.js` | `updateRoom` / `leftRoom`, invite links, ad-break signal to the server |
| `server/src/economy.js` | Server validation of rewarded-ad claims (`adOffer`, `adClaim`) |
| `server/src/cgauth.js` | Server verification of CrazyGames user tokens |

## Environments

`Platform.env` is the SDK's `environment` after `init()`, or `none` if the script didn't load:

| env | When | Behaviour in the game |
|---|---|---|
| `crazygames` | Running on CrazyGames | All features on |
| `local` | `localhost` / `127.0.0.1`, or `?useLocalSdk=true` | Demo ads (a text overlay), demo user `User1`, console logging |
| `disabled` | Any other domain (your own host, LAN IP) | SDK features off; the game is complete without them |
| `none` | Script blocked, offline, or `init()` timed out after 8 s | Same as `disabled` |

## SDK calls used

### Game module

| Call | When |
|---|---|
| `SDK.init()` | At start, in parallel with building the 3D scene (8 s timeout) |
| `game.loadingStart()` / `game.loadingStop()` | Around the loading screen |
| `game.gameplayStart()` / `game.gameplayStop()` | Fired on every change of "the player is racing" (offline race countdown + race, online race). Stops on pause, results, menus, garage, settings, and before any ad. Duplicate calls are never sent |
| `game.happytime()` | Winning an online race, or beating an existing time-trial record (not the first run) |
| `game.settings.muteAudio` + `addSettingsChangeListener` | Platform mute: forces game audio to 0, overriding in-game volume |
| `game.isInstantMultiplayer` | On start: opens multiplayer and creates a private room |
| `game.getInviteParam('room')` | On start: joins the invited room |
| `game.addJoinRoomListener` | Joins a room the player picks from the platform's invite UI (never during a race) |
| `game.updateRoom({ roomId, isJoinable, inviteParams: { room } })` | On every lobby change; joinable only for an open private lobby with free seats |
| `game.leftRoom()` | When leaving a room |
| `game.inviteLink({ room })` | The lobby's copy button copies this link on CrazyGames (the room code elsewhere) |

### Ad module

| Call | Where | Rules applied |
|---|---|---|
| `ad.requestAd('midgame', cb)` | After a finished race, when the player presses **Play Again** (offline or online), before the next race starts | At least one finished race since the last ad; no midgame if a rewarded ad was shown after the same race; our own 3-minute gap (the SDK's limit, counting rewarded ads too); never from menu/navigation buttons; never while racing |
| `ad.requestAd('rewarded', cb)` | Results screen **Watch ad · double coins**; Garage **Get … free · watch ad** | Optional, clearly labelled with a video icon and "Plays a short video"; not on a gameplay screen; always a non-ad alternative (keep playing / buy with coins); reward only after `adFinished` |
| `ad.hasAdblock()` | After init | When an adblocker is found, rewarded buttons are hidden and a short notice explains why. The game is never blocked |

Ad lifecycle (`Platform.requestAd`):

1. The game first checks it is not racing. Then it shows a blocking "Loading ad…" overlay, so the
   player can't progress during the ad. It calls `gameplayStop`, and online it tells the server
   the player is in an ad break.
2. On `adStarted`, game audio is muted and the audio context suspended. This happens only once
   the ad really starts, as required.
3. On `adFinished`, `adError` or a timeout (no `adStarted` within 6 s for midgame or 12 s for
   rewarded, 150 s hard cap): audio is restored, the overlay closes, and the game continues.
4. `adError` codes: `adsDisabled` permanently hides ad features for the session. `adblock`
   hides rewarded buttons. `unfilled`, `adCooldown` and `other` show a short message for
   rewarded ads; midgames just continue.

### User module

| Call | Use |
|---|---|
| `user.isUserAccountAvailable` | Shows the Settings → Account section only when true |
| `user.getUser()` | Every game start and on every server (re)connect |
| `user.getUserToken({ signingKeyType: 'IN_GAME_AUTH' })` | Fetched fresh each time (never stored), sent to the server's `link` event |
| `user.showAuthPrompt()` | Only from the player's own click on **Log in with CrazyGames** (never automatic, not a main call to action) |
| `user.addAuthListener` | Links the account right after login |

Server side (`server/src/cgauth.js`):

- Verifies the token as **RS256 only**. `alg: none` and HS* tokens are rejected.
- Keys:
  - the JWKS at `https://userportal.crazygames.com/.well-known/jwks.json`, matched by `kid`;
  - for tokens without a `kid` or with `ingame-auth-legacy`, the legacy key at
    `https://sdk.crazygames.com/publicKey.json`.
  - Keys are cached for 1 h and refetched on a miss or rotation.
- Checks `exp` / `iat` (30 s leeway) and requires `gameId === CG_GAME_ID`. Without `CG_GAME_ID`,
  linking is refused.
- Uses the token's `userId` as the identifier. On first login, the guest profile on that device
  becomes the CrazyGames user's profile, unless it already belongs to another CrazyGames user. On
  later logins, on any device, that user's profile is loaded.
- Uses the CrazyGames username as the race name.
- Verified locally: the local SDK's demo token passes against CrazyGames' real published legacy
  key, and fails for a wrong game id or a tampered payload. The JWKS (`kid`) path is
  unit-tested with generated keys only.

### Not used

- **Data module:** progress is stored on the game server, keyed to the CrazyGames user id once
  linked.
- **Banners, in-game purchases (Xsolla), leaderboards:** not used. There are no real-money
  purchases.
- **Chat:** the game has no chat, so `disableChat` doesn't apply. Player-typed names are the only
  user-generated text and are profanity-filtered.

## Rewarded-ad validation

CrazyGames offers no server-side receipt for a watched ad, so a reward claim can't be
cryptographically proven. The server limits what any client, including a modified one, can get:

1. **Offer first.** `ad:offer` (before the ad) reserves a one-time offer: double coins for the
   newest race reward, or one of today's three featured cosmetics.
2. **Claim after `adFinished` only.** `ad:claim` must come 4 s to 5 min after the offer. A
   claim that is too early, reused or forged pays nothing and burns the offer.
3. **The server decides the amount.** The client never sends it.
4. **Limits:**
   - double coins is capped at 250 per race, within 10 minutes of the race;
   - a 20 s cooldown between bonuses;
   - 10 bonuses per day, of which 3 can be cosmetics;
   - no XP from ads, so level-gated cars can't be reached faster.
5. **No competitive advantage.** Ads don't affect car performance in a race. Every ad reward can
   also be earned by playing.

## Multiplayer and ads

- **The client never requests an ad during a race.** `Game.inActiveRace()` is a hard guard in
  `AdController._play`.
- **The server keeps ad breaks out of new races.** A player in an ad break (the `adbreak` event):
  - doesn't count towards starting a public race;
  - is removed from a public race that starts anyway, and re-queues after the ad;
  - can't be pulled into a private race, because the host can only start when everyone is ready.

## Local testing

```
npm run dev        # http://localhost:5173 → SDK environment "local"
```

| URL parameter | Effect |
|---|---|
| `?muteAudio=true` | Platform mute on |
| `?user_response=logged_out` | Guest: the Log in button is shown |
| `?user_account_available=false` | Account section hidden |
| `?useLocalSdk=true` | Local SDK on a non-localhost host (e.g. a LAN IP) |

Set `CG_GAME_ID=yourGameId` on a **local** server to test login linking with the demo token.
Never use that value in production.
