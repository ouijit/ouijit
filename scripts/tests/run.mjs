#!/usr/bin/env node
/**
 * Runs the tests that anything changed since they last passed could affect.
 *
 * Usage: node scripts/tests/run.mjs [--full] [--alone] [--stop] [part of a path ...]
 *   --full   every test, whatever it last did
 *   --alone  without the resident server, as in CI
 */

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { CACHE, ROOT, Records, Tree, environmentKey, testFiles } from './records.mjs';
import { SOCKET } from './socket.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const only = args.filter((arg) => !arg.startsWith('--'));
const full = flag('--full') || !!process.env.CI;
const alone = flag('--alone') || !!process.env.CI;
const environment = environmentKey();

function report({ total, ran, failed, unhandled, unrecorded = {} }) {
  if (!ran.length) console.log(`${total} test files unchanged since they passed`);
  else if (!full) {
    const causes = [...new Set(ran.map(({ reason }) => reason))];
    const shown = causes.slice(0, 3).join(', ') + (causes.length > 3 ? ` and ${causes.length - 3} more` : '');
    console.log(`Ran ${ran.length} of ${total} test files, for ${shown}`);
  }
  const [[file, why] = [], ...others] = Object.entries(unrecorded);
  if (file) {
    const more = others.length ? ` and ${others.length} more` : '';
    console.log(`${file}${more} will run again next time: ${why.slice(0, 200)}`);
  }
  return failed || unhandled ? 1 : 0;
}

/** Whether every test passed on exactly what is here now, without loading anything to find out. */
function unchanged() {
  const tree = new Tree();
  const records = new Records(environment);
  const files = testFiles(tree).filter((file) => !only.length || only.some((part) => file.includes(part)));
  const answer = files.every((file) => records.valid(file, tree));
  tree.save();
  return answer && { total: files.length, ran: [] };
}

function ask(options) {
  return new Promise((resolve, reject) => {
    const connection = net.connect(SOCKET);
    let received = '';
    let outcome = null;
    connection.on('error', reject);
    connection.on('connect', () => connection.write(`${JSON.stringify({ ...options, environment })}\n`));
    connection.on('data', (chunk) => {
      received += chunk;
      const lines = received.split('\n');
      received = lines.pop();
      for (const line of lines) {
        const message = JSON.parse(line);
        if (message.text) process.stdout.write(message.text);
        else outcome = message;
      }
    });
    connection.on('close', () => (outcome ? resolve(outcome) : reject(new Error('the test server ended'))));
  });
}

async function startServer() {
  fs.mkdirSync(CACHE, { recursive: true });
  const log = fs.openSync(path.join(CACHE, 'server.log'), 'w');
  const server = spawn(process.execPath, [path.join(import.meta.dirname, 'server.mjs')], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', log, log, 'ipc'],
  });
  await new Promise((resolve, reject) => {
    server.once('message', resolve);
    // One that finds another already here ends well.
    server.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(fs.readFileSync(path.join(CACHE, 'server.log'), 'utf8'))),
    );
  });
  if (server.connected) server.disconnect();
  server.unref();
}

async function main() {
  if (flag('--stop'))
    return ask({ stop: true }).then(
      () => 0,
      () => 0,
    );
  if (!full) {
    const outcomes = unchanged();
    if (outcomes) return report(outcomes);
  }
  const options = { full, only: only.length ? only : null };
  if (alone) {
    const { Engine } = await import('./engine.mjs');
    const engine = await Engine.create(process.stdout);
    const outcomes = await engine.run(options);
    await engine.close();
    return report(outcomes);
  }
  let answer = await ask(options).catch(() => ({ stale: true }));
  if (answer.stale) {
    await startServer();
    answer = await ask(options);
  }
  if (answer.stale) throw new Error('The test server started somewhere other than here');
  if (answer.error) throw new Error(answer.error);
  return report(answer.outcomes);
}

process.exit(await main());
