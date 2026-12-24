#!/usr/bin/env node
/**
 * Everything a pull request has to pass short of e2e, all at once. Tests that
 * nothing changed since they passed could affect are left out; `--full`, and
 * CI, run every one.
 */

import { runAll } from './runAll.mjs';

await runAll([
  { name: 'check', command: 'node', args: ['scripts/check.mjs'], show: 'always' },
  { name: 'docs:check', command: 'node', args: ['scripts/docs-check.mjs'] },
  { name: 'tests', command: 'node', args: ['scripts/tests/run.mjs', ...process.argv.slice(2)], show: 'always' },
]);
