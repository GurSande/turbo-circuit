// Development-only browser QA probe (never part of the production build: main.js imports it
// behind import.meta.env.DEV). Open the dev server with ?qa=<collector url> and the page loads
// the game, drives a short practice race, measures rendering, and POSTs a JSON report.

/** ?qa=<collector>&shot=<track>[,<track>...]: store screenshots — drive each track with the racing-line bot and post the canvas. */
async function storeShots(game, target, tracks, wait) {
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  await wait();
  game.renderer.domElement.getContext('webgl2', { preserveDrawingBuffer: true });
  const shots = [];
  for (const [i, spec] of tracks.entries()) {
    const [id, secs = '9', cam = '0'] = spec.split(':');
    game.setupTrackId = id;
    game.settings.quality = 'high';
    game._applyQuality();
    await game.startRace('practice');
    game.rig.setMode(Number(cam));
    const read = game.controls.read.bind(game.controls);
    game.controls.read = () => {
      const s = game.local.sim, p = s.phys, v = Math.hypot(p.vx, p.vz), T = game.track;
      const f = T.frameAt(s.proj.s + 8 + v * 0.5, 0);
      let d = Math.atan2(f.x - p.x, f.z - p.z) - p.heading; d = Math.atan2(Math.sin(d), Math.cos(d));
      let maxC = 0; for (let k = 0; k < 60 + v; k += 4) maxC = Math.max(maxC, Math.abs(T.curv[Math.floor(((s.proj.s + k) % T.length) / T.ds)]));
      const vt = Math.sqrt(18 / Math.max(maxC, 1e-4));
      return Object.assign(read(), { throttle: v < vt ? 1 : 0, brake: v > vt + 5 ? 1 : 0, steer: Math.max(-1, Math.min(1, d * 2.5)) });
    };
    for (let k = 0; k < 60 * (4 + Number(secs)); k++) { game.rawDt = 1 / 60; game.update(1 / 60); }
    for (let k = 0; k < 30; k++) { game.update(1 / 60); game._render(1 / 60); await frame(); }
    game._render(1 / 60);
    shots.push({ track: id, png: game.renderer.domElement.toDataURL('image/png') });
    game.controls.read = read;
    game.local.stop();
    game.toMenu();
  }
  await fetch(target, { method: 'POST', body: JSON.stringify({ shots }), mode: 'no-cors' });
  document.title = 'SHOTS-DONE';
}

export function installQA(game) {
  const params = new URLSearchParams(location.search);
  const target = params.get('qa');
  if (!target) return;
  if (params.get('shot')) {
    const wait = () => new Promise((r) => { const c = () => (game.ready ? r() : setTimeout(c, 100)); c(); });
    storeShots(game, target, params.get('shot').split(','), wait);
    return;
  }
  const errors = [];
  window.addEventListener('error', (e) => errors.push(String(e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => errors.push('unhandled: ' + String(e.reason && e.reason.message || e.reason)));
  const t0 = performance.now();
  const wait = () => new Promise((r) => { const c = () => (game.ready ? r() : setTimeout(c, 100)); c(); });
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));

  (async () => {
    const report = { ua: navigator.userAgent, viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, errors };
    try {
      await Promise.race([wait(), new Promise((_, rej) => setTimeout(() => rej(new Error('game not ready after 90 s')), 90000))]);
      report.loadMs = Math.round(performance.now() - t0);
      const gl = game.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      report.webgl = { version: gl.getParameter(gl.VERSION), renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
      report.platform = { env: game.platform.env, ready: game.platform.ready };
      report.touch = game.isTouch;
      report.audio = !!(window.AudioContext || window.webkitAudioContext);
      const q = params.get('quality');
      if (q) { game.settings.quality = q; game._applyQuality(); }
      report.quality = game.settings.quality;
      // menu render cost
      const measure = async (n) => {
        const ts = [];
        for (let i = 0; i < n; i++) { const a = performance.now(); game.update(1 / 60); game._render(1 / 60); ts.push(performance.now() - a); await frame(); }
        ts.sort((x, y) => x - y);
        return { avgMs: +(ts.reduce((s, x) => s + x, 0) / n).toFixed(2), p95Ms: +ts[Math.floor(n * 0.95)].toFixed(2) };
      };
      report.menu = await measure(60);
      // race: practice, driven by the same input path the player uses
      game.startRace('practice');
      const read = game.controls.read.bind(game.controls);
      game.controls.read = () => Object.assign(read(), { throttle: 1, steer: 0 }); // straight down the start straight
      // countdown (~4 s) then ~6 s of flat-out driving
      let top = 0;
      for (let i = 0; i < 600; i++) { game.rawDt = 1 / 60; game.update(1 / 60); top = Math.max(top, game.local.sim.phys.forwardSpeed); }
      const info = game.renderer.info;
      report.race = await measure(120);
      // one frame with counters accumulated over every pass (shadows, scene, post-processing)
      info.autoReset = false;
      info.reset();
      game._render(1 / 60);
      report.race.drawCalls = info.render.calls;
      report.race.triangles = info.render.triangles;
      info.autoReset = true;
      report.race.textures = info.memory.textures;
      report.race.geometries = info.memory.geometries;
      report.race.kmh = Math.round(top * 3.6); // top speed reached on the start straight
      report.race.phase = game.local.phase;
      report.race.pixelRatio = game.renderer.getPixelRatio();
      report.race.shadows = game.renderer.shadowMap.enabled;
      // scene inventory: textures (all procedural canvases), meshes, materials
      const texs = new Map(), mats = new Set();
      let meshes = 0, instanced = 0;
      game.scene.traverse((o) => {
        if (!o.isMesh && !o.isPoints) return;
        meshes++;
        if (o.isInstancedMesh) instanced++;
        for (const m of [].concat(o.material)) {
          mats.add(m);
          for (const k in m) { const t = m[k]; if (t && t.isTexture && t.image && t.image.width) texs.set(t.uuid, [t.image.width, t.image.height, t.generateMipmaps]); }
        }
      });
      const bytes = [...texs.values()].reduce((a, [w, h, mip]) => a + w * h * 4 * (mip ? 1.33 : 1), 0);
      report.scene = { meshes, instanced, materials: mats.size, textures: texs.size, textureMB: +(bytes / 1048576).toFixed(1),
        largest: [...texs.values()].sort((a, b) => b[0] * b[1] - a[0] * a[1]).slice(0, 4).map(([w, h]) => `${w}x${h}`) };
      report.ok = report.race.kmh > 50 && errors.length === 0;
      game.controls.read = read;
      game.local.stop();
      game.toMenu();
    } catch (e) {
      report.ok = false;
      report.fatal = String(e && e.message || e);
    }
    try { await fetch(target, { method: 'POST', body: JSON.stringify(report), mode: 'no-cors' }); } catch { /* collector gone */ }
    document.title = report.ok ? 'QA-PASS' : 'QA-FAIL';
  })();
}
