#!/usr/bin/env node
// Usage: node scripts/smoke-upgrade.mjs [--from=<stable zip>] [--to=<update zip>]
//   --from: the published stable release's macOS zip; downloaded from the v1.12.0 release if omitted.
//   --to:   this branch's update zip; defaults to npm run make's.
//
// The path every stable user takes into the beta and back out of it. The
// stable app is unpacked into a throwaway folder and run there, window
// hidden, on throwaway user data with stand-in agents: it is given projects,
// tasks, a running terminal, a chat with history, a Linear key and settings.
// It is updated as Check for Updates… updates it, by its own Squirrel's ShipIt,
// and the updated app has to come up with all of it, install and start its
// server, keep the bundle's name and a Dock pin made before. Then the stable
// app is put back as a tester going back would, and it has to come up with the
// data, while the server it cannot use stops and removes itself.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from '@playwright/test';
import koffi from 'koffi';
import { NAMED_AGENTS } from './agents.mjs';
import { askForDockIcon } from './dockIcon.mjs';
import { privateTemp } from './tests/privateTemp.mjs';

askForDockIcon();

const PORT = 9334;
const STABLE_TAG = 'v1.12.0';
const UP_MS = 10_000;
const RETIRE_MS = 90_000;
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const fromZip = arg('from');
const toZip = arg('to') ?? path.join('out', 'make', 'zip', 'darwin', process.arch, `ouijit-darwin-${process.arch}.zip`);

const root = privateTemp('up-');
const home = path.join(root, 'home');
const userData = path.join(root, 'd');
const bin = path.join(root, 'bin');
const project = path.join(root, 'project');
const cassettes = path.join(root, 'cassettes');
const installed = path.join(root, 'installed', 'ouijit.app');
const db = path.join(userData, 'ouijit.db');
const LINEAR_KEY = 'lin_api_smoke_upgrade';
const linearAccount = `linear:credential@${createHash('sha256').update(userData).digest('hex').slice(0, 8)}`;
const findings = [];
let step = 'start';
let running = null;
let launches = 0;

