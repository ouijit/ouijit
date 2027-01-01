#!/usr/bin/env node
// Usage: node scripts/smoke-ouid.mjs [build] [--seconds=N] [--update=<zip>] [--skip-keychain]
//   build: a .dmg, a .app, or a payload directory (scripts/build-ouid-payload.mjs).
//   Defaults to `npm run package` output for this Mac.
//
// Installs the build's ouid as the app does, into a throwaway user-data
// directory, and starts it as the app does: a launchd job of its own,
// bootstrapped from a plist beside the install, with nothing on stdout or
// stderr and a throwaway HOME. It opens no window. Passes when ouid stays up,
// answers its socket, runs a terminal, keeps a Linear key in the login Keychain
// without asking (removed again at the end), and prints no FATAL.
//
// With --update, the build is a copy, and once that passes, the zip is fetched
// from scripts/update-serve.mjs's feed and installed over the copy the way
// Check for Updates… installs one, by Squirrel's own ShipIt (told not to
// relaunch the app), with ouid still running. Then ouid is stopped and the new
// bundle's installed and started, as the app does on launch; it has to read the
// Linear key back and take back the terminal the old one left running. The
// updated app is launched and quit, and the bundle has to keep its name, with
// a bookmark made before the update, as the Dock keeps for a pinned app,
// still finding it.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { build as esbuild } from 'esbuild';
import koffi from 'koffi';
import { askForDockIcon } from './dockIcon.mjs';
import { privateTemp } from './tests/privateTemp.mjs';

const STAY_UP_MS = 1000 * Number(process.argv.find((arg) => arg.startsWith('--seconds='))?.slice(10) ?? 35);
const ANSWER_TIMEOUT_MS = 30_000;
const TERMINAL_OUTPUT = 'ouid-smoke-42';
const LINEAR_KEY = 'linear:credential';
const CHAT_CASSETTE = path.join(import.meta.dirname, '..', 'e2e', 'cassettes', 'chat-switching');
const LIVE_CHATS = 3;
const APP_UP_MS = 10_000;
/** An Intel runner has taken over a minute to open an app it has not run before. */
const WINDOW_TIMEOUT_MS = 180_000;
/** Numbered lines a terminal prints, a quarter second apart, across the app replacing its ouid, until this exists. */
const STOP_TICKS = 'stop-ticks';
const MAX_TICKS = 1200;
const keychain = !process.argv.includes('--skip-keychain');
const updateZip = process.argv.find((arg) => arg.startsWith('--update='))?.slice(9);
if (updateZip) askForDockIcon();

// A socket path has to fit in sun_path, so the user-data directory stays short.
const root = privateTemp('smoke-');
const userData = path.join(root, 'd');
const home = path.join(root, 'home');
const mount = path.join(root, 'mount');
let mounted = false;
let job = null;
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
    const dir = path.join('out', `Ouijit-darwin-${process.arch}`);
    const app = fs.existsSync(dir) && fs.readdirSync(dir).find((name) => name.endsWith('.app'));
    if (!app) fail(`no build given and none in ${dir}; run npm run package`);
    return path.resolve(dir, app);
  }
  if (build.endsWith('.app')) return path.resolve(build);
  if (fs.existsSync(path.join(build, 'ouid.cjs'))) return path.resolve(build);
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

/** The payload an app ships its ouid in, or the build itself when it is one. */
function payloadOf(build) {
  return build.endsWith('.app') ? path.join(build, 'Contents', 'Resources', 'ouid') : build;
}

function versionOf(payload) {
  const info = path.join(payload, 'Ouijit Server.app', 'Contents', 'Info.plist');
  return JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', info], { encoding: 'utf8' }))
    .CFBundleVersion;
}

