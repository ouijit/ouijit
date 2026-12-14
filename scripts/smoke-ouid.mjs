#!/usr/bin/env node
// Usage: node scripts/smoke-ouid.mjs [build] [--seconds=N]
//   build: a .dmg, or a .app. Defaults to `npm run package` output for this Mac.
//
// Runs the packaged ouid as launchd would run the bundle's launch agent, from
// the background helper with the plist's own arguments and nothing on stdout
// or stderr, under a throwaway user-data directory and HOME. It opens no
// window. Passes when ouid stays up, answers its socket, runs a terminal, and
// neither it nor the Chromium helpers it starts print a FATAL.

import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

const STAY_UP_MS = 1000 * Number(process.argv.find((arg) => arg.startsWith('--seconds='))?.slice(10) ?? 35);
const ANSWER_TIMEOUT_MS = 30_000;
const TERMINAL_OUTPUT = 'ouid-smoke-42';

// A socket path has to fit in sun_path, so the user-data directory stays short.
const root = fs.realpathSync(fs.mkdtempSync('/tmp/ouid-smoke-'));
const userData = path.join(root, 'd');
const home = path.join(root, 'home');
const mount = path.join(root, 'mount');
let mounted = false;
let ouid = null;
let step = 'locate the build';

function say(name) {
  step = name;
  console.log(`smoke-ouid: ${name}`);
}

function fail(message) {
  throw new Error(`${step}: ${message}`);
}

function locateApp(build) {
  if (!build) {
    const dir = path.join('out', `ouijit-darwin-${process.arch}`);
    const app = fs.existsSync(dir) && fs.readdirSync(dir).find((name) => name.endsWith('.app'));
    if (!app) fail(`no build given and none in ${dir}; run npm run package`);
    return path.resolve(dir, app);
  }
  if (build.endsWith('.app')) return path.resolve(build);
  if (build.endsWith('.dmg')) {
    fs.mkdirSync(mount);
    execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount, build]);
    mounted = true;
    const app = fs.readdirSync(mount).find((name) => name.endsWith('.app'));
    if (!app) fail(`no .app in ${build}`);
    return path.join(mount, app);
  }
  fail(`not a .dmg or .app: ${build}`);
}

/** The bundle's launch agent: its program, relative to the bundle as launchd takes BundleProgram, and arguments. */
function launchAgent(app) {
  const agents = path.join(app, 'Contents', 'Library', 'LaunchAgents');
  const plist = fs.readdirSync(agents).find((name) => name.endsWith('.plist'));
  if (!plist) fail(`no launch agent in ${agents}`);
  const job = JSON.parse(
    execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(agents, plist)], { encoding: 'utf8' }),
  );
  const program = path.join(app, job.BundleProgram);
  if (!fs.existsSync(program)) fail(`${job.BundleProgram} is not in the bundle`);
  return { program, args: job.ProgramArguments.slice(1) };
}

function socketPath() {
  return path.join(userData, 'ouid', 'run', 'ouid.sock');
}

/** A client on ouid's socket: one JSON message per line each way. */
function connect() {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath());
    const pending = new Map();
    const pushes = [];
    let nextId = 1;
    let partial = '';
    let hello = null;
    socket.setEncoding('utf8');
    socket.once('error', reject);
    socket.on('data', (chunk) => {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop();
      for (const line of lines.filter(Boolean)) {
        const message = JSON.parse(line);
        if (message.hello) {
          hello = message.hello;
          resolve(client);
        } else if (message.push) pushes.push(message);
        else if (pending.has(message.id)) {
          const { done, failed } = pending.get(message.id);
          pending.delete(message.id);
          if ('error' in message) failed(new Error(message.error));
          else done(message.ok);
        }
      }
    });
    const client = {
      get hello() {
        return hello;
      },
      pushes,
      invoke(call, args) {
        const id = nextId++;
        socket.write(`${JSON.stringify({ id, call, args })}\n`);
        return new Promise((done, failed) => pending.set(id, { done, failed }));
      },
      send(channel, args) {
        socket.write(`${JSON.stringify({ send: channel, args })}\n`);
      },
      close: () => socket.destroy(),
    };
  });
}

