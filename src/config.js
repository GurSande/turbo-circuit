// Runtime configuration.
// VITE_SERVER_URL is baked in at build time (see .env.example). Without it:
//  - local dev (Vite on :5173) talks to the game server on :3001 of the same host
//  - a production build served BY the game server uses its own origin.
const fromEnv = import.meta.env.VITE_SERVER_URL;

function defaultServerUrl() {
  const { protocol, hostname, port, origin } = window.location;
  if (port === '5173' || port === '4173') return `${protocol}//${hostname}:3001`;
  return origin;
}

export const SERVER_URL = (fromEnv && fromEnv.trim()) || defaultServerUrl();

// A page served over HTTPS (CrazyGames always is) can only open wss:// / https:// sockets.
export const INSECURE_SERVER = window.location.protocol === 'https:' && /^http:/i.test(SERVER_URL);
if (INSECURE_SERVER) console.error(`[config] The game is served over HTTPS but VITE_SERVER_URL is ${SERVER_URL}. Browsers block that: build with an https:// server URL.`);
