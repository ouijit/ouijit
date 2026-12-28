#!/usr/bin/env node
/** Types, lint, formatting and imports, all at once. */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import * as url from 'node:url';
import getExePath from '../node_modules/typescript/lib/getExePath.js';
import { handWrittenAgentLists } from './check/agentLists.mjs';
import { acrossAgents, cycles, importGraph } from './check/imports.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const started = performance.now();

function report(name, ok, output) {
  console.log(`${ok ? '✓' : '✗'} ${name} ${(performance.now() - started).toFixed(0)}ms`);
  if (output) console.log(output);
  if (!ok) process.exitCode = 1;
}

function run(name, file, args, env) {
  execFile(file, args, { cwd: ROOT, env: { ...process.env, ...env }, maxBuffer: 1 << 28 }, (error, stdout, stderr) =>
    report(name, !error, (stdout + stderr).trim()),
  );
}

run(
  'types',
  getExePath({ fs, module: { createRequire }, path, url }),
  ['--noEmit', '--incremental', '--tsBuildInfoFile', 'node_modules/.cache/check.tsbuildinfo'],
  // It is done before collecting garbage would pay.
  { GOGC: 'off', GOMEMLIMIT: '4GiB' },
);
run('lint', process.execPath, ['node_modules/oxlint/bin/oxlint', 'src']);
run('format', process.execPath, ['node_modules/oxfmt/bin/oxfmt', '--list-different', 'src']);

const SRC = path.join(ROOT, 'src');
const graph = importGraph(SRC);
const show = (files) => files.map((file) => path.relative(ROOT, file)).join(' → ');
const wrong = [
  ...cycles(graph).map((loop) => `cycle: ${show(loop)}`),
  ...acrossAgents(graph, SRC).map((pair) => `past the boundary of src/agents: ${show(pair)}`),
];
report('imports', wrong.length === 0, wrong.join('\n'));

const lists = handWrittenAgentLists(ROOT);
report(
  'agents',
  lists.length === 0,
  lists.map((at) => `agents listed by hand, not read from src/agents/registry.ts: ${at}`).join('\n'),
);