async function until(what, check, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check().catch(() => undefined);
    if (value) return value;
    if (ouid.exitCode !== null || ouid.signalCode !== null)
      fail(`ouid exited (${ouid.exitCode ?? ouid.signalCode}) waiting for ${what}`);
    if (Date.now() > deadline) fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function fatals() {
  const log = path.join(userData, 'ouid', 'ouid.out.log');
  if (!fs.existsSync(log)) fail('ouid wrote no ouid.out.log, so its output went nowhere');
  return fs
    .readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => /FATAL|Check failed|Goodbye/.test(line));
}

function leftovers() {
  try {
    return execFileSync('pgrep', ['-fl', '--', root], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

async function main() {
  const app = locateApp(process.argv.slice(2).find((arg) => !arg.startsWith('--')));
  const { program, args } = launchAgent(app);
  console.log(`smoke-ouid: ${program} ${args.join(' ')}`);
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const project = path.join(root, 'project');
  fs.mkdirSync(project);

  say('start ouid from the background helper');
  ouid = spawn(program, [...args, `--user-data=${userData}`, '--use-mock-keychain'], {
    cwd: path.join(app, 'Contents', 'Frameworks'),
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, USER: os.userInfo().username, TMPDIR: os.tmpdir() },
    stdio: 'ignore',
  });
  const startedAt = Date.now();

  say('connect to its socket');
  const client = await until('an answer on its socket', () => connect(), ANSWER_TIMEOUT_MS);
  console.log(`smoke-ouid: ouid ${client.hello.version}, pid ${client.hello.pid}`);
  if (client.hello.pid !== ouid.pid)
    fail(`the ouid answering is pid ${client.hello.pid}, not the one started (${ouid.pid})`);

  say('run a terminal');
  const spawned = await client.invoke('pty:spawn', [{ cwd: project, projectPath: project, cols: 80, rows: 24 }]);
  if (!spawned?.success) fail(`pty:spawn: ${JSON.stringify(spawned)}`);
  client.send('pty:write', [spawned.ptyId, `echo ouid-smoke-$((6*7))\r`]);
  await until(
    'the terminal to print',
    async () =>
      client.pushes
        .filter((push) => push.push === `pty:data:${spawned.ptyId}`)
        .map((push) => String(push.args[0]))
        .join('')
        .includes(TERMINAL_OUTPUT),
    15_000,
  );

  say(`stay up for ${STAY_UP_MS / 1000}s`);
  await until('the time to pass', async () => Date.now() - startedAt >= STAY_UP_MS, STAY_UP_MS + 5000);
  const status = await client.invoke('ouid:status', []);
  if (status.pid !== ouid.pid) fail('ouid was replaced while running');

  say('find no FATAL in its output');
  const found = fatals();
  if (found.length) fail(`${found.length} FATAL lines:\n${found.slice(0, 5).join('\n')}`);

  say('end the terminal and stop ouid, as unregistering its launch agent does');
  const exited = new Promise((resolve) => ouid.once('exit', resolve));
  client.send('pty:kill', [spawned.ptyId]);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  client.close();
  ouid.kill('SIGTERM');
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
  if (ouid.exitCode === null && ouid.signalCode === null) fail('ouid did not exit');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const left = leftovers();
  if (left) fail(`processes left running:\n${left}`);
  console.log(`smoke-ouid: passed, up ${Math.round((Date.now() - startedAt) / 1000)}s`);
}

let failed = false;
try {
  await main();
} catch (error) {
  failed = true;
  console.error(`smoke-ouid: FAILED: ${error instanceof Error ? error.message : String(error)}`);
  const log = path.join(userData, 'ouid', 'ouid.out.log');
  if (fs.existsSync(log))
    console.error(`--- ouid.out.log (tail)\n${fs.readFileSync(log, 'utf8').split('\n').slice(-40).join('\n')}`);
  const ouidLog = path.join(userData, 'ouid', 'ouid.log');
  if (fs.existsSync(ouidLog))
    console.error(`--- ouid.log (tail)\n${fs.readFileSync(ouidLog, 'utf8').split('\n').slice(-20).join('\n')}`);
} finally {
  if (ouid && ouid.exitCode === null && ouid.signalCode === null) ouid.kill('SIGKILL');
  const left = leftovers();
  if (left) {
    for (const line of left.split('\n')) {
      const pid = Number(line.split(' ')[0]);
      if (pid) process.kill(pid, 'SIGKILL');
    }
  }
  if (mounted) execFileSync('hdiutil', ['detach', '-force', mount], { stdio: 'ignore' });
  fs.rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
