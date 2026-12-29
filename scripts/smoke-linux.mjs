#!/usr/bin/env node
// Usage: xvfb-run -a node scripts/smoke-linux.mjs <build> [--update=<newer build>]
//   build: a Linux .zip; or a .tar.xz with its .manifest beside it, which website/public/install.sh installs
//   from a server on this computer. That one keeps Chromium's sandbox on, updates through the app, and with
//   --update=next to a copy of itself numbered higher.
//
// The Linux app and its ouid, as a user runs them, on a machine with a systemd
// user manager: launches the app with a throwaway HOME and user data, finds
// ouid running as a systemd user unit outside the app's scope, runs a terminal
// and stand-in chats on it, quits and relaunches the app and finds it back on
// the same ouid and terminal. With --update, installs the newer build over the
// running one, as a user does with a download, and finds the new app's ouid
// replaced the old one and took back the terminal and chats. Then quits and
// deletes the app, or runs the script's --uninstall, and finds nothing left running: no
// ouid, no holder, no unit.

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { IDENTITY } from '../src/appIdentities.mjs';
import { packLinuxArchive } from './pack-linux-archive.mjs';
import { serveReleases } from './release-server.mjs';

const ANSWER_TIMEOUT_MS = 90_000;
const CHAT_CASSETTE = path.join(import.meta.dirname, '..', 'e2e', 'cassettes', 'chat-switching');
const LIVE_CHATS = 2;
/** How long ouid waits, here, after its app is deleted before it ends; a user's waits two minutes. */
const APP_GONE_MS = 15_000;

const build = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const update = process.argv.find((arg) => arg.startsWith('--update='))?.slice(9);
// A socket path has to fit in sun_path, so the user-data directory stays short.
// Several builds at once are more than some distros' in-memory /tmp holds.
const root = fs.realpathSync(fs.mkdtempSync('/var/tmp/ouijit-smoke-'));
const userData = path.join(root, 'd');
const home = path.join(root, 'home');
const project = path.join(root, 'project');
const zipDir = path.join(root, 'app');
const scripted = !!build?.endsWith('.tar.xz');
const installRoot = path.join(home, '.local', 'share', 'ouijit');
const INSTALL_SCRIPT = path.join(import.meta.dirname, '..', 'website', 'public', 'install.sh');
/** The one the script adds for an install here, and no other's. */
const PROFILE = `/etc/apparmor.d/ouijit-${createHash('sha256').update(installRoot).digest('hex').slice(0, 12)}`;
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

/** Installs over whatever is there, as a user does with a newer download. */
function install(file) {
  sh('unzip', ['-q', '-o', path.resolve(file), '-d', zipDir]);
  const [dir] = fs.readdirSync(zipDir);
  return path.join(zipDir, dir, 'ouijit');
}

let releases = null;

function publish(archive) {
  const manifest = archive.replace(/\.tar\.xz$/, '.manifest');
  const version = /^version=(.*)$/m.exec(fs.readFileSync(manifest, 'utf8'))[1];
  releases.publish(version, [archive, manifest]);
  return version;
}

