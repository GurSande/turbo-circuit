// When and how ads are shown (rules from https://docs.crazygames.com/requirements/ads/):
//  - Midgame ads only between races, when the player chooses to race again. Never on a menu
//    or navigation button, never while a race (offline or online) is running.
//  - Rewarded ads only from optional buttons on non-gameplay screens (results, garage), each
//    with a non-ad alternative (coins / just carrying on). Rewards are granted only after the
//    SDK's adFinished, and the server re-checks the claim against a one-time offer + daily caps.
//  - No midgame right after a rewarded ad between the same two races; no chained ads.
//  - If ads are unavailable the game simply continues and the bonus buttons are hidden.

const $ = (id) => document.getElementById(id);

const FRIENDLY = {
  unfilled: 'No ad is available right now. Try again later.',
  adCooldown: 'Please wait a little before the next bonus.',
  adblock: 'Ad bonuses are unavailable while an ad blocker is active.',
  adsDisabled: 'Ad bonuses are not available in this version.',
  timeout: 'The ad did not load. Try again later.',
  unavailable: 'Ad bonuses are not available here.',
  busy: 'Finish the race first.',
};

export class AdController {
  constructor(game) {
    this.game = game;
    this.platform = game.platform;
    this.racesSinceAd = 0;
    this.rewardedSinceRace = false;
    this.overlay = $('ad-overlay');
    this.platform.hooks.adStart = () => {
      // mute only once the ad really starts (requirement), restore on finish/error
      this.game.audio.setExternalMute('ad', true);
      this.game.audio.suspend();
      this.overlay.querySelector('span').textContent = 'Ad playing…';
    };
    this.platform.hooks.adEnd = () => {
      this.game.audio.setExternalMute('ad', false);
      this.game.audio.resume();
    };
  }

  get canReward() { return this.platform.rewardedAvailable && this.game.account.online; }

  /** A race finished (any mode): the next "race again" may show a midgame ad. */
  raceFinished() {
    this.racesSinceAd++;
    this.rewardedSinceRace = false;
  }

  async _play(type) {
    if (this.game.inActiveRace()) return { ok: false, code: 'busy' }; // hard guarantee: never during a race
    this.overlay.querySelector('span').textContent = 'Loading ad…';
    this.overlay.classList.remove('hidden');
    const mp = this.game.mp;
    const tellServer = mp.connected && mp.myId;
    if (tellServer) mp.net.call('adbreak', { on: true });
    try {
      return await this.platform.requestAd(type);
    } finally {
      this.overlay.classList.add('hidden');
      if (tellServer) mp.net.call('adbreak', { on: false });
    }
  }

  /** Before the next race starts. Resolves when the game may continue (ad shown or not). */
  async betweenRaces() {
    if (this.racesSinceAd < 1 || this.rewardedSinceRace || !this.platform.midgameDue) return { ok: false, code: 'skipped' };
    this.racesSinceAd = 0;
    return this._play('midgame');
  }

  /**
   * Optional rewarded bonus. kind: 'double' (race coins again) | 'cosmetic' (featured item).
   * Returns the server's claim result, or { ok:false, error } — never a reward without adFinished.
   */
  async rewarded(kind, itemId) {
    if (!this.canReward) return { ok: false, error: FRIENDLY[this.platform.adblock ? 'adblock' : 'unavailable'] };
    const offer = await this.game.account.adOffer(kind, itemId);
    if (!offer.ok) return offer;
    const ad = await this._play('rewarded');
    this.rewardedSinceRace = true;
    if (!ad.ok) return { ok: false, error: FRIENDLY[ad.code] || 'The ad could not be shown. No problem, try again later.' };
    return this.game.account.adClaim(offer.offerId);
  }
}
