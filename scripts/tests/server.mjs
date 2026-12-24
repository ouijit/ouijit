/**
 * Holds vitest, its transforms and its workers ready between runs, for this
 * worktree only. It ends once idle, and answers `stale` when anything it holds
 * for its whole life has changed, for the caller to start another.
 */

import * as fs from 'node:fs';
import * as net from 'node:net';
import { PassThrough } from 'node:stream';
import { Engine } from './engine.mjs';
import { environmentKey } from './records.mjs';
import { SOCKET } from './socket.mjs';

const IDLE_MS = 10 * 60 * 1000;

let writing = () => {};
const output = new PassThrough();
output.on('data', (chunk) => writing(chunk.toString()));

const environment = environmentKey();
const engine = Engine.create(output);
engine.catch(() => {});
// What the tests themselves print goes through the workers to the engine's output; nothing here should end the server.
process.on('unhandledRejection', (error) => console.error(error));

let ending = null;
const end = async () => {
  server.close();
  await engine.then((it) => it.close()).catch(() => {});
  process.exit(0);
};
const waitForWork = () => {
  clearTimeout(ending);
  ending = setTimeout(end, IDLE_MS);
};

let last = Promise.resolve();
const server = net.createServer((connection) => {
  let request = '';
  connection.on('error', () => {});
  connection.on('data', (chunk) => {
    request += chunk;
    if (!request.endsWith('\n')) return;
    const options = JSON.parse(request);
    request = '';
    // One at a time: a second run would take the first one's workers.
    last = last.then(() => answer(connection, options)).catch((error) => console.error(error));
  });
});

async function answer(connection, options) {
  clearTimeout(ending);
  const send = (message) => connection.writable && connection.write(`${JSON.stringify(message)}\n`);
  writing = (text) => send({ text });
  try {
    if (options.stop || options.environment !== environment || environmentKey() !== environment) {
      send({ stale: true });
      connection.end();
      await end();
      return;
    }
    send({ outcomes: await (await engine).run(options) });
  } catch (error) {
    send({ error: error.stack ?? String(error) });
  } finally {
    writing = () => {};
    connection.end();
    waitForWork();
  }
}

// Taken before the engine is ready, so that of two started at once the second finds the first.
server.on('error', (error) => {
  // macOS says EEXIST when two bind at the same moment.
  if (!['EADDRINUSE', 'EEXIST'].includes(error.code)) throw error;
  const other = net.connect(SOCKET);
  other.on('connect', () => process.exit(0));
  other.on('error', () => {
    fs.rmSync(SOCKET, { force: true });
    server.listen(SOCKET);
  });
});
server.on('listening', () => process.send?.('ready'));
server.listen(SOCKET);
process.on('SIGTERM', end);
waitForWork();
