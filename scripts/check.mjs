#!/usr/bin/env node
/**
 * Types, lint, formatting and import cycles. The tools stay loaded in the
 * background for ten minutes after the last run, so an edit is checked warm.
 *
 * Usage: node scripts/check.mjs [--fresh | --kept | --stop]
 *   --fresh  checks everything, in this process, remembering nothing; so does CI
 *   --kept   starts from the last run's results, in this process: for a CI job
 *            that restores node_modules/.cache/check
 *   --stop   ends this worktree's background process
 */

import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import * as net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { socketPath } from './check/socket.mjs';

/** How long a server has to start before this checks everything itself. */
const START_MS = 5_000;
const REPLY_MS = 60_000;

const ask = (socket, request = 'check') =>
  new Promise((resolve, reject) => {
    let reply = '';
    net
      .connect(socket, function () {
        this.write(request);
      })
      .on('data', (chunk) => (reply += chunk))
      .on('end', () => (reply ? resolve(JSON.parse(reply)) : reject(new Error('no reply'))))
      .on('error', reject)
      .setTimeout(REPLY_MS, function () {
        this.destroy(new Error('no reply'));
      });
  });

async function resident() {
  const socket = socketPath();
  const deadline = Date.now() + START_MS;
  let started = false;
  for (;;) {
    try {
      const reply = await ask(socket);
      if (!reply.outdated) return reply;
      started = false;
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
    if (!started) {
      rmSync(socket, { force: true });
      spawn(process.execPath, [fileURLToPath(new URL('./check/server.mjs', import.meta.url))], {
        detached: true,
        stdio: 'ignore',
      }).unref();
      started = true;
    }
    await sleep(10);
  }
}

async function kept() {
  const { Engine } = await import('./check/engine.mjs');
  const { settle, ...reply } = await new Engine({ resident: false, remember: true }).run();
  await settle();
  return reply;
}

async function fresh() {
  const { Engine, exec } = await import('./check/engine.mjs');
  const [run, cruise] = await Promise.all([
    new Engine({ resident: false, remember: false }).run(),
    exec(process.execPath, [
      'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs',
      'src',
      '--config',
      '.dependency-cruiser.cjs',
    ]),
  ]);
  return { ok: run.ok && !cruise.failed, output: cruise.failed ? `${run.output}\n${cruise.output}` : run.output };
}

if (process.argv.includes('--stop')) {
  await ask(socketPath(), 'stop').catch(() => {});
  process.exit(0);
}

const run = process.argv.includes('--kept')
  ? kept
  : process.argv.includes('--fresh') || process.env.CI
    ? fresh
    : () => resident().catch(fresh);
const { ok, output } = await run();
console.log(output);
process.exit(ok ? 0 : 1);
