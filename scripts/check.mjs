#!/usr/bin/env node
/**
 * The static checks, all at once, each reusing what it worked out last time.
 *
 * Usage: node scripts/check.mjs [--fresh]   (--fresh ignores the caches)
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ROOT, runAll } from './runAll.mjs';

const CACHES = path.join(ROOT, 'node_modules', '.cache', 'check');

// ESLint's cache notices a changed config but not an upgraded plugin.
const versions = createHash('sha256')
  .update(fs.readFileSync(path.join(ROOT, 'package-lock.json')))
  .update(process.version)
  .digest('hex')
  .slice(0, 16);
const cache = path.join(CACHES, versions);
if (fs.existsSync(CACHES)) {
  for (const entry of fs.readdirSync(CACHES)) {
    if (entry !== versions || process.argv.includes('--fresh')) {
      fs.rmSync(path.join(CACHES, entry), { recursive: true, force: true });
    }
  }
}
fs.mkdirSync(cache, { recursive: true });

const cached = (name) => ['--cache', '--cache-strategy', 'content', '--cache-location', path.join(cache, name)];
const bin = (name) => path.join(ROOT, 'node_modules', '.bin', name);

await runAll([
  {
    name: 'tsc',
    command: bin('tsc'),
    args: ['--noEmit', '--incremental', '--tsBuildInfoFile', path.join(cache, 'tsbuildinfo')],
  },
  // Passes with warnings, which are for reading.
  { name: 'eslint', command: bin('eslint'), args: ['src/', ...cached('eslint')], show: 'always' },
  { name: 'depcruise', command: bin('depcruise'), args: ['src', '--config', '.dependency-cruiser.cjs'] },
  { name: 'prettier', command: bin('prettier'), args: ['--check', 'src/', ...cached('prettier')] },
]);
