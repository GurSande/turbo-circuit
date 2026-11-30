// Bundles the server (and the load-test client) into single ESM files with esbuild.
// The server imports the game's own src/track.js, src/physics.js and src/sim.js, so client and
// server always run identical simulation code.
//   node server/build.mjs [outDir]
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** esbuild is passed in so the bundle can also be produced from a tooling folder elsewhere. */
export async function buildServer(esbuild, { outDir = path.join(here, 'dist'), nodePaths = [] } = {}) {
  const common = {
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    sourcemap: true,
    nodePaths,
    // optional native accelerators of `ws`; it falls back to JS when they are missing
    external: ['bufferutil', 'utf-8-validate'],
    banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
    logLevel: 'info',
  };
  await esbuild.build({ ...common, entryPoints: [path.join(here, 'src/index.js')], outfile: path.join(outDir, 'server.mjs') });
  await esbuild.build({ ...common, entryPoints: [path.join(here, 'test/loadtest.mjs')], outfile: path.join(outDir, 'loadtest.mjs') });
  await esbuild.build({ ...common, entryPoints: [path.join(here, 'test/unit.mjs')], outfile: path.join(outDir, 'unit.mjs') });
  await esbuild.build({ ...common, entryPoints: [path.join(here, 'test/capacity.mjs')], outfile: path.join(outDir, 'capacity.mjs') });
  await esbuild.build({ ...common, entryPoints: [path.join(here, 'test/gameplay.mjs')], outfile: path.join(outDir, 'gameplay.mjs') });
  await esbuild.build({ ...common, entryPoints: [path.join(here, 'test/crash.mjs')], outfile: path.join(outDir, 'crash.mjs') });
  console.log(`server bundle -> ${outDir}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const esbuild = await import('esbuild');
  await buildServer(esbuild, { outDir: path.resolve(process.argv[2] || path.join(here, 'dist')) });
}
