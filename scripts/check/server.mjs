/** Keeps an engine loaded for one worktree, and leaves once nothing has asked in a while. */
import * as fs from 'node:fs';
import * as net from 'node:net';
import { Engine } from './engine.mjs';
import { socketPath } from './socket.mjs';

const IDLE_MS = 10 * 60_000;

const socket = socketPath();
const engine = new Engine({ resident: true, remember: true });
let last = Promise.resolve();
let idle;

/** The socket's file, for telling whether another server has since taken its place. */
let own;
const inode = () => fs.statSync(socket, { throwIfNoEntry: false })?.ino;

function leave() {
  if (inode() === own) fs.rmSync(socket, { force: true });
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
        if (inode() === own) fs.rmSync(socket, { force: true });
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

const listen = () =>
  server.listen(socket, () => {
    own = inode();
    stayAwake();
  });

/** The address is in use: by a server that answers, which is enough, or by one that was killed. */
server.once('error', () => {
  net
    .connect(socket, () => process.exit(0))
    .on('error', () => {
      fs.rmSync(socket, { force: true });
      server.once('error', () => process.exit(0));
      listen();
    });
});
listen();
setInterval(() => inode() === own || leave(), 5_000).unref();
