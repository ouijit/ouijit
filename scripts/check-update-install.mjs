#!/usr/bin/env node
// Usage: node scripts/check-update-install.mjs <installed .app or .zip> <update .zip> [<update .zip>...]
//   Every build made with `OUIJIT_UPDATE_CHECK=1 npm run make`: its own bundle id, so Squirrel's job and
//   cache are not the installed Ouijit's, and LaunchServices opens it headless on this check's data.
//
// Installs the first build as <root>/Applications/Ouijit.app, then updates it to each zip in turn the way
// Restart does: the running app asks Squirrel for the zip from scripts/update-serve.mjs's feed, and once
// it is downloaded calls quitAndInstall, so the running build's own Squirrel writes ShipIt's request and
// ShipIt installs and relaunches. After each, the bundle has to be where it was with nothing beside it,
// the new version has to be running from it, and ShipIt's log has to show no failed launch.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const ROOT = '/private/tmp/ouijit-update-check';
const BUNDLE_ID = 'com.electron.ouijit.test';
const applications = path.join(ROOT, 'Applications');
const installed = path.join(applications, 'Ouijit.app');
const userData = path.join(ROOT, 'user-data');
const shipItLog = path.join(os.homedir(), 'Library', 'Caches', `${BUNDLE_ID}.ShipIt`, 'ShipIt_stderr.log');
const appLog = path.join(os.homedir(), 'Library', 'Logs', 'ouijit-test', 'ouijit.log');
const logSize = () => (fs.existsSync(appLog) ? fs.statSync(appLog).size : 0);
const UPDATE_MS = 180_000;

const say = (line) => console.log(`check-update-install: ${line}`);
let feed = null;

function fail(message) {
  console.error(`check-update-install: FAIL ${message}`);
  cleanup();
  process.exit(1);
}

const plistOf = (file) =>
  JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }));
const infoOf = (app) => plistOf(path.join(app, 'Contents', 'Info.plist'));

/** Unpacks a zip or copies an app into a folder of its own, and returns the app in it. */
function unpack(build, into) {
  fs.mkdirSync(into, { recursive: true });
  if (build.endsWith('.zip')) execFileSync('ditto', ['-x', '-k', build, into]);
  else execFileSync('ditto', [build, path.join(into, path.basename(build))]);
  const app = fs.readdirSync(into).find((name) => name.endsWith('.app'));
  if (!app) fail(`no app in ${build}`);
  return path.join(into, app);
}

function running() {
  const out = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout;
  return out
    .split('\n')
    .map((line) => line.trim())
    .map((line) => ({ pid: Number(line.split(' ')[0]), command: line.slice(line.indexOf(' ') + 1) }))
    .filter(({ command }) => command.startsWith(`${ROOT}/`) || command.startsWith(`${ROOT.replace('/private', '')}/`));
}

function appProcess() {
  const executable = path.join(installed, 'Contents', 'MacOS', infoOf(installed).CFBundleExecutable);
  return running().find(({ command }) => command === executable || command.startsWith(`${executable} `));
}