/** The build again, as the patch release after it. */
function nextBuild(archive) {
  const dir = path.join(root, 'next');
  fs.mkdirSync(dir);
  sh('tar', ['-xJpf', archive, '-C', dir]);
  const packaged = path.join(dir, fs.readdirSync(dir)[0]);
  const file = path.join(packaged, 'resources', 'app', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [major, minor, patch] = pkg.version.split('-')[0].split('.').map(Number);
  const prerelease = pkg.version.includes('-') ? '-next' : '';
  pkg.version = `${major}.${minor}.${patch + 1}${prerelease}`;
  fs.writeFileSync(file, JSON.stringify(pkg));
  const [packed] = packLinuxArchive(packaged, path.join(root, `release-${pkg.version}`), {
    identity: IDENTITY,
    arch: 'x64',
    version: pkg.version,
    level: '-0',
  });
  fs.rmSync(dir, { recursive: true });
  return packed;
}

/** `curl … | sh` in a terminal, answering yes to each question it asks but the last, which offers to start the app. */
async function runInstallScript(args = []) {
  const child = spawn('script', ['-qefc', `cat '${INSTALL_SCRIPT}' | sh -s -- ${args.join(' ')}`, '/dev/null'], {
    env: { ...appEnv(), SHELL: '/bin/sh', OUIJIT_INSTALL_BASE: releases.url },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let output = '';
  let asked = 0;
  child.stdout.on('data', (chunk) => {
    output += chunk;
    process.stdout.write(chunk);
    const questions = [...output.matchAll(/^.*\[(?:Y\/n|y\/N)\] /gm)];
    for (const [question] of questions.slice(asked)) child.stdin.write(question.includes('Start ') ? 'n\n' : 'y\n');
    asked = questions.length;
  });
  const code = await new Promise((resolve) => child.once('exit', resolve));
  if (code !== 0) fail(`the install script ended with ${code}`);
}

async function installWithScript(archive) {
  releases = await serveReleases();
  publish(path.resolve(archive));
  await runInstallScript();
  return path.join(installRoot, 'current', 'ouijit');
}

/** The app's own processes, one for each window, which after one restarted itself is not a child of this one. */
function appPids() {
  const parents = new Map();
  for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      if (!fs.readlinkSync(`/proc/${pid}/exe`).startsWith(path.join(installRoot, 'versions'))) continue;
      if (fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('--type=')) continue;
      parents.set(Number(pid), Number(fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/^PPid:\s*(\d+)/m)[1]));
    } catch {
      // gone, or another user's
    }
  }
  // One the app is starting a program with is still a copy of it until that program runs.
  return [...parents.keys()].filter((pid) => !parents.has(parents.get(pid)));
}

const versionOfPid = (pid) => path.basename(path.dirname(fs.readlinkSync(`/proc/${pid}/exe`)));

function appEnv() {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('OUIJIT_'))),
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    OUIJIT_TEST_USER_DATA: userData,
    OUIJIT_E2E: '1',
    OUIJIT_E2E_STUB_AGENTS: '1',
    OUIJIT_E2E_CHAT: CHAT_CASSETTE,
    OUIJIT_RETIRE_IDLE_MS: String(APP_GONE_MS),
    // With nothing newer there yet, for the check at each launch.
    ...(releases && { OUIJIT_UPDATE_FEED: releases.url }),
  };
}

