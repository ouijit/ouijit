#!/usr/bin/env node
/**
 * Types, lint, formatting and import cycles. The tools stay loaded in the
 * background for ten minutes after the last run, so an edit is checked warm.
 *
 * Usage: node scripts/check.mjs [--fresh | --stop]
 *   --fresh  checks everything, in this process, remembering nothing
 *   --stop   ends this worktree's background process
 */

import { spawn } from 'node:child_process';
import * as net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { socketPath } from './check/socket.mjs';

const START_MS = 5_000;

const ask = (socket) =>
  new Promise((resolve, reject) => {
    let reply = '';
    net
      .connect(socket)
      .on('data', (chunk) => (reply += chunk))
      .on('end', () => (reply ? resolve(JSON.parse(reply)) : reject(new Error('no reply'))))
      .on('error', reject);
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
      const { rmSync } = await import('node:fs');
      rmSync(socket, { force: true });
      spawn(process.execPath, [new URL('./check/server.mjs', import.meta.url).pathname], {
        detached: true,
        stdio: 'ignore',
      }).unref();
      started = true;
    }
    await sleep(10);
  }
}

async function fresh() {
  const { Engine } = await import('./check/engine.mjs');
  return new Engine({ resident: false, remember: false }).run();
}

const { ok, output } =
  process.argv.includes('--fresh') || process.env.CI ? await fresh() : await resident().catch(fresh);
console.log(output);
process.exit(ok ? 0 : 1);
