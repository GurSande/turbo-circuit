import { defineConfig } from 'vite';

// VITE_TARGET=app builds the store-app version (Capacitor, AdMob): the CrazyGames SDK is left out.
const APP = process.env.VITE_TARGET === 'app';
const stripCrazyGames = {
  name: 'strip-crazygames-sdk',
  transformIndexHtml: (html) => (APP ? html.replace(/\s*<!-- CrazyGames SDK[\s\S]*?crazygames-sdk-v3\.js"><\/script>/, '') : html),
};

export default defineConfig({
  base: './', // relative asset paths so the build runs from any folder / CDN (CrazyGames upload)
  plugins: [stripCrazyGames],
  server: { host: true, port: 5173 },
  build: {
    target: 'es2019',
    outDir: APP ? 'dist-app' : 'dist',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 900,
    rollupOptions: { output: { manualChunks: { three: ['three'] } } },
  },
});