function launch(executable, extraEnv = {}) {
  const env = { ...appEnv(), ...extraEnv };
  fs.rmSync(path.join(userData, 'e2e-api.json'), { force: true });
  // A zip does not have the script's AppArmor profile.
  const args = ['--password-store=basic', ...(scripted ? [] : ['--no-sandbox'])];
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
  if (running.pid) {
    process.kill(running.pid, 'SIGTERM');
    await until('the app to quit', async () => !alive(running.pid), 20_000);
    return;
  }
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

/** Check for Updates… in the running version, with its offer taken, up to the new version's window. */
async function updateThroughApp(executable, archive) {
  const newer = publish(archive);
  await quit();
  fs.writeFileSync(path.join(userData, 'e2e-update-feed'), releases.url);
  launch(executable);
  const before = app;
  const code = await Promise.race([before.exited, sleep(ANSWER_TIMEOUT_MS).then(() => 'timeout')]);
  if (code !== 0) fail(`the app did not restart for the update (${code}):\n${before.output().slice(-3000)}`);
  fs.rmSync(path.join(userData, 'e2e-api.json'), { force: true });
  const pid = await until('the app to open again', async () => appPids()[0]);
  app = { pid };
  await until('its window', async () => fs.existsSync(path.join(userData, 'e2e-api.json')));
  const running = versionOfPid(pid);
  if (running !== newer) fail(`${running} opened, not ${newer}`);
  const versions = path.join(installRoot, 'versions');
  await until('the old version to be deleted', async () => fs.readdirSync(versions).join() === newer);
}

/** With the script's switch to a later version, a second window is still the version of the first, until both quit. */
async function secondWindow(executable, archive) {
  const first = versionOfPid(app.pid);
  const later = publish(archive);
  await runInstallScript();
  launch(executable, { OUIJIT_DISABLE_UPDATES: '1' });
  const code = await Promise.race([app.exited, sleep(20_000).then(() => 'timeout')]);
  if (code !== 0) fail(`the later version did not hand over (${code}):\n${app.output().slice(-3000)}`);
  await until('both windows', async () => appPids().length === 2);
  await sleep(3000);
  const pids = appPids();
  const versions = pids.map(versionOfPid);
  if (versions.join() !== [first, first].join()) fail(`${versions} are open, not two of ${first}`);
  for (const pid of pids) {
    app = { pid };
    await quit();
  }
  launch(executable, { OUIJIT_DISABLE_UPDATES: '1' });
  await windowUp();
  const [opened] = appPids().map(versionOfPid);
  if (opened !== later) fail(`${opened} opened, not ${later}`);
  // Uninstalling asks it, and it replaces the older one only once the window is up.
  await until('its ouid', async () => {
    const client = await connect().catch(() => null);
    client?.close();
    return client?.hello.version.startsWith(later);
  });
}

async function main() {
  if (!build) fail('usage: smoke-linux.mjs <build.zip|build.tar.xz> [--update=<newer build>]');
  if (process.getuid() === 0) fail('run it as a normal user: root can read files a user cannot');
  if (!process.env.DISPLAY) fail('no DISPLAY: run it under xvfb-run -a');
  try {
    sh('systemctl', ['--user', 'show-environment']);
  } catch {
    fail('no systemd user manager to run ouid in');
  }
  for (const dir of [userData, home, project]) fs.mkdirSync(dir, { recursive: true });

  say('install the app');
  let executable = scripted ? await installWithScript(build) : install(build);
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
  // One that starts ends the terminals of folders that are not projects.
  sh('git', ['init', '-q', project]);
  const added = await client.invoke('add-project', [project]);
  if (!added?.success) fail(`add-project: ${JSON.stringify(added)}`);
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

  let latest;
  if (update) {
    if (scripted) {
      say('update through the app, which restarts itself');
      const newer = update === 'next' ? nextBuild(path.resolve(build)) : path.resolve(update);
      // Now, since packing keeps the server from answering an app that looks for updates.
      latest = nextBuild(newer);
      await updateThroughApp(executable, newer);
    } else {
      say('install the update over the running app and ouid');
      executable = install(update);
      await quit();
      if (!alive(ouidPid)) fail('ouid went with the install');

      say(`launch ${appVersion(executable)}, which replaces the older ouid`);
      launch(executable);
      await windowUp();
    }
    const newer = appVersion(executable);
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

  if (latest) {
    say('open a second window once the script has switched to a later version');
    await secondWindow(executable, latest);
  }

  say('quit the app and remove it');
  await quit();
  if (scripted) {
    await runInstallScript(['--uninstall']);
    const left = sh('find', [path.join(home, '.local'), '-name', '*ouijit*']);
    if (left) fail(`the install script left:\n${left}`);
    // Before the wait: ouid deletes it too, once it finds its app gone.
    if (fs.existsSync(path.join(userData, 'ouid', 'install'))) fail('it left its install behind');
  } else fs.rmSync(path.dirname(executable), { recursive: true, force: true });

  const limitMs = scripted ? 30_000 : APP_GONE_MS + 30_000;
  say(`find ouid, its holders and its unit gone within ${limitMs / 1000}s`);
  await until('nothing left running', async () => !leftovers() && !units().length, limitMs).catch(() =>
    fail(`left running:\n${leftovers()}\nunits: ${units().join(', ')}`),
  );
  if (fs.existsSync(path.join(userData, 'ouid', 'install'))) fail('it left its install behind');
  if (!fs.existsSync(path.join(userData, 'ouijit.db'))) fail("it deleted the user's data");
  if (!scripted) {
    const exited = fs
      .readFileSync(path.join(userData, 'ouid', 'ouid.log'), 'utf8')
      .split('\n')
      .filter((line) => line.includes('"msg":"exited"'))
      .at(-1);
    if (!exited?.includes('no longer runs a server')) fail(`ouid's last exit was ${exited}`);
  }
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
  if (app?.child) app.child.kill('SIGKILL');
  releases?.close();
  if (fs.existsSync(PROFILE)) {
    execFileSync('sudo', ['apparmor_parser', '-R', PROFILE], { stdio: 'ignore' });
    execFileSync('sudo', ['rm', '-f', PROFILE], { stdio: 'ignore' });
  }
  for (const unit of units()) {
    for (const args of [
      ['kill', '--signal=SIGKILL', unit],
      ['stop', unit],
    ]) {
      try {
        execFileSync('systemctl', ['--user', ...args], { stdio: 'ignore' });
      } catch {
        // already gone
      }
    }
  }
  for (const line of leftovers().split('\n').filter(Boolean)) {
    try {
      process.kill(Number(line.split(' ')[0]), 'SIGKILL');
    } catch {
      // already gone
    }
  }
  fs.rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
