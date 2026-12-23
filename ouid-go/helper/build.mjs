import { build } from 'esbuild';
import path from 'node:path';

const here = import.meta.dirname;
const outfile = process.argv[2] ?? path.join(here, '..', 'bin', 'claude-helper.cjs');
await build({
  entryPoints: [path.join(here, 'main.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  mainFields: ['module', 'main'],
  banner: { js: 'var __importMetaUrl = require("node:url").pathToFileURL(__filename).href;' },
  define: { 'import.meta.url': '__importMetaUrl' },
  logLevel: 'warning',
});