/** The app's own install and launchd code, bundled from this checkout for a script to call. */
async function appCode() {
  const outfile = path.join(root, 'app-code.mjs');
  await esbuild({
    stdin: {
      contents: `export { ensureLocalInstall } from './src/ouid/localInstall';
export { bootoutJob, localLabel, startJob } from './src/ouid/launch';`,
      resolveDir: path.resolve(import.meta.dirname, '..'),
      loader: 'ts',
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  });
  return import(outfile);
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

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function leftovers() {
  try {
    return execFileSync('pgrep', ['-fl', '--', root], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

/** Install the build's ouid and start it, as the app does on launch. */
async function installAndStart(code, build) {
  const payload = payloadOf(build);
  say('install ouid');
  const installed = await code.ensureLocalInstall({ userData, payloadDir: payload, version: versionOf(payload) });
  console.log(`smoke-ouid: ${installed.version} in ${installed.root}${installed.upgraded ? ', upgraded' : ''}`);
  console.log(`smoke-ouid: ${installed.program.join(' ')}`);
  say('start ouid as a launchd job');
  job = code.localLabel(userData);
  await code.startJob(
    job,
    {
      program: installed.program[0],
      args: [...installed.program.slice(1), '--local', `--user-data=${userData}`],
      logPath: path.join(userData, 'ouid', 'ouid.out.log'),
      env: {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: home,
        USER: os.userInfo().username,
        TMPDIR: os.tmpdir(),
        // Chats whose agents replay a recording, live across the update.
        ...(updateZip && { OUIJIT_E2E: '1', OUIJIT_E2E_RUN_DIR: root, OUIJIT_E2E_STUB_AGENTS: '1', OUIJIT_E2E_CHAT: CHAT_CASSETTE }),
      },
    },
    path.join(userData, 'ouid', 'launchd', `${job}.plist`),
  );
  return installed;
}

async function answering(installed) {
  say('connect to its socket');
  const client = await until('an answer on its socket', () => connect(), ANSWER_TIMEOUT_MS);
  console.log(`smoke-ouid: ouid ${client.hello.version}, pid ${client.hello.pid}`);
  if (client.hello.version !== installed.version)
    fail(`ouid ${client.hello.version} answers, not the ${installed.version} installed`);
  return client;
}

async function stopOuid(code, client) {
  client.close();
  await code.bootoutJob(job);
  job = null;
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

/** Chats with their agents running, as a user has open when they update. */
async function startChats(client) {
  say(`start ${LIVE_CHATS} chats`);
  await client.invoke('settings:set-global', ['chat:enabled', '1']);
  const ids = [];
  for (let i = 0; i < LIVE_CHATS; i++) {
    ids.push((await client.invoke('homeChat:new', [])).info.id);
  }
  return ids;
}

async function checkChatsResumed(client, chats) {
  say('find every chat resumed by the new ouid');
  await until(
    'the chats to come back',
    async () => {
      const live = (await client.invoke('chat:list-live', [])).map((info) => info.id);
      return chats.every((id) => live.includes(id));
    },
    ANSWER_TIMEOUT_MS,
  );
}

function appLog() {
  const file = path.join(home, 'Library', 'Logs', 'ouijit', 'ouijit.log');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
}

function appLogErrors() {
  return appLog().filter((line) => line.includes('"level":"error"'));
}

/** It replaced the ouid running older than itself, and connected to the one it started. */
function checkUpdateLaunch() {
  say('find it replaced the older ouid');
  const lines = appLog().flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
  const asked = lines.findIndex((line) => line.msg?.startsWith('ouid is older than the app'));
  if (asked < 0) fail('it never replaced the older ouid');
  const lost = lines.findIndex((line, i) => i > asked && line.msg === 'lost ouid; reconnecting');
  const back = lines.findIndex((line, i) => i > lost && line.msg === 'connected to ouid');
  if (lost < 0 || back < 0) fail('it never connected to the ouid it started');
  const swap = Date.parse(lines[back].ts) - Date.parse(lines[lost].ts);
  console.log(`smoke-ouid: talking to the new ouid ${swap} ms after the old one went`);
  return { from: Date.parse(lines[lost].ts), to: Date.parse(lines[back].ts) };
}

/** Every line the terminal printed while no ouid was there to read it, once each and in order. */
async function checkNothingLost(client, ptyId, printingFrom, swap) {
  if (swap.from < printingFrom)
    fail('the swap was not while the terminal was printing, so it shows nothing about lost output');
  say('find every line the terminal printed across the swap');
  fs.writeFileSync(path.join(root, STOP_TICKS), '');
  const output = await until(
    'the terminal to finish printing',
    async () => {
      const { bufferedOutput = '' } = await client.invoke('pty:reconnect', [ptyId]);
      return bufferedOutput.includes('ticks-42') && bufferedOutput;
    },
    ANSWER_TIMEOUT_MS,
  );
  const ticks = [...output.matchAll(/^tick-(\d+)\r?$/gm)].map((match) => Number(match[1]));
  const expected = Array.from({ length: ticks.length }, (_, i) => i + 1);
  if (!ticks.length || ticks.length === MAX_TICKS || ticks.join() !== expected.join())
    fail(`the terminal's lines came back as ${ticks.join(' ')}`);
}

/**
 * Launches the updated app from where ShipIt put it, under the old lowercase
 * name, window hidden, against the ouid that just took over with its chats:
 * it has to stay up without an error, and quit leaving the bundle where it is.
 */
async function runUpdatedApp(installed, chats, pin) {
  say('launch the updated app');
  const executable = path.join(
    installed,
    'Contents',
    'MacOS',
    plistOf(path.join(installed, 'Contents', 'Info.plist')).CFBundleExecutable,
  );
  const app = spawn(executable, [], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      USER: os.userInfo().username,
      TMPDIR: os.tmpdir(),
      OUIJIT_E2E: '1',
      OUIJIT_E2E_RUN_DIR: root,
      OUIJIT_E2E_STUB_AGENTS: '1',
      OUIJIT_E2E_CHAT: CHAT_CASSETTE,
      OUIJIT_TEST_USER_DATA: userData,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  app.stdout.on('data', (chunk) => (output += chunk));
  app.stderr.on('data', (chunk) => (output += chunk));
  const exited = new Promise((resolve) => app.once('exit', (code, signal) => resolve({ code, signal })));
  const early = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(null), APP_UP_MS))]);
  if (early) fail(`it exited at launch (${early.code ?? early.signal}):\n${output.slice(-2000)}`);
  await until('its window', async () => fs.existsSync(path.join(userData, 'e2e-api.json')), WINDOW_TIMEOUT_MS);
  // The app starts ouid again as its own job, which resumes the chats.
  const client = await until('an answer on its socket', () => connect(), ANSWER_TIMEOUT_MS);
  await checkChatsResumed(client, chats);
  client.close();
  const errors = appLogErrors();
  if (errors.length) fail(`it logged errors:\n${errors.slice(0, 5).join('\n')}`);
  const swap = checkUpdateLaunch();

  say('quit the app, which leaves its bundle as it is');
  app.kill('SIGTERM');
  const { code, signal } = await Promise.race([
    exited,
    new Promise((resolve) => setTimeout(() => resolve({ code: 'timeout' }), 20_000)),
  ]);
  if (code !== 0) fail(`it quit with ${code ?? signal}:\n${output.slice(-2000)}`);
  const left = fs.readdirSync(path.dirname(installed));
  if (left.join() !== 'ouijit.app') fail(`the bundle was moved: ${left.join(', ')}`);
  const pinned = resolveBookmark(pin);
  if (pinned !== installed) fail(`a Dock pin made before the update finds ${pinned ?? 'nothing'}`);
  execFileSync('codesign', ['--verify', '--deep', '--strict', installed]);
  const info = plistOf(path.join(installed, 'Contents', 'Info.plist'));
  const shown = [info.CFBundleName, info.CFBundleDisplayName ?? info.CFBundleName, info.CFBundleExecutable];
  if (shown.some((name) => name !== 'Ouijit')) fail(`it shows as ${shown.join(', ')}`);
  if (info.CFBundleIdentifier !== 'com.electron.ouijit') fail(`its bundle id is ${info.CFBundleIdentifier}`);
  return swap;
}

const coreFoundation = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
const urlFromPath = coreFoundation.func(
  'void *CFURLCreateFromFileSystemRepresentation(void *alloc, const uint8_t *buffer, long length, bool isDirectory)',
);
const createBookmark = coreFoundation.func(
  'void *CFURLCreateBookmarkData(void *alloc, void *url, unsigned long options, void *keys, void *relativeTo, void *error)',
);
const resolveBookmarkData = coreFoundation.func(
  'void *CFURLCreateByResolvingBookmarkData(void *alloc, void *bookmark, unsigned long options, void *relativeTo, void *keys, void *stale, void *error)',
);
const pathFromUrl = coreFoundation.func(
  'bool CFURLGetFileSystemRepresentation(void *url, bool resolveAgainstBase, uint8_t *buffer, long length)',
);
const release = coreFoundation.func('void CFRelease(void *ref)');
const WITHOUT_UI_OR_MOUNTING = (1 << 8) | (1 << 9);

/** A bookmark to `file`, the kind the Dock keeps for a pinned app. */
function bookmarkOf(file) {
  const bytes = Buffer.from(file);
  const url = urlFromPath(null, bytes, bytes.length, true);
  const bookmark = createBookmark(null, url, 0, null, null, null);
  release(url);
  if (!bookmark) fail(`no bookmark for ${file}`);
  return bookmark;
}

function resolveBookmark(bookmark) {
  const url = resolveBookmarkData(null, bookmark, WITHOUT_UI_OR_MOUNTING, null, null, null, null);
  if (!url) return null;
  const buffer = Buffer.alloc(4096);
  const ok = pathFromUrl(url, true, buffer, buffer.length);
  release(url);
  return ok ? buffer.toString('utf8', 0, buffer.indexOf(0)) : null;
}

/** The process macOS names in a privacy prompt for `pid`, and keeps its grants under. */
const responsibleFor = koffi
  .load('/usr/lib/libSystem.B.dylib')
  .func('int responsibility_get_pid_responsible_for_pid(int pid)');

function plistOf(file) {
  return JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }));
}

