#!/usr/bin/env node
// Usage: xvfb-run -a node scripts/smoke-linux.mjs <build> [--update=<newer build>]
//   build: a Linux .zip, or a .deb, which is installed with sudo apt-get and removed again.
//
// The Linux app and its ouid, as a user runs them, on a machine with a systemd
// user manager: launches the app with a throwaway HOME and user data, finds
// ouid running as a systemd user unit outside the app's scope, runs a terminal
// and stand-in chats on it, quits and relaunches the app and finds it back on
// the same ouid and terminal. With --update, installs the newer build over the
// running one, as a user does with a download, and finds the new app's ouid
// replaced the old one and took back the terminal and chats. Then quits and
// deletes the app, or removes the package, and finds nothing left running: no
// ouid, no holder, no unit.

import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { privateTemp } from './tests/privateTemp.mjs';

const ANSWER_TIMEOUT_MS = 90_000;
const CHAT_CASSETTE = path.join(import.meta.dirname, '..', 'e2e', 'cassettes', 'chat-switching');
const LIVE_CHATS = 2;
/** How long ouid waits, here, after its app is deleted before it ends; a user's waits two minutes. */
const APP_GONE_MS = 15_000;
const DEB_APP = '/usr/lib/ouijit/ouijit';

const build = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const update = process.argv.find((arg) => arg.startsWith('--update='))?.slice(9);
// A socket path has to fit in sun_path, so the user-data directory stays short.
const root = privateTemp('smoke-');
const userData = path.join(root, 'd');
const home = path.join(root, 'home');
const project = path.join(root, 'project');
const zipDir = path.join(root, 'app');
let installedDeb = false;
let app = null;
let step = 'start';

function say(name) {
  step = name;
  console.log(`smoke-linux: ${name}`);
}

