#!/usr/bin/env node
// Usage: node scripts/smoke-ouid.mjs [build] [--seconds=N] [--update=<zip>]
//   build: a .dmg, or a .app. Defaults to `npm run package` output for this Mac.
//
// Runs the packaged ouid as launchd would run the bundle's launch agent, from
// the background helper with the plist's own arguments and nothing on stdout
// or stderr, under a throwaway user-data directory and HOME. It opens no
// window. Passes when ouid stays up, answers its socket, runs a terminal, and
// neither it nor the Chromium helpers it starts print a FATAL.
//
// With --update, the build is a copy, and once that passes, the zip is fetched
// from scripts/update-serve.mjs's feed and installed over the copy the way
// Check for Updates… installs one: ouid stopped as unregistering its launch
// agent stops it, Squirrel's own ShipIt swapping the bundle (told not to
// relaunch the app), then ouid started again from the new bundle, which has to
// take back the terminal the old one left running.

import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

const STAY_UP_MS = 1000 * Number(process.argv.find((arg) => arg.startsWith('--seconds='))?.slice(10) ?? 35);
const ANSWER_TIMEOUT_MS = 30_000;
const TERMINAL_OUTPUT = 'ouid-smoke-42';
const updateZip = process.argv.find((arg) => arg.startsWith('--update='))?.slice(9);

// A socket path has to fit in sun_path, so the user-data directory stays short.
const root = fs.realpathSync(fs.mkdtempSync('/tmp/ouid-smoke-'));
const userData = path.join(root, 'd');
const home = path.join(root, 'home');
const mount = path.join(root, 'mount');
let mounted = false;
let ouid = null;
let feedServer = null;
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

async function startOuid(app) {
  const { program, args } = launchAgent(app);
  console.log(`smoke-ouid: ${program} ${args.join(' ')}`);
  say('start ouid from the background helper');
  ouid = spawn(program, [...args, `--user-data=${userData}`, '--use-mock-keychain'], {
    cwd: path.join(app, 'Contents', 'Frameworks'),
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, USER: os.userInfo().username, TMPDIR: os.tmpdir() },
    stdio: 'ignore',
  });
  say('connect to its socket');
  const client = await until('an answer on its socket', () => connect(), ANSWER_TIMEOUT_MS);
  console.log(`smoke-ouid: ouid ${client.hello.version}, pid ${client.hello.pid}`);
  if (client.hello.pid !== ouid.pid)
    fail(`the ouid answering is pid ${client.hello.pid}, not the one started (${ouid.pid})`);
  return client;
}

async function stopOuid(client) {
  const exited = new Promise((resolve) => ouid.once('exit', resolve));
  client.close();
  ouid.kill('SIGTERM');
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
  if (ouid.exitCode === null && ouid.signalCode === null) fail('ouid did not exit');
}

function printed(client, ptyId, text) {
  return async () =>
    client.pushes
      .filter((push) => push.push === `pty:data:${ptyId}`)
      .map((push) => String(push.args[0]))
      .join('')
      .includes(text);
}

/** Fetches the update through the local feed, as Squirrel would, and unpacks it. */
async function fetchUpdate() {
  say('serve the update and fetch it from the feed');
  feedServer = spawn(process.execPath, [
    path.join(import.meta.dirname, 'update-serve.mjs'),
    `--zip=${updateZip}`,
    '--port=0',
  ]);
  const feed = await new Promise((resolve, reject) => {
    let out = '';
    feedServer.stdout.on('data', (chunk) => {
      out += String(chunk);
      const match = /launchctl setenv OUIJIT_UPDATE_FEED (\S+)/.exec(out);
      if (match) resolve(match[1]);
    });
    feedServer.once('exit', () => reject(new Error(`update-serve exited: ${out}`)));
  });
  const update = await (await fetch(feed)).json();
  const zip = path.join(root, 'update.zip');
  fs.writeFileSync(zip, Buffer.from(await (await fetch(update.url)).arrayBuffer()));
  const unpacked = path.join(root, 'update');
  execFileSync('ditto', ['-x', '-k', zip, unpacked]);
  const app = fs.readdirSync(unpacked).find((name) => name.endsWith('.app'));
  if (!app) fail('no .app in the update');
  console.log(`smoke-ouid: fetched ${update.name}`);
  return path.join(unpacked, app);
}