function say(name) {
  step = name;
  console.log(`smoke-upgrade: ${name}`);
}
function note(text) {
  findings.push(text);
  console.log(`smoke-upgrade:   ${text}`);
}
function fail(message) {
  throw new Error(`${step}: ${message}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check().catch(() => undefined);
    if (value) return value;
    if (Date.now() > deadline) fail(`timed out waiting for ${what}`);
    await sleep(250);
  }
}
const plistOf = (file) =>
  JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }));
const versionOf = (app) => plistOf(path.join(app, 'Contents', 'Info.plist')).CFBundleShortVersionString;
const sql = (query) => execFileSync('sqlite3', ['-json', db, query], { encoding: 'utf8' }).trim() || '[]';

function unpack(zip, into) {
  fs.mkdirSync(into, { recursive: true });
  execFileSync('ditto', ['-x', '-k', zip, into]);
  const app = fs.readdirSync(into).find((name) => name.endsWith('.app'));
  if (!app) fail(`no .app in ${zip}`);
  execFileSync('codesign', ['--verify', '--deep', '--strict', path.join(into, app)]);
  return path.join(into, app);
}

function setUp() {
  say('set up a throwaway home, stand-in agents and a project');
  fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
  // Electron's safeStorage and ouid's Keychain find the login keychain under HOME.
  fs.symlinkSync(path.join(os.homedir(), 'Library', 'Keychains'), path.join(home, 'Library', 'Keychains'));
  fs.mkdirSync(bin);
  for (const { command } of Object.values(NAMED_AGENTS)) {
    fs.writeFileSync(path.join(bin, command), '#!/bin/sh\necho "stand-in: no real agent here" >&2\nexit 97\n', {
      mode: 0o755,
    });
  }
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'README.md'), '# upgrade\n');
  execFileSync('sh', ['-c', 'git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -q -m init'], {
    cwd: project,
  });
  // The stable release's own recording of a Chat turn, replayed by whichever app runs it.
  fs.mkdirSync(cassettes);
  fs.writeFileSync(
    path.join(cassettes, 'chat-turn.json'),
    execFileSync('git', ['show', `${STABLE_TAG}:e2e/cassettes/chat-turn.json`]),
  );
}

function env() {
  return {
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: home,
    USER: os.userInfo().username,
    TMPDIR: os.tmpdir(),
    OUIJIT_E2E: '1',
    OUIJIT_E2E_RUN_DIR: root,
    OUIJIT_E2E_STUB_AGENTS: '1',
    OUIJIT_E2E_CHAT: path.join(cassettes, 'chat-turn'),
    OUIJIT_TEST_USER_DATA: userData,
    // How long a server whose app went back waits for one to connect before it removes itself.
    OUIJIT_RETIRE_IDLE_MS: '3000',
  };
}

/** The app from where it is installed, window hidden, driven over its debugging port. */
async function launch(label) {
  say(`launch ${label}`);
  fs.rmSync(path.join(userData, 'e2e-api.json'), { force: true });
  const executable = path.join(
    installed,
    'Contents',
    'MacOS',
    plistOf(path.join(installed, 'Contents', 'Info.plist')).CFBundleExecutable,
  );
  const logFile = path.join(root, `app-${++launches}.log`);
  const out = fs.openSync(logFile, 'w');
  const proc = spawn(executable, [`--remote-debugging-port=${PORT}`], { env: env(), stdio: ['ignore', out, out] });
  const exited = new Promise((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })));
  running = { proc, exited };
  const early = await Promise.race([exited, sleep(UP_MS).then(() => null)]);
  if (early)
    fail(`it exited at launch (${early.code ?? early.signal}):\n${fs.readFileSync(logFile, 'utf8').slice(-2000)}`);
  const api = await until(
    'its API',
    async () => JSON.parse(fs.readFileSync(path.join(userData, 'e2e-api.json'), 'utf8')),
    60_000,
  );
  const browser = await until('its debugging port', () => chromium.connectOverCDP(`http://127.0.0.1:${PORT}`), 30_000);
  const page = await until(
    'its window',
    async () =>
      browser
        .contexts()[0]
        ?.pages()
        .find((p) => !p.url().startsWith('devtools')),
    30_000,
  );
  await page.waitForFunction(() => !!window.api, null, { timeout: 30_000 });
  // Before ouid, the app carried the CLI as a script; since, every session runs the `ouijit` command it installs.
  const script = path.join(installed, 'Contents', 'Resources', 'app', 'cli', 'ouijit.js');
  const [command, ...first] = fs.existsSync(script)
    ? [process.execPath, script]
    : [path.join(home, '.config', 'Ouijit', 'bin', 'ouijit')];
  // The published version takes only a token, from its environment.
  const access = api.credentialFile
    ? { OUIJIT_CREDENTIAL_FILE: api.credentialFile }
    : { OUIJIT_API_TOKEN: api.token };
  const cli = (...args) => {
    const result = spawnSync(command, [...first, '--project', project, ...args], {
      env: { ...env(), OUIJIT_API_URL: api.url, ...access },
      encoding: 'utf8',
      cwd: project,
    });
    if (result.status !== 0) throw new Error(`ouijit ${args.join(' ')}: ${result.stderr || result.stdout}`);
    return result.stdout.trim() ? JSON.parse(result.stdout) : null;
  };
  return { proc, exited, browser, page, cli, logFile, label };
}

async function quit(app) {
  say(`quit ${app.label}`);
  await app.browser.close().catch(() => undefined);
  app.proc.kill('SIGTERM');
  const { code, signal } = await Promise.race([app.exited, sleep(30_000).then(() => ({ code: 'timeout' }))]);
  running = null;
  if (code !== 0) fail(`it quit with ${code ?? signal}:\n${fs.readFileSync(app.logFile, 'utf8').slice(-2000)}`);
}

const evaluate = (app, fn, value) => app.page.evaluate(fn, value);

async function chatTranscript(app, id) {
  return evaluate(app, async (cid) => JSON.stringify((await window.api.chat.snapshot(cid)) ?? null), id);
}

/** What a stable user has: projects, tasks, a terminal running, a chat with history, a Linear key and settings. */
async function seed(app) {
  say('give the stable app a project, tasks, settings and a Linear key');
  app.cli('project', 'add', project);
  app.cli('script', 'set', '--name', 'Test', '--command', 'echo test');
  app.cli('hook', 'set', 'start', '--name', 'Agent', '--command', 'echo started');
  app.cli('theme', 'use', 'dracula');
  app.cli('task', 'create', 'Alpha', '--prompt', 'the first task');
  app.cli('task', 'create', 'Gamma');
  app.cli('task', 'set-status', '2', 'in_review', '--skip-hook');
  app.cli('task', 'create-and-start', 'Beta', '--hook-command', 'printf "seeded-%s\\n" 42; exec /bin/sh');
  await evaluate(app, (p) => window.api.setProjectIconColor(p, '#123456'), project);
  const stored = await evaluate(app, (key) => window.api.linear.setCredential(key), LINEAR_KEY);
  if (stored && stored.success === false) fail(`Linear key: ${JSON.stringify(stored)}`);

  say('run a terminal');
  const terminal = await until(
    'the task terminal to print',
    async () => {
      const sessions = app.cli('session', 'list');
      const beta = sessions.find((s) => s.taskNumber === 3);
      return beta && app.cli('session', 'read', beta.sessionId ?? beta.ptyId).text.includes('seeded-42') && beta;
    },
    30_000,
  );

  say('have a chat with history');
  const chat = await evaluate(app, async () => {
    await window.api.globalSettings.set('homeChat:sandbox', 'none');
    await window.api.globalSettings.set('chat:enabled', '1');
    await window.api.homeChat.start();
    return (await window.api.homeChat.list()).currentId;
  });
  await evaluate(app, (id) => window.api.chat.setMode(id, 'bypassPermissions'), chat);
  await evaluate(
    app,
    (id) => window.api.chat.prompt(id, { text: 'Write two paragraphs about sandboxes.', typed: true }),
    chat,
  );
  await until(
    'the chat turn to finish',
    async () => {
      const snap = JSON.parse(await chatTranscript(app, chat));
      return snap?.info.status === 'idle' && JSON.stringify(snap).includes('assistant') && snap;
    },
    60_000,
  );
  const said = JSON.parse(await chatTranscript(app, chat));
  return { terminal, chat, said };
}

function dataOf(app) {
  const projects = app.cli('project', 'list');
  const tasks = app
    .cli('task', 'list')
    .map((t) => ({ n: t.taskNumber, name: t.name, status: t.status, prompt: t.prompt ?? null }));
  return {
    project: projects.find((p) => p.path === project) ?? null,
    tasks,
    scripts: app.cli('script', 'list').map((s) => [s.name, s.command]),
    hooks: app.cli('hook', 'list'),
    theme: app.cli('theme', 'list').preference,
  };
}

function compare(label, before, after) {
  for (const key of Object.keys(before)) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key]))
      fail(`${label}: ${key} was ${JSON.stringify(before[key])}, now ${JSON.stringify(after[key])}`);
  }
}

