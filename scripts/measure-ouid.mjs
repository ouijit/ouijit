/**
 * Size, startup time, and idle and loaded memory of an ouid, run as the
 * acceptance suite runs one: a world of its own under a tmpdir.
 *
 * Usage: node scripts/measure-ouid.mjs <ouid binary or ouid.cjs> [--runs=5]
 *
 * Loaded: one project, 200 tasks made over the socket, 8 terminals each
 * printing 2 MB, and 500 board reads, with memory sampled throughout.
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

const bin = path.resolve(process.argv[2] ?? 'dist-ouid/ouid.cjs');
const runs = Number(process.argv.find((arg) => arg.startsWith('--runs='))?.slice(7) ?? 5);
const isScript = /\.(c|m)?js$/.test(bin);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function socketPathFor(userData) {
  const beside = path.join(userData, 'ouid', 'run');
  const dir =
    Buffer.byteLength(beside) <= 76
      ? beside
      : path.join(`/tmp/ouijit-${os.userInfo().uid}`, createHash('sha256').update(userData).digest('hex').slice(0, 12));
  return path.join(dir, 'ouid.sock');
}

function rssKb(pid) {
  try {
    return Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()) || 0;
  } catch {
    return 0;
  }
}

function connect(socketPath) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    let rest = '';
    let hello = null;
    let nextId = 1;
    const pending = new Map();
    socket.once('error', reject);
    socket.on('data', (chunk) => {
      rest += chunk.toString('utf8');
      for (let nl = rest.indexOf('\n'); nl >= 0; nl = rest.indexOf('\n')) {
        const message = JSON.parse(rest.slice(0, nl));
        rest = rest.slice(nl + 1);
        if (message.hello) {
          hello = message.hello;
          resolve(client);
        } else if (typeof message.id === 'number' && pending.has(message.id)) {
          const { ok, fail } = pending.get(message.id);
          pending.delete(message.id);
          if ('error' in message) fail(new Error(message.error));
          else ok(message.ok);
        }
      }
    });
    const client = {
      get hello() {
        return hello;
      },
      call(channel, ...args) {
        const id = nextId++;
        return new Promise((ok, fail) => {
          pending.set(id, { ok, fail });
          socket.write(JSON.stringify({ id, call: channel, args }) + '\n');
        });
      },
      send(channel, ...args) {
        socket.write(JSON.stringify({ send: channel, args }) + '\n');
      },
      close: () => socket.destroy(),
    };
  });
}

function world() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouid-measure-')));
  const dirs = { root, home: path.join(root, 'home'), userData: path.join(root, 'data'), worktrees: path.join(root, 'wt') };
  for (const dir of [dirs.home, dirs.userData, dirs.worktrees]) fs.mkdirSync(dir, { recursive: true });
  return dirs;
}

async function start(w) {
  const args = [`--user-data=${w.userData}`, `--worktrees=${w.worktrees}`];
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('OUIJIT_')));
  const began = process.hrtime.bigint();
  const child = spawn(isScript ? process.execPath : bin, isScript ? [bin, ...args] : args, {
    cwd: w.root,
    env: { ...env, HOME: w.home, OUIJIT_E2E: '1' },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  const socketPath = socketPathFor(w.userData);
  for (;;) {
    try {
      const client = await connect(socketPath);
      const helloMs = Number(process.hrtime.bigint() - began) / 1e6;
      await client.call('get-projects');
      const readyMs = Number(process.hrtime.bigint() - began) / 1e6;
      return { child, client, helloMs, readyMs };
    } catch {
      if (child.exitCode !== null) throw new Error(`ouid exited ${child.exitCode}`);
      await sleep(5);
    }
  }
}

async function stop({ child, client }) {
  await Promise.race([client.call('ouid:shutdown').catch(() => {}), sleep(5000)]);
  client.close();
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(5000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

function gitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# measured\n');
  git('add', '.');
  git('-c', 'user.name=M', '-c', 'user.email=m@example.com', 'commit', '-q', '-m', 'init');
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const mb = (kb) => `${(kb / 1024).toFixed(1)} MB`;

const size = fs.statSync(bin).size;
console.log(`binary   ${bin}`);
console.log(`size     ${(size / 1048576).toFixed(2)} MB${isScript ? ` (bundle; runs on Node ${process.version}, ${(fs.statSync(process.execPath).size / 1048576).toFixed(0)} MB)` : ''}`);

const hellos = [];
const readies = [];
const idles = [];
for (let i = 0; i < runs; i++) {
  const w = world();
  const running = await start(w);
  hellos.push(running.helloMs);
  readies.push(running.readyMs);
  await sleep(3000);
  idles.push(rssKb(running.child.pid));
  await stop(running);
  fs.rmSync(w.root, { recursive: true, force: true });
}
console.log(`hello    ${median(hellos).toFixed(0)} ms median of ${runs} (${hellos.map((ms) => ms.toFixed(0)).join(', ')})`);
console.log(`ready    ${median(readies).toFixed(0)} ms median to first get-projects answer`);
console.log(`idle     ${mb(median(idles))} RSS median, 3 s after start`);

const w = world();
const running = await start(w);
const { client, child } = running;
let peak = rssKb(child.pid);
const sampler = setInterval(() => (peak = Math.max(peak, rssKb(child.pid))), 100);
const project = path.join(w.root, 'project');
gitRepo(project);
await client.call('add-project', project);
for (let i = 0; i < 200; i++) await client.call('task:create', project, `Task ${i}`, `Prompt ${i}`);
const terminals = [];
for (let i = 0; i < 8; i++) {
  const spawned = await client.call('pty:spawn', { projectPath: project, cwd: project, cols: 120, rows: 30, label: `T${i}` });
  if (spawned?.success) terminals.push(spawned.ptyId);
}
for (const id of terminals) client.send('pty:write', id, `head -c 2000000 /dev/zero | od -v | tail -1; echo done-${id}\r`);
for (let i = 0; i < 500; i++) await client.call('task:get-all', project);
await sleep(5000);
const settled = rssKb(child.pid);
clearInterval(sampler);
console.log(`loaded   ${mb(peak)} peak RSS, ${mb(settled)} after; ${terminals.length}/8 terminals, 200 tasks, 500 board reads`);
await stop(running);
fs.rmSync(w.root, { recursive: true, force: true });
