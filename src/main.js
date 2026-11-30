import { Game } from './game.js';
import { UI } from './ui.js';

const ui = new UI();
const game = new Game(document.getElementById('viewport'), ui);

// development-only browser QA probe (?qa=...): stripped from production builds
if (import.meta.env.DEV && location.search.includes('qa=')) import('./qa.js').then((m) => m.installQA(game));

game.init().catch((err) => {
  console.error(err);
  ui.loadingError(`Could not start the game: ${err && err.message ? err.message : err}`);
});

// keep slider drags / scroll inside panels from reaching the page
document.addEventListener('touchmove', (e) => { if (!e.target.closest('.settings-body, .setup-panel, .center-panel')) e.preventDefault(); }, { passive: false });

// stop pinch-zoom / double-tap zoom on mobile browsers
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());
