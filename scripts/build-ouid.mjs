/**
 * Bundle ouid for plain Node (dist-ouid/ouid.cjs), the build another machine
 * runs. Electron is replaced by a shim; the native modules and postject stay
 * external and travel beside it, with the holder's source.
 */

import { build } from 'esbuild';
import { copyFileSync } from 'node:fs';
import path from 'node:path';

/** Says where it was built, and from which files. */
export async function buildOuid(outfile = 'dist-ouid/ouid.cjs') {
  const { metafile } = await build({
    entryPoints: ['src/ouid/node.ts'],
    outfile,
    bundle: true,
    metafile: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['better-sqlite3', 'koffi', 'postject'],
    mainFields: ['module', 'main'],
    alias: { electron: path.resolve(import.meta.dirname, '../src/ouid/electronShim.ts') },
    banner: { js: 'var __importMetaUrl = require("node:url").pathToFileURL(__filename).href;' },
    define: { 'import.meta.url': '__importMetaUrl' },
    logLevel: 'warning',
  });
  // Compiled on a machine this build has no holder for.
  copyFileSync(path.resolve(import.meta.dirname, '../src/ouid/holder.c'), path.join(path.dirname(outfile), 'holder.c'));
  return { outfile, inputs: Object.keys(metafile.inputs) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`Built ${(await buildOuid()).outfile}`);
}
