/** Keeps an engine loaded for one worktree, and leaves once nothing has asked in a while. */
import * as fs from 'node:fs';
import * as net from 'node:net';
import { Engine } from './engine.mjs';
import { ROOT } from './files.mjs';
import { socketPath } from './socket.mjs';

const IDLE_MS = 10 * 60_000;

const socket = socketPath();
const engine = new Engine({ resident: true, remember: true });
let last = Promise.resolve();
let idle;

function leave() {
  server.close();
  fs.rmSync(socket, { force: true });
  process.exit(0);
}

function stayAwake() {
  clearTimeout(idle);
  idle = setTimeout(leave, IDLE_MS);
}

const server = net.createServer({ allowHalfOpen: true }, (client) => {
  client.on('error', () => {});
  client.once('data', (request) => answer(client, request.toString()));
});

function answer(client, request) {
  if (request === 'stop') return void client.end('{}', leave);
  stayAwake();
  last = last
    .then(async () => {
      if (engine.outdated()) {
        fs.rmSync(socket, { force: true });
        client.end(JSON.stringify({ outdated: true }), leave);
        return;
      }
      const { ok, output, settle } = await engine.run();
      client.end(JSON.stringify({ ok, output }));
      void settle().catch((error) => leaveBroken(error));
    })
    .catch((error) => {
      client.end(JSON.stringify({ ok: false, output: String(error?.stack ?? error) }), leave);
    });
}

function leaveBroken(error) {
  console.error(error);
  leave();
}

server.on('error', () => process.exit(0));
server.listen(socket, stayAwake);
setInterval(() => fs.existsSync(ROOT) || leave(), 60_000).unref();
