#!/usr/bin/env node
/** Everything a pull request has to pass short of e2e, all at once. */

import { runAll } from './runAll.mjs';

await runAll([
  { name: 'check', command: 'node', args: ['scripts/check.mjs'], show: 'always' },
  { name: 'docs:check', command: 'node', args: ['scripts/docs-check.mjs'] },
  { name: 'vitest', command: 'npx', args: ['vitest', 'run'] },
]);