const textOf = (snapshot) =>
  JSON.stringify(snapshot?.nodes ?? snapshot?.turns ?? snapshot ?? '')
    .replace(/\\n/g, ' ')
    .match(/sandbox[^"]{20,80}/gi) ?? [];

function keychainHasKey() {
  // Attributes only: no secret is read, so nothing asks.
  return (
    spawnSync('security', ['find-generic-password', '-s', 'Ouijit', '-a', linearAccount], { stdio: 'ignore' })
      .status === 0
  );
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

function bookmarkOf(file) {
  const bytes = Buffer.from(file);
  const url = urlFromPath(null, bytes, bytes.length, true);
  const bookmark = createBookmark(null, url, 0, null, null, null);
  release(url);
  return bookmark;
}
function resolveBookmark(bookmark) {
  const url = resolveBookmarkData(null, bookmark, (1 << 8) | (1 << 9), null, null, null, null);
  if (!url) return null;
  const buffer = Buffer.alloc(4096);
  const ok = pathFromUrl(url, true, buffer, buffer.length);
  release(url);
  return ok ? buffer.toString('utf8', 0, buffer.indexOf(0)) : null;
}

/** Squirrel.Mac's installer from the running app's own bundle, as quitAndInstall runs it, minus the relaunch. */
function shipIt(update) {
  say("install the update with the stable app's own ShipIt");
  const state = path.join(root, 'ShipItState.plist');
  fs.writeFileSync(
    state,
    JSON.stringify({
      updateBundleURL: `file://${update}/`,
      targetBundleURL: `file://${installed}/`,
      bundleIdentifier: plistOf(path.join(installed, 'Contents', 'Info.plist')).CFBundleIdentifier,
      launchAfterInstallation: false,
      useUpdateBundleName: false,
    }),
  );
  const shipItBinary = path.join(installed, 'Contents', 'Frameworks', 'Squirrel.framework', 'Resources', 'ShipIt');
  try {
    execFileSync(shipItBinary, [`com.ouijit.smoke-upgrade.${process.pid}.ShipIt`, state], {
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    fail(`ShipIt failed: ${error.stderr ?? error.message}`);
  }
}

const jobLabel = () => {
  const plists = path.join(userData, 'ouid', 'launchd');
  const file = fs.existsSync(plists) && fs.readdirSync(plists).find((name) => name.endsWith('.plist'));
  return file ? file.replace(/\.plist$/, '') : null;
};
const jobLoaded = (label) =>
  !!label &&
  spawnSync('/bin/launchctl', ['print', `gui/${os.userInfo().uid}/${label}`], { stdio: 'ignore' }).status === 0;
function serverProcesses() {
  const out = spawnSync('pgrep', ['-fl', '--', path.join(userData, 'ouid')], { encoding: 'utf8' }).stdout.trim();
  return out ? out.split('\n') : [];
}

async function main() {
  setUp();
  say('unpack the stable release');
  const from =
    fromZip ??
    (execFileSync('gh', [
      'release',
      'download',
      STABLE_TAG,
      '-p',
      `ouijit-darwin-${process.arch}.zip`,
      '-D',
      path.join(root, 'download'),
    ]),
    path.join(root, 'download', `ouijit-darwin-${process.arch}.zip`));
  const stable = unpack(from, path.join(root, 'stable'));
  const update = unpack(toZip, path.join(root, 'update'));
  console.log(`smoke-upgrade: from ${versionOf(stable)} to ${versionOf(update)}`);
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  execFileSync('ditto', [stable, installed]);

  let app = await launch(`stable ${versionOf(installed)}`);
  const { chat, said } = await seed(app);
  const before = dataOf(app);
  const saidBefore = textOf(said);
  if (!saidBefore.length) fail(`the chat has no reply to keep: ${JSON.stringify(said).slice(0, 400)}`);
  const migrationsBefore = JSON.parse(sql('SELECT version FROM schema_migrations ORDER BY version')).map(
    (r) => r.version,
  );
  await quit(app);
  const legacyKey = JSON.parse(sql("SELECT key FROM global_settings WHERE key LIKE 'linear:%' AND value != ''"));
  if (!legacyKey.length) fail('the stable app kept no Linear key');

  // ── Up ──
  const pin = bookmarkOf(installed);
  shipIt(update);
  if (fs.readdirSync(path.dirname(installed)).join() !== 'ouijit.app')
    fail(`the bundle was renamed: ${fs.readdirSync(path.dirname(installed)).join(', ')}`);

  app = await launch(`updated ${versionOf(installed)}`);
  say('find the server installed and started as a launchd job');
  const label = await until('its launchd job', async () => jobLoaded(jobLabel()) && jobLabel(), 30_000);
  if (!fs.existsSync(path.join(userData, 'ouid', 'install'))) fail('no server install');
  say('find the data the stable app had');
  compare('after the update', before, dataOf(app));
  const migrationsAfter = JSON.parse(sql('SELECT version FROM schema_migrations ORDER BY version')).map(
    (r) => r.version,
  );
  note(`migrations ${migrationsBefore.at(-1)} -> ${migrationsAfter.at(-1)}`);
  const backup = `ouijit-v${migrationsBefore.at(-1)}.db`;
  if (!fs.existsSync(path.join(userData, 'backups', backup))) fail(`no ${backup} taken before migrating`);
  note(`backups/${backup} taken before migrating`);
  say('find the chat with its history');
  const saidAfter = textOf(JSON.parse(await chatTranscript(app, chat)));
  if (!saidBefore.every((line) => saidAfter.includes(line)))
    fail(`its history is not all there: ${saidAfter.join(' | ')}`);
  say('find what came of the terminal the stable app was running');
  const back = await until(
    "the stable app's terminal to start again",
    async () => app.cli('session', 'list').find((s) => s.kind !== 'chat' && s.taskNumber === 3),
    30_000,
  );
  note(`the task terminal the stable app had open started again as ${back.sessionId}`);
  say('find the Linear key handed to the Keychain');
  await until('the key in the Keychain', async () => keychainHasKey(), 30_000);
  const legacyAfter = JSON.parse(sql("SELECT key FROM global_settings WHERE key LIKE 'linear:%' AND value != ''"));
  if (!legacyAfter.length) fail("the stable app's Linear key was taken from it");
  say('stay up without errors');
  await sleep(UP_MS);
  if (running.proc.exitCode !== null) fail('it exited');
  const errors = fs
    .readFileSync(path.join(home, 'Library', 'Logs', 'ouijit', 'ouijit.log'), 'utf8')
    .split('\n')
    .filter((line) => line.includes('"level":"error"'));
  if (errors.length) fail(`it logged errors:\n${errors.slice(0, 5).join('\n')}`);
  const info = plistOf(path.join(installed, 'Contents', 'Info.plist'));
  if (info.CFBundleIdentifier !== 'com.electron.ouijit') fail(`bundle id ${info.CFBundleIdentifier}`);
  const pinned = resolveBookmark(pin);
  if (pinned !== installed) fail(`a Dock pin made before the update finds ${pinned ?? 'nothing'}`);
  note(`bundle file ouijit.app, shown as ${info.CFBundleName}; the pin still finds it`);
  const later = dataOf(app);
  // The Keychain is the user's own: the key is forgotten through the app, which clears the stable app's
  // copy with it, and that copy is put back as it was for the way back.
  const [{ value: stableCopy }] = JSON.parse(sql("SELECT value FROM global_settings WHERE key = 'linear:credential'"));
  await evaluate(app, () => window.api.linear.setCredential(''));
  if (keychainHasKey()) fail('the updated app could not forget its Linear key');
  await quit(app);
  sql(`INSERT OR REPLACE INTO global_settings (key, value) VALUES ('linear:credential', '${stableCopy}')`);

  // ── Back ──
  say('put the stable app back, as a tester going back would');
  fs.rmSync(installed, { recursive: true, force: true });
  execFileSync('ditto', [stable, installed]);
  app = await launch(`stable ${versionOf(installed)} again`);
  say('find the data the beta had');
  compare('after going back', later, dataOf(app));
  const saidBack = textOf(JSON.parse(await chatTranscript(app, chat)));
  if (!saidBefore.every((line) => saidBack.includes(line))) fail('the chat history did not survive going back');
  if (!JSON.parse(sql("SELECT key FROM global_settings WHERE key = 'linear:credential' AND value != ''")).length)
    fail('the stable app has no Linear key to go back to');
  say('find the server gone');
  await until(
    'the server to stop and remove itself',
    async () =>
      !jobLoaded(label) && !serverProcesses().length && !fs.existsSync(path.join(userData, 'ouid', 'install')),
    RETIRE_MS,
  ).catch((error) => {
    note(
      `left behind: job ${jobLoaded(label) ? 'loaded' : 'gone'}, processes ${serverProcesses().length}, install ${fs.existsSync(path.join(userData, 'ouid', 'install')) ? 'there' : 'gone'}`,
    );
    throw error;
  });
  await quit(app);
  console.log(`smoke-upgrade: passed\n${findings.map((f) => `  - ${f}`).join('\n')}`);
}

let failed = false;
try {
  await main();
} catch (error) {
  failed = true;
  console.error(`smoke-upgrade: FAILED: ${error instanceof Error ? error.message : String(error)}`);
  if (findings.length) console.error(findings.map((f) => `  - ${f}`).join('\n'));
} finally {
  if (running) {
    running.proc.kill('SIGKILL');
    await running.exited;
  }
  const label = jobLabel();
  if (label) spawnSync('/bin/launchctl', ['bootout', `gui/${os.userInfo().uid}/${label}`]);
  for (const line of spawnSync('pgrep', ['-fl', '--', root], { encoding: 'utf8' }).stdout.trim().split('\n')) {
    const pid = Number(line.split(' ')[0]);
    if (pid) process.kill(pid, 'SIGKILL');
  }
  if (keychainHasKey())
    console.error(`smoke-upgrade: a Linear key was left in the Keychain as Ouijit / ${linearAccount}`);
  if (process.env.SMOKE_KEEP) console.log(`smoke-upgrade: kept ${root}`);
  else fs.rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