/** Prompts name the bundle's file and executable, not CFBundleName: every one of them has to read Ouijit Server. */
function checkIdentity(installed, client, ptyId) {
  say('check that its privacy prompts name Ouijit Server');
  const executable = installed.program[0];
  const bundle = path.dirname(path.dirname(path.dirname(executable)));
  const info = plistOf(path.join(bundle, 'Contents', 'Info.plist'));
  const names = [path.basename(bundle, '.app'), path.basename(executable), info.CFBundleName, info.CFBundleDisplayName];
  if (names.some((name) => name !== 'Ouijit Server')) fail(`it would be named ${names.join(', ')}`);
  // Its terminals' programs answer to it, so it carries what lets them ask for the microphone and camera.
  const usage = ['NSMicrophoneUsageDescription', 'NSCameraUsageDescription'].filter((key) => !info[key]);
  if (usage.length) fail(`its Info.plist has no ${usage.join(', ')}`);
  if (!fs.existsSync(path.join(bundle, 'Contents', 'Resources', `${info.CFBundleIconFile}.icns`)))
    fail(`it has no icon, so privacy lists show a blank one`);
  const entitlements = execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', bundle], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const missing = ['com.apple.security.device.audio-input', 'com.apple.security.device.camera'].filter(
    (key) => !entitlements.includes(key),
  );
  if (missing.length) fail(`it is signed without ${missing.join(', ')}`);
  const holder = Number(
    execFileSync('pgrep', ['-f', `ouijit-holder.*--${ptyId.split('-').at(-1)}\.sock`], { encoding: 'utf8' }).trim(),
  );
  const shell = Number(
    execFileSync('pgrep', ['-P', String(holder)], { encoding: 'utf8' })
      .trim()
      .split('\n')[0],
  );
  // The holder answers for its terminal itself, and has to be taken for this same bundle.
  const answering = [holder, shell].map((pid) => responsibleFor(pid));
  if (answering.some((pid) => pid !== holder))
    fail(`its terminal answers to ${answering.join(', ')}, not its holder (${holder})`);
  const holderPath = execFileSync('ps', ['-o', 'comm=', '-p', String(holder)], { encoding: 'utf8' }).trim();
  if (path.dirname(holderPath) !== path.dirname(fs.realpathSync(executable)))
    fail(`its holder runs from ${holderPath}`);
  const identity = (file) => {
    const out = spawnSync('codesign', ['-dv', file], { encoding: 'utf8' }).stderr;
    return [/^Identifier=(.*)$/m.exec(out)?.[1], /^TeamIdentifier=(.*)$/m.exec(out)?.[1]].join(' ');
  };
  if (identity(holderPath) !== identity(executable))
    fail(`its holder is signed as ${identity(holderPath)}, not ${identity(executable)}`);
}

