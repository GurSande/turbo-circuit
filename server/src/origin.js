// Allowed browser origins for the game server (CORS + the WebSocket upgrade check).
// CORS_ORIGIN is a comma-separated list; a '*' inside a host matches one or more subdomain
// labels ("https://*.crazygames.com"), and a lone '*' allows everything (development only).

export function originRule(o) {
  if (o === '*') return /.*/;
  const esc = o.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp('^' + esc.join('[a-z0-9-]+(?:\\.[a-z0-9-]+)*') + '$', 'i');
}

export function makeOriginCheck(list) {
  const rules = list.map(originRule);
  // Non-browser clients (load tests, health checks) send no Origin. CORS can't stop those
  // anyway; the check exists so other websites can't embed a client against this server.
  return (origin) => !origin || rules.some((re) => re.test(origin));
}