function fail(message) {
  throw new Error(`${step}: ${message}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check, timeoutMs = ANSWER_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check().catch(() => undefined);
    if (value) return value;
    if (Date.now() > deadline) fail(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

function sh(file, args, options = {}) {
  return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
}

/** Of `files`, those this user can't read, or can't open where they are directories. */
function closedToUs(files) {
  return files.filter((file) => {
    try {
      const directory = fs.statSync(file).isDirectory();
      fs.accessSync(file, directory ? fs.constants.R_OK | fs.constants.X_OK : fs.constants.R_OK);
      return false;
    } catch {
      return true;
    }
  });
}

/** Installs over whatever is there, as a user does with a newer download. */
function install(file) {
  if (file.endsWith('.deb')) {
    sh('sudo', ['apt-get', 'install', '-y', '--allow-downgrades', path.resolve(file)], {
      env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' },
    });
    installedDeb = true;
    const closed = closedToUs(sh('dpkg', ['-L', 'ouijit']).split('\n'));
    if (closed.length) fail(`the package has files only root can read:\n${closed.join('\n')}`);
    return DEB_APP;
  }
  sh('unzip', ['-q', '-o', path.resolve(file), '-d', zipDir]);
  const [dir] = fs.readdirSync(zipDir);
  return path.join(zipDir, dir, 'ouijit');
}

function uninstall(executable) {
  if (installedDeb) {
    sh('sudo', ['apt-get', 'remove', '-y', 'ouijit'], { env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } });
    installedDeb = false;
  } else fs.rmSync(path.dirname(executable), { recursive: true, force: true });
}

function launch(executable) {
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('OUIJIT_'))),
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    OUIJIT_TEST_USER_DATA: userData,
    OUIJIT_E2E: '1',
    OUIJIT_E2E_RUN_DIR: root,
    OUIJIT_E2E_STUB_AGENTS: '1',
    OUIJIT_E2E_CHAT: CHAT_CASSETTE,
    OUIJIT_RETIRE_IDLE_MS: String(APP_GONE_MS),
  };
  fs.rmSync(path.join(userData, 'e2e-api.json'), { force: true });
  // Only the package installs chrome-sandbox setuid root, which Chromium needs where user namespaces are off.
  const args = ['--password-store=basic', ...(installedDeb ? [] : ['--no-sandbox'])];
  const child = spawn(executable, args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve(code ?? signal)));
  app = { child, exited, output: () => output };
  return app;
}

async function windowUp() {
  await until('the app to start', async () => {
    if (app.child.exitCode !== null) fail(`the app exited:\n${app.output().slice(-3000)}`);
    return fs.existsSync(path.join(userData, 'e2e-api.json'));
  });
}

async function quit() {
  const running = app;
  app = null;
  running.child.kill('SIGTERM');
  const code = await Promise.race([running.exited, sleep(20_000).then(() => 'timeout')]);
  if (code !== 0) fail(`the app quit with ${code}:\n${running.output().slice(-3000)}`);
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
    const secret = fs.readFileSync(path.join(userData, 'ouid', 'secret'), 'utf8');
    socket.write(`${JSON.stringify({ auth: secret })}\n`);
    socket.on('close', () => {
      for (const { failed } of pending.values()) failed(new Error('ouid closed the connection'));
      pending.clear();
    });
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
      invoke(call, args) {
        const id = nextId++;
        socket.write(`${JSON.stringify({ id, call, args })}\n`);
        return new Promise((done, failed) => pending.set(id, { done, failed }));
      },
      send(channel, args) {
        socket.write(`${JSON.stringify({ send: channel, args })}\n`);
      },
      printed(ptyId, text) {
        return async () =>
          pushes
            .filter((push) => push.push === `pty:data:${ptyId}`)
            .map((push) => String(push.args[0]))
            .join('')
            .includes(text);
      },
      close: () => socket.destroy(),
    };
  });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The user unit a process runs in, or null when it is in a scope or slice instead. */
function unitOf(pid) {
  const cgroup = fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('/').at(-1);
  return cgroup.endsWith('.service') ? cgroup : null;
}

/** Units of this run's ouid, loaded at all: running, failed, or stopped with processes left in them. */
function units() {
  const listed = sh('systemctl', ['--user', 'list-units', '--all', '--plain', '--no-legend', 'ouijit-ouid-*']);
  return listed
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[0])
    .filter(Boolean)
    .filter((unit) => sh('systemctl', ['--user', 'show', '-p', 'ExecStart', '--value', unit]).includes(root));
}

/** Every process started from this run's directories: ouid, holders, shells. */
function leftovers() {
  try {
    return sh('pgrep', ['-fa', '--', root]);
  } catch {
    return '';
  }
}

function holders() {
  return leftovers()
    .split('\n')
    .filter((line) => line.includes('ouijit-holder'));
}

async function ouidOfApp(expectVersion) {
  const client = await until('an answer on its socket', () => connect());
  const { pid, version } = client.hello;
  console.log(`smoke-linux: ouid ${version}, pid ${pid}, ${unitOf(pid) ?? 'no unit'}`);
  if (expectVersion && !version.startsWith(expectVersion)) fail(`ouid ${version} answers, not ${expectVersion}`);
  const unit = unitOf(pid);
  if (!unit?.startsWith('ouijit-ouid-')) fail(`ouid runs in ${fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8')}`);
  return client;
}

function appVersion(executable) {
  return JSON.parse(fs.readFileSync(path.join(path.dirname(executable), 'resources', 'app', 'package.json'), 'utf8'))
    .version;
}

/** The app's own log says which ouid it talked to. */
function appConnectedTo(pid) {
  const logs = path.join(userData, 'logs', 'ouijit.log');
  return (
    fs.existsSync(logs) &&
    fs
      .readFileSync(logs, 'utf8')
      .split('\n')
      .some((line) => line.includes('connected to ouid') && line.includes(`"pid":${pid}`))
  );
}

async function main() {
  if (!build) fail('usage: smoke-linux.mjs <build.zip|build.deb> [--update=<newer build>]');
  if (process.getuid() === 0) fail('run it as a normal user: root can read files a user cannot');
  if (!process.env.DISPLAY) fail('no DISPLAY: run it under xvfb-run -a');
  try {
    sh('systemctl', ['--user', 'show-environment']);
  } catch {
    fail('no systemd user manager to run ouid in');
  }
  for (const dir of [userData, home, project]) fs.mkdirSync(dir, { recursive: true });

  say('install the app');
  let executable = install(build);
  const version = appVersion(executable);

  say(`launch ${version}`);
  launch(executable);
  await windowUp();
  let client = await ouidOfApp(version);
  const { pid: ouidPid, version: ouidVersion } = client.hello;
  await until('the app to talk to that ouid', async () => appConnectedTo(ouidPid));
  const appScope = fs.readFileSync(`/proc/${app.child.pid}/cgroup`, 'utf8').trim();
  if (appScope.endsWith(unitOf(ouidPid))) fail(`ouid shares the app's cgroup ${appScope}`);

  say('run a terminal');
  const spawned = await client.invoke('pty:spawn', [{ cwd: project, projectPath: project, cols: 80, rows: 24 }]);
  if (!spawned?.success) fail(`pty:spawn: ${JSON.stringify(spawned)}`);
  const ptyId = spawned.ptyId;
  client.send('pty:write', [ptyId, 'echo first-$((6*7))\r']);
  await until('the terminal to print', client.printed(ptyId, 'first-42'), 15_000);

  say(`start ${LIVE_CHATS} stand-in chats`);
  await client.invoke('settings:set-global', ['chat:enabled', '1']);
  const chats = [];
  for (let i = 0; i < LIVE_CHATS; i++) chats.push((await client.invoke('homeChat:new', [])).info.id);
  client.close();

  say('quit the app, which leaves ouid and the terminal running');
  await quit();
  await sleep(2000);
  if (!alive(ouidPid)) fail('ouid went with the app');
  if (!holders().length) fail("the terminal's holder went with the app");

  say('relaunch and find the same ouid and terminal');
  launch(executable);
  await windowUp();
  client = await ouidOfApp(version);
  if (client.hello.pid !== ouidPid) fail(`a new ouid ${client.hello.pid} answers, not ${ouidPid}`);
  await until('the relaunched app to talk to the same ouid', async () => appConnectedTo(ouidPid));
  const replay = await client.invoke('pty:reconnect', [ptyId]);
  if (!replay?.success || !replay.bufferedOutput.includes('first-42'))
    fail(`pty:reconnect: ${JSON.stringify(replay).slice(0, 500)}`);
  client.send('pty:write', [ptyId, 'echo again-$((6*7))\r']);
  await until('the terminal to print after the relaunch', client.printed(ptyId, 'again-42'), 15_000);
  const live = (await client.invoke('chat:list-live', [])).map((chat) => chat.id);
  if (!chats.every((id) => live.includes(id))) fail(`chats ${chats} not all live: ${live}`);
  client.close();

  if (update) {
    say('install the update over the running app and ouid');
    executable = install(update);
    const newer = appVersion(executable);
    await quit();
    if (!alive(ouidPid)) fail('ouid went with the install');

    say(`launch ${newer}, which replaces the older ouid`);
    launch(executable);
    await windowUp();
    await until('the older ouid to go', async () => !alive(ouidPid), 60_000);
    client = await ouidOfApp(newer);
    if (client.hello.version === ouidVersion) fail(`the new ouid is ${ouidVersion} too`);
    const after = await client.invoke('pty:reconnect', [ptyId]);
    if (!after?.success) fail(`pty:reconnect: ${JSON.stringify(after).slice(0, 500)}`);
    client.send('pty:write', [ptyId, 'echo updated-$((6*7))\r']);
    await until('the terminal to print after the update', client.printed(ptyId, 'updated-42'), 15_000);
    await until(
      'the chats to resume on the new ouid',
      async () => {
        const resumed = (await client.invoke('chat:list-live', [])).map((chat) => chat.id);
        return chats.every((id) => resumed.includes(id));
      },
      30_000,
    );
    await until('the app to talk to the new ouid', async () => appConnectedTo(client.hello.pid));
    client.close();
  }

  say('quit the app and remove it');
  await quit();
  uninstall(executable);

  say(`find ouid, its holders and its unit gone within ${APP_GONE_MS / 1000 + 30}s`);
  await until('nothing left running', async () => !leftovers() && !units().length, APP_GONE_MS + 30_000).catch(() =>
    fail(`left running:\n${leftovers()}\nunits: ${units().join(', ')}`),
  );
  const exited = fs
    .readFileSync(path.join(userData, 'ouid', 'ouid.log'), 'utf8')
    .split('\n')
    .filter((line) => line.includes('"msg":"exited"'))
    .at(-1);
  if (!exited?.includes('no longer runs a server')) fail(`ouid's last exit was ${exited}`);
  if (fs.existsSync(path.join(userData, 'ouid', 'install'))) fail('it left its install behind');
  console.log('smoke-linux: passed');
}

let failed = false;
try {
  await main();
} catch (error) {
  failed = true;
  console.error(`smoke-linux: FAILED: ${error instanceof Error ? error.message : String(error)}`);
  for (const log of [path.join(userData, 'ouid', 'ouid.out.log'), path.join(userData, 'ouid', 'ouid.log')]) {
    if (fs.existsSync(log))
      console.error(
        `--- ${path.basename(log)} (tail)\n${fs.readFileSync(log, 'utf8').split('\n').slice(-30).join('\n')}`,
      );
  }
} finally {
  if (app) app.child.kill('SIGKILL');
  for (const unit of units()) {
    execFileSync('systemctl', ['--user', 'kill', '--signal=SIGKILL', unit], { stdio: 'ignore' });
    execFileSync('systemctl', ['--user', 'stop', unit], { stdio: 'ignore' });
  }
  for (const line of leftovers().split('\n').filter(Boolean)) {
    try {
      process.kill(Number(line.split(' ')[0]), 'SIGKILL');
    } catch {
      // already gone
    }
  }
  if (installedDeb) execFileSync('sudo', ['apt-get', 'remove', '-y', 'ouijit'], { stdio: 'ignore' });
  fs.rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