async function main() {
  const build = locateApp(process.argv.slice(2).find((arg) => !arg.startsWith('--')));
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
  // The login keychain is found under HOME.
  fs.symlinkSync(path.join(os.homedir(), 'Library', 'Keychains'), path.join(home, 'Library', 'Keychains'));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  execFileSync('git', ['init', '-q', project]);
  const code = await appCode();
  let app = build;
  if (updateZip) {
    // Installed as builds before Ouijit.app were named, which an update keeps.
    app = path.join(root, 'installed', 'ouijit.app');
    execFileSync('ditto', [build, app]);
  }

  const startedAt = Date.now();
  const installed = await installAndStart(code, app);
  let client = await answering(installed);

  say('add a project and run a terminal in it');
  const added = await client.invoke('add-project', [project]);
  if (!added?.success) fail(`add-project: ${JSON.stringify(added)}`);
  const spawned = await client.invoke('pty:spawn', [{ cwd: project, projectPath: project, cols: 80, rows: 24 }]);
  if (!spawned?.success) fail(`pty:spawn: ${JSON.stringify(spawned)}`);
  client.send('pty:write', [spawned.ptyId, `echo ouid-smoke-$((6*7))\r`]);
  await until('the terminal to print', printed(client, spawned.ptyId, TERMINAL_OUTPUT), 15_000);
  checkIdentity(installed, client, spawned.ptyId);

  say('reconnect and take the terminal back');
  client.close();
  client = await answering(installed);
  const again = await client.invoke('pty:reconnect', [spawned.ptyId]);
  if (!again?.success) fail(`pty:reconnect: ${JSON.stringify(again)}`);
  client.send('pty:write', [spawned.ptyId, 'echo reconnected-$((6*7))\r']);
  await until('the terminal to print after reconnecting', printed(client, spawned.ptyId, 'reconnected-42'), 15_000);

  const chats = updateZip ? await startChats(client) : [];

  say('keep a Linear key in the Keychain and read it back');
  if (keychain && !(await client.invoke('linear:adopt-key', [LINEAR_KEY, 'ouid-smoke-secret'])).adopted)
    fail('ouid could not keep a key in the Keychain without asking');

  const update = updateZip && (await fetchUpdate());

  say(`stay up for ${STAY_UP_MS / 1000}s`);
  await until('the time to pass', async () => Date.now() - startedAt >= STAY_UP_MS, STAY_UP_MS + 5000);
  const status = await client.invoke('ouid:status', []);
  if (status.pid !== client.hello.pid) fail('ouid was replaced while running');

  say('find no FATAL in its output');
  const found = fatals();
  if (found.length) fail(`${found.length} FATAL lines:\n${found.slice(0, 5).join('\n')}`);

  let last = client;
  if (updateZip) {
    const pin = bookmarkOf(app);
    shipIt(app, update);
    say('stop ouid once its chats finish, as the app does for a newer one');
    // ouid may exit before it answers.
    await last.invoke('ouid:stop-for-update', []).catch(() => undefined);
    await until(
      'the old ouid to go',
      async () =>
        // A socket that accepts and never says hello, as one going away can, counts as answering.
        !(await Promise.race([
          connect().then(
            (next) => (next.close(), true),
            () => false,
          ),
          new Promise((resolve) => setTimeout(() => resolve(true), 2000)),
        ])),
      ANSWER_TIMEOUT_MS,
    );
    // launchd does nothing for a job whose process is still ending. The app starts ouid again until it answers.
    await until('its process to end', async () => !isRunning(last.hello.pid), ANSWER_TIMEOUT_MS);
    last.close();
    last = await answering(await installAndStart(code, app));
    say('read the Linear key back after the update');
    if (keychain && !(await last.invoke('linear:adopt-key', [LINEAR_KEY, 'smoke-unused'])).adopted)
      fail('the key kept before the update could not be read');
    say('take back the terminal the old ouid left running');
    const back = await last.invoke('pty:reconnect', [spawned.ptyId]);
    if (!back?.success) fail(`pty:reconnect: ${JSON.stringify(back)}`);
    last.send('pty:write', [spawned.ptyId, 'echo after-update-$((6*7))\r']);
    await until('the terminal to print after the update', printed(last, spawned.ptyId, 'after-update-42'), 15_000);
    const found = fatals();
    if (found.length) fail(`${found.length} FATAL lines:\n${found.slice(0, 5).join('\n')}`);
    await checkChatsResumed(last, chats);
    // What a swap has to keep is what a user would lose: a terminal's output while no ouid reads it.
    const printingFrom = Date.now();
    last.send('pty:write', [
      spawned.ptyId,
      `i=0; while [ ! -e ${path.join(root, STOP_TICKS)} ] && [ $i -lt ${MAX_TICKS} ]; do i=$((i+1)); echo tick-$i; sleep 0.25; done; echo ticks-$((6*7))\r`,
    ]);
    const swap = await runUpdatedApp(app, chats, pin);
    last.close();
    last = await until('an answer on its socket', () => connect(), ANSWER_TIMEOUT_MS);
    await checkNothingLost(last, spawned.ptyId, printingFrom, swap);
  }

  say('forget the Linear key');
  const forgot = keychain ? await last.invoke('linear:set-credential', ['']) : { success: true };
  if (!forgot?.success) fail(`linear:set-credential: ${JSON.stringify(forgot)}`);

  say('end the terminal and stop ouid, as booting out its job does');
  last.send('pty:kill', [spawned.ptyId]);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await stopOuid(code, last);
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
  if (job) spawnSync('/bin/launchctl', ['bootout', `gui/${os.userInfo().uid}/${job}`]);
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
