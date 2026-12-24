/**
 * Bundle ouid for plain Node (dist-ouid/ouid.cjs), the build another machine
 * runs. Electron is replaced by a shim; the native modules and postject stay
 * external and travel beside it, with the holder's source.
 */

import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { writeWhole } from './writeWhole.mjs';

/**
 * Says where it was built, and from which files.
 * @param {string} [outfile] @param {{ first?: string, plugins?: import('esbuild').Plugin[] }} [extra]
 */
export async function buildOuid(outfile = 'dist-ouid/ouid.cjs', { first = '', plugins = [] } = {}) {
  const { metafile, outputFiles } = await build({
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
    banner: { js: `${first}var __importMetaUrl = require("node:url").pathToFileURL(__filename).href;` },
    plugins,
    define: { 'import.meta.url': '__importMetaUrl' },
    logLevel: 'warning',
    write: false,
  });
  writeWhole(outfile, outputFiles[0].contents);
  // Compiled on a machine this build has no holder for.
  writeWhole(
    path.join(path.dirname(outfile), 'holder.c'),
    readFileSync(path.resolve(import.meta.dirname, '../src/ouid/holder.c')),
  );
  return { outfile, inputs: Object.keys(metafile.inputs) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`Built ${(await buildOuid()).outfile}`);
}
