#!/usr/bin/env node
/** Everything a pull request has to pass short of e2e, all at once. */

import { runAll } from './runAll.mjs';

await runAll([
  { name: 'check', command: 'npm', args: ['run', '-s', 'check'], show: 'always' },
  { name: 'docs:check', command: 'npm', args: ['run', '-s', 'docs:check'] },
  { name: 'vitest', command: 'npx', args: ['vitest', 'run'] },
]);
