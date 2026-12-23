// Startup time and memory of an ouid: node ouid-go/scripts/measure.mjs <ouid binary or .cjs> [runs]
// Startup is spawn to hello; idle RSS is after 5 s with a project added; loaded
// RSS is after 300 tasks, 10 terminals and 20 MB of terminal output.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

const bin = path.resolve(process.argv[2]);
const runs = Number(process.argv[3] ?? 5);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rssMiB = (pid) => Number(spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()) / 1024;

async function stopped(child) {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  for (let i = 0; i < 100 && child.exitCode === null && child.signalCode === null; i++) await sleep(20);
}

function world() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouid-measure-')));
  const w = { root, home: path.join(root, 'home'), userData: path.join(root, 'data'), worktrees: path.join(root, 'wt') };
  for (const d of [w.home, w.userData, w.worktrees]) fs.mkdirSync(d, { recursive: true });
  return w;
}

function start(w) {
  if (path.resolve(w.home).startsWith(os.userInfo().homedir)) throw new Error(`refusing to run with HOME=${w.home}`);
  const [file, args] = bin.endsWith('.cjs') ? [process.execPath, [bin]] : [bin, []];
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('OUIJIT_') && !k.startsWith('XDG_')));
  return spawn(file, [...args, `--user-data=${w.userData}`, `--worktrees=${w.worktrees}`], {
    env: { ...env, HOME: w.home, OUIJIT_E2E: '1' },
    stdio: 'ignore',
  });
}

function connect(socketPath) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    let buf = '';
    let next = 1;
    const pending = new Map();
    let hello;
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      buf += chunk;
      for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
        const msg = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (msg.hello && !hello) {
          hello = msg.hello;
          resolve({
            call: (channel, ...args) =>
              new Promise((res, rej) => {
                const id = next++;
                pending.set(id, { res, rej });
                socket.write(JSON.stringify({ id, call: channel, args }) + '\n');
              }),
            send: (channel, ...args) => socket.write(JSON.stringify({ send: channel, args }) + '\n'),
            close: () => socket.destroy(),
          });
        } else if (typeof msg.id === 'number' && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          'error' in msg ? p.rej(new Error(msg.error)) : p.res(msg.ok);
        }
      }
    });
  });
}

async function waitForHello(w, began) {
  const beside = path.join(w.userData, 'ouid', 'run');
  const dir = Buffer.byteLength(beside) <= 76 ? beside
    : path.join(`/tmp/ouijit-${os.userInfo().uid}`, createHash('sha256').update(w.userData).digest('hex').slice(0, 12));
  const socketPath = path.join(dir, 'ouid.sock');
  for (;;) {
    try {
      const c = await connect(socketPath);
      return { c, ms: performance.now() - began };
    } catch {
      await sleep(5);
    }
  }
}

function gitProject(w) {
  const dir = path.join(w.root, 'project');
  fs.mkdirSync(dir);
  const git = (...a) => spawnSync('git', a, { cwd: dir });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), '# p\n');
  git('add', '.');
  git('-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'init');
  return dir;
}

const startups = [];
for (let i = 0; i < runs; i++) {
  const w = world();
  const began = performance.now();
  const child = start(w);
  const { c, ms } = await waitForHello(w, began);
  startups.push(ms);
  await Promise.race([c.call('ouid:shutdown').catch(() => {}), sleep(3000)]);
  c.close();
  await stopped(child);
  fs.rmSync(w.root, { recursive: true, force: true });
}

const w = world();
const child = start(w);
const { c } = await waitForHello(w, performance.now());
const project = gitProject(w);
await c.call('add-project', project);
await sleep(5000);
const idle = rssMiB(child.pid);
let loaded = null;
try {
  for (let i = 0; i < 300; i++) await c.call('task:create', project, `Task ${i}`);
  for (let i = 0; i < 10; i++) {
    const r = await c.call('pty:spawn', { projectPath: project, cwd: project, cols: 120, rows: 30 });
    c.send('pty:write', r.ptyId, 'head -c 2000000 /dev/urandom | base64\r');
  }
  await sleep(8000);
  loaded = rssMiB(child.pid);
} catch (error) {
  loaded = `n/a (${error.message})`;
}
await Promise.race([c.call('ouid:shutdown').catch(() => {}), sleep(3000)]);
c.close();
await stopped(child);
fs.rmSync(w.root, { recursive: true, force: true });

startups.sort((a, b) => a - b);
const median = startups[Math.floor(startups.length / 2)];
const fmt = (v) => (typeof v === 'number' ? `${v.toFixed(1)} MiB` : v);
console.log(JSON.stringify({ bin, startupMedianMs: Math.round(median), startupsMs: startups.map(Math.round), idleRss: fmt(idle), loadedRss: fmt(loaded) }, null, 2));