async function until(what, check, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function serve(zip) {
  feed?.kill('SIGTERM');
  feed = spawn(process.execPath, [path.join(import.meta.dirname, 'update-serve.mjs'), `--zip=${zip}`, '--port=0']);
  return new Promise((resolve, reject) => {
    let out = '';
    feed.stdout.on('data', (chunk) => {
      out += chunk;
      const url = /http:\/\/127\.0\.0\.1:\d+\/feed/.exec(out)?.[0];
      if (url) resolve(url);
    });
    feed.once('exit', () => reject(new Error(`update-serve exited: ${out}`)));
  });
}

function launch() {
  const executable = path.join(installed, 'Contents', 'MacOS', infoOf(installed).CFBundleExecutable);
  const log = fs.openSync(path.join(ROOT, `app-${Date.now()}.log`), 'w');
  return spawn(executable, [], {
    env: {
      ...process.env,
      OUIJIT_E2E: '1',
      OUIJIT_E2E_STUB_AGENTS: '1',
      OUIJIT_DISABLE_UPDATES: '1',
      OUIJIT_TEST_USER_DATA: userData,
    },
    stdio: ['ignore', log, log],
    detached: true,
  });
}

async function stopApp() {
  const app = appProcess();
  if (!app) return;
  process.kill(app.pid, 'SIGTERM');
  await until('the app to quit', () => !appProcess(), 30_000);
}

async function update(zip) {
  const from = infoOf(installed);
  const to = infoOf(unpack(zip, path.join(ROOT, 'expected', path.basename(zip, '.zip') + Date.now())));
  say(
    `${from.CFBundleShortVersionString} (executable ${from.CFBundleExecutable}) -> ${to.CFBundleShortVersionString} (executable ${to.CFBundleExecutable})`,
  );
  if (to.CFBundleIdentifier !== BUNDLE_ID) fail(`${zip} is ${to.CFBundleIdentifier}, not an OUIJIT_UPDATE_CHECK build`);

  await stopApp();
  fs.rmSync(shipItLog, { force: true });
  fs.writeFileSync(path.join(userData, 'e2e-update-feed'), await serve(zip));
  const before = fs.statSync(path.join(installed, 'Contents', 'Info.plist')).ino;
  const logFrom = logSize();
  const old = launch();
  const quit = new Promise((resolve) => old.once('exit', resolve));
  await Promise.race([quit, new Promise((resolve) => setTimeout(resolve, UPDATE_MS).unref())]);
  if (old.exitCode === null && old.signalCode === null) fail('the app never quit to install the update');

  const replaced = () =>
    fs.existsSync(path.join(installed, 'Contents', 'Info.plist')) &&
    fs.statSync(path.join(installed, 'Contents', 'Info.plist')).ino !== before;
  const end = Date.now() + UPDATE_MS;
  while (!(replaced() && appProcess()) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 250));
  const relaunched = replaced() && appProcess();
  const beside = fs.readdirSync(applications);
  const log = fs.existsSync(shipItLog) ? fs.readFileSync(shipItLog, 'utf8') : '';
  const now = fs.existsSync(installed) ? infoOf(installed) : null;
  const appLines = fs.existsSync(appLog) ? fs.readFileSync(appLog).subarray(logFrom).toString('utf8') : '';
  const prompts = appLines
    .split('\n')
    .filter((line) => line.includes('test update dialog'))
    .map((line) => JSON.parse(line).message);
  const expected = `Ouijit ${to.CFBundleShortVersionString} is available`;
  const throughCheck = appLines.includes('test update through Check for Updates');
  const problems = [
    beside.join() !== 'Ouijit.app' && `Applications holds ${beside.join(', ') || 'nothing'}`,
    !relaunched && `the app did not relaunch from ${installed}`,
    now &&
      now.CFBundleShortVersionString !== to.CFBundleShortVersionString &&
      `the bundle is ${now.CFBundleShortVersionString}, not ${to.CFBundleShortVersionString}`,
    throughCheck &&
      prompts.join('\n') !== expected &&
      `Check for Updates should show one dialog, "${expected}", but showed ${prompts.length}:\n${prompts.join('\n')}`,
    /posix_spawn:|Could not launch/.test(log) &&
      `ShipIt could not relaunch:\n${log
        .split('\n')
        .filter((line) => /posix_spawn:|Could not launch/.test(line))
        .join('\n')}`,
    !/Moving bundle from .* to file:\/\/\/(private\/)?tmp\/ouijit-update-check\/Applications\/Ouijit\.app\/?\n/.test(
      log,
    ) &&
      `ShipIt did not move the update to Ouijit.app:\n${log
        .split('\n')
        .filter((line) => line.includes('Moving bundle'))
        .join('\n')}`,
  ].filter(Boolean);
  if (problems.length) fail(problems.join('\n'));
  await new Promise((resolve) => setTimeout(resolve, 5000));
  if (!appProcess()) fail('the relaunched app did not stay up');
  execFileSync('codesign', ['--verify', '--deep', '--strict', installed]);
  say(
    `ok: ${installed} is ${now.CFBundleShortVersionString}, relaunched as pid ${relaunched.pid}, nothing beside it, ShipIt launched it`,
  );
  say(
    throughCheck
      ? `Check for Updates showed one dialog: ${prompts[0]}`
      : 'the running build installs without Check for Updates, so its dialogs were not counted',
  );
  for (const line of log.split('\n').filter((line) => /Moving bundle|launch/i.test(line))) say(`ShipIt: ${line}`);
}

function cleanup() {
  feed?.kill('SIGTERM');
  const plists = path.join(userData, 'ouid', 'launchd');
  for (const plist of fs.existsSync(plists) ? fs.readdirSync(plists) : []) {
    spawnSync('/bin/launchctl', ['bootout', `gui/${os.userInfo().uid}/${path.basename(plist, '.plist')}`]);
  }
  for (const { pid } of running()) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}

async function main() {
  const [first, ...zips] = process.argv.slice(2);
  if (!first || !zips.length) fail('usage: check-update-install.mjs <installed .app or .zip> <update .zip>...');
  if (running().length) fail(`something already runs from ${ROOT}`);
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const app = unpack(path.resolve(first), path.join(ROOT, 'first'));
  if (infoOf(app).CFBundleIdentifier !== BUNDLE_ID) fail(`${first} is not an OUIJIT_UPDATE_CHECK build`);
  fs.mkdirSync(applications);
  fs.renameSync(app, installed);
  for (const zip of zips) await update(path.resolve(zip));
  cleanup();
  say('passed');
}

process.on('SIGINT', () => fail('interrupted'));
main().catch((error) => fail(error.stack ?? String(error)));
