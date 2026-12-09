/**
 * Bundle ouid for plain Node (dist-ouid/ouid.cjs), the build another machine
 * runs. Electron is replaced by a shim; the native modules stay external and
 * travel beside it.
 */

import { build } from 'esbuild';
import path from 'node:path';

export async function buildOuid(outfile = 'dist-ouid/ouid.cjs') {
  await build({
    entryPoints: ['src/ouid/node.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['better-sqlite3', 'koffi'],
    mainFields: ['module', 'main'],
    alias: { electron: path.resolve(import.meta.dirname, '../src/ouid/electronShim.ts') },
    banner: { js: 'var __importMetaUrl = require("node:url").pathToFileURL(__filename).href;' },
    define: { 'import.meta.url': '__importMetaUrl' },
    logLevel: 'warning',
  });
  return outfile;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`Built ${await buildOuid()}`);
}