/** Squirrel.Mac's installer, run as Electron's quitAndInstall runs it, minus the relaunch. */
function shipIt(target, update) {
  say('install the update with ShipIt');
  const bundleIdentifier = JSON.parse(
    execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(target, 'Contents', 'Info.plist')], {
      encoding: 'utf8',
    }),
  ).CFBundleIdentifier;
  const state = path.join(root, 'ShipItState.plist');
  fs.writeFileSync(
    state,
    JSON.stringify({
      updateBundleURL: `file://${update}/`,
      targetBundleURL: `file://${target}/`,
      bundleIdentifier,
      launchAfterInstallation: false,
      useUpdateBundleName: false,
    }),
  );
  const shipIt = path.join(target, 'Contents', 'Frameworks', 'Squirrel.framework', 'Resources', 'ShipIt');
  const label = `com.ouijit.smoke-ouid.${process.pid}.ShipIt`;
  const before = fs.statSync(path.join(target, 'Contents', 'Info.plist')).ino;
  try {
    execFileSync(shipIt, [label, state], { timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    fail(`ShipIt failed: ${error.stderr ?? error.message}`);
  }
  if (fs.statSync(path.join(target, 'Contents', 'Info.plist')).ino === before)
    fail('ShipIt left the old bundle in place');
  execFileSync('codesign', ['--verify', '--deep', '--strict', target]);
}

async function main() {
  const build = locateApp(process.argv.slice(2).find((arg) => !arg.startsWith('--')));
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  let app = build;
  if (updateZip) {
    app = path.join(root, 'installed', path.basename(build));
    execFileSync('ditto', [build, app]);
  }

  const startedAt = Date.now();
  const client = await startOuid(app);

  say('run a terminal');
  const spawned = await client.invoke('pty:spawn', [{ cwd: project, projectPath: project, cols: 80, rows: 24 }]);
  if (!spawned?.success) fail(`pty:spawn: ${JSON.stringify(spawned)}`);
  client.send('pty:write', [spawned.ptyId, `echo ouid-smoke-$((6*7))\r`]);
  await until('the terminal to print', printed(client, spawned.ptyId, TERMINAL_OUTPUT), 15_000);

  say(`stay up for ${STAY_UP_MS / 1000}s`);
  await until('the time to pass', async () => Date.now() - startedAt >= STAY_UP_MS, STAY_UP_MS + 5000);
  const status = await client.invoke('ouid:status', []);
  if (status.pid !== ouid.pid) fail('ouid was replaced while running');

  say('find no FATAL in its output');
  const found = fatals();
  if (found.length) fail(`${found.length} FATAL lines:\n${found.slice(0, 5).join('\n')}`);

  let last = client;
  if (updateZip) {
    const update = await fetchUpdate();
    say('stop ouid, as unregistering its launch agent does');
    await stopOuid(client);
    shipIt(app, update);
    last = await startOuid(app);
    say('take back the terminal the old ouid left running');
    const back = await last.invoke('pty:reconnect', [spawned.ptyId]);
    if (!back?.success) fail(`pty:reconnect: ${JSON.stringify(back)}`);
    last.send('pty:write', [spawned.ptyId, 'echo after-update-$((6*7))\r']);
    await until('the terminal to print after the update', printed(last, spawned.ptyId, 'after-update-42'), 15_000);
    const found = fatals();
    if (found.length) fail(`${found.length} FATAL lines:\n${found.slice(0, 5).join('\n')}`);
  }

  say('end the terminal and stop ouid, as unregistering its launch agent does');
  last.send('pty:kill', [spawned.ptyId]);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await stopOuid(last);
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
  feedServer?.kill('SIGTERM');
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
