#!/usr/bin/env node
// Benchmarks a launch onto ouid still running many task terminals: from launch
// to every terminal reconnected, and to the terminal on screen showing its
// changes, with how long a request waits behind the rest at that point.
//
//   npm run bench:resume -- --tasks 90 [--sandbox nono|custom [--launcher-delay ms]] [--files 5000 | --repo <path>] [--profile] [--keep]
//
// Everything lives under one tmpdir: HOME, the app's userData (so its DB, the
// task worktrees and ouid's socket), and the project repo. ouid belongs to this
// process, so it survives the app quitting and ends with the bench. Runs
// against the e2e build in .vite-e2e, which `npm run bench:resume` refreshes.
//
// --repo benches against a real repo instead of a synthetic one, e.g. a cached
// `git clone --depth 1 https://github.com/kubernetes/kubernetes`. Each task
// worktree is a full checkout of it, so 90 tasks of kubernetes is ~33GB until
// the run deletes the tmpdir; --profile keeps only the profiles.

import { _electron } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from 'node:util';

const { values: opts } = parseArgs({
  options: {
    tasks: { type: 'string', default: '90' },
    files: { type: 'string', default: '0' },
    repo: { type: 'string' },
    sandbox: { type: 'string', default: 'none' },
    'launcher-delay': { type: 'string', default: '0' },
    profile: { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
    timeout: { type: 'string', default: '600' },
  },
});
const taskCount = Number(opts.tasks);
const timeoutMs = Number(opts.timeout) * 1000;
const repoRoot = path.resolve(import.meta.dirname, '..');
const mainEntry = path.join(repoRoot, '.vite-e2e', 'build', 'main.cjs');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-bench-resume-')));
const home = path.join(root, 'home');
const userData = path.join(root, 'userdata');
const repoPath = path.join(root, 'bench-project');
const outDir = path.join(root, 'out');
for (const dir of [home, userData, repoPath, outDir]) fs.mkdirSync(dir, { recursive: true });

let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  if (opts.keep) return console.log(`\nkept ${root}`);
  for (const entry of fs.readdirSync(root)) {
    if (opts.profile && entry === 'out') continue;
    fs.rmSync(path.join(root, entry), { recursive: true, force: true });
  }
  if (opts.profile) console.log(`\nkept ${outDir}`);
  else fs.rmSync(root, { recursive: true, force: true });
}
let running = null;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    const app = running;
    if (app) {
      await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 5000))]).catch(() => {});
      app.process()?.kill('SIGKILL');
    }
    cleanup();
    process.exit(130);
  });
}

const launcherPath = path.join(root, 'launcher.sh');
fs.writeFileSync(
  launcherPath,
  `#!/bin/sh\nsleep ${Number(opts['launcher-delay']) / 1000}\n[ "$1" = -- ] && shift\nexec "$@"\n`,
  {
    mode: 0o755,
  },
);

function git(...args) {
  return execFileSync('git', args, { cwd: repoPath, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

// A clone through alternates rather than `git clone --shared`, which falls back
// to copying every object when the source is shallow.
function cloneRepo(source) {
  const src = (...args) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8' }).trim();
  const branch = src('branch', '--show-current') || 'main';
  const objects = path.resolve(source, src('rev-parse', '--git-path', 'objects'));
  git('init', '-b', branch);
  fs.writeFileSync(path.join(repoPath, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  const shallow = path.resolve(source, src('rev-parse', '--git-path', 'shallow'));
  if (fs.existsSync(shallow)) fs.copyFileSync(shallow, path.join(repoPath, '.git', 'shallow'));
  const head = src('rev-parse', 'HEAD');
  git('update-ref', `refs/heads/${branch}`, head);
  git('remote', 'add', 'origin', source);
  git('update-ref', `refs/remotes/origin/${branch}`, head);
  git('reset', '--hard');
}

if (opts.repo) {
  cloneRepo(path.resolve(opts.repo));
  git('config', 'user.email', 'bench@example.com');
  git('config', 'user.name', 'Bench');
} else {
  git('init', '-b', 'main');
  git('config', 'user.email', 'bench@example.com');
  git('config', 'user.name', 'Bench');
  fs.writeFileSync(path.join(repoPath, 'README.md'), '# Bench\n');
  fs.writeFileSync(path.join(repoPath, 'package.json'), JSON.stringify({ name: 'bench', scripts: { dev: 'true' } }));
  // --files pads the repo, since every worktree is a full checkout git has to stat.
  for (let i = 0; i < Number(opts.files); i++) {
    const dir = path.join(repoPath, 'src', `d${i % 100}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `f${i}.txt`), `${i}\n`);
  }
  git('add', '.');
  git('commit', '-m', 'init');
}

const env = {
  ...process.env,
  HOME: home,
  ZDOTDIR: home,
  OUIJIT_TEST_USER_DATA: userData,
  OUIJIT_E2E: '1',
  OUIJIT_E2E_OWNER: String(process.pid),
  OUIJIT_OUID_NODE: process.execPath,
  OUIJIT_E2E_STUB_AGENTS: '1',
};
delete env.OUIJIT_SESSION_ID;
delete env.OUIJIT_API_URL;
delete env.OUIJIT_API_TOKEN;

async function launch() {
  fs.rmSync(path.join(userData, 'e2e-api.json'), { force: true });
  const app = await _electron.launch({ args: [mainEntry, '--no-sandbox'], env, timeout: 60_000 });
  running = app;
  app.on('close', () => {
    if (running === app) running = null;
  });
  return app;
}

async function launched(app) {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => window.__launchStore?.getState().phase === 'ready', null, { timeout: timeoutMs });
  return page;
}

const ms = (n) => `${Math.round(n)}ms`;

// ── Setup: a project with N started tasks, each with a terminal ouid keeps running ──

async function setup() {
  const t0 = performance.now();
  const app = await launch();
  const page = await launched(app);
  const ptyIds = await page.evaluate(
    async ({ repoPath, taskCount, sandbox, launcherPath }) => {
      await window.api.addProject(repoPath);
      if (sandbox === 'custom') await window.api.sandbox.setCustomConfig(repoPath, { command: launcherPath });
      window.__appStore.getState().setProjects(await window.api.refreshProjects());
      const tasks = [];
      for (let i = 0; i < taskCount; i++) {
        const result = await window.api.task.createAndStart(repoPath, `Bench task ${i + 1}`);
        if (!result.success) throw new Error(`task ${i + 1}: ${result.error}`);
        tasks.push({ taskNumber: result.task.taskNumber, worktreePath: result.worktreePath });
      }
      const spawned = await Promise.all(
        tasks.map((task) =>
          window.api.pty.spawn({
            cwd: task.worktreePath,
            projectPath: repoPath,
            label: `Bench task ${task.taskNumber}`,
            taskId: task.taskNumber,
            worktreePath: task.worktreePath,
            ...(sandbox !== 'none' && { sandbox }),
          }),
        ),
      );
      const failed = spawned.find((r) => !r.success);
      if (failed) throw new Error(`spawn: ${failed.error}`);
      const ids = spawned.map((r) => r.ptyId);
      // The window reopens on the first task's terminal, as it would for someone looking at it at quit.
      await window.api.globalSettings.set('lastActiveView', JSON.stringify({ type: 'terminal', ptyId: ids[0] }));
      return ids;
    },
    { repoPath, taskCount, sandbox: opts.sandbox, launcherPath },
  );
  await app.close();
  console.log(`setup: ${ptyIds.length} task terminals in ${ms(performance.now() - t0)}`);
  return ptyIds;
}

// ── Main-process IPC timing: wraps every ipcMain.handle handler ──

async function instrumentIpc(app) {
  await app.evaluate(({ ipcMain }) => {
    const stats = new Map();
    globalThis.__benchIpc = stats;
    const wrap = (channel, fn) =>
      async function timed(...args) {
        const start = performance.now();
        try {
          return await fn.apply(this, args);
        } finally {
          const s = stats.get(channel) ?? { count: 0, total: 0, max: 0, inFlight: 0 };
          const dur = performance.now() - start;
          s.count++;
          s.total += dur;
          s.max = Math.max(s.max, dur);
          stats.set(channel, s);
        }
      };
    const handlers = ipcMain._invokeHandlers;
    for (const [channel, fn] of handlers) handlers.set(channel, wrap(channel, fn));
    const set = handlers.set.bind(handlers);
    handlers.set = (channel, fn) => set(channel, fn.name === 'timed' ? fn : wrap(channel, fn));
  });
}

async function ipcStats(app) {
  return app.evaluate(() => [...globalThis.__benchIpc.entries()].map(([channel, s]) => ({ channel, ...s })));
}

function printIpc(title, stats) {
  console.log(`\n${title} (main-process handler time; overlapping calls sum past wall time)`);
  const rows = stats.sort((a, b) => b.total - a.total).slice(0, 15);
  for (const r of rows) {
    console.log(
      `  ${r.channel.padEnd(34)} n=${String(r.count).padStart(4)}  total=${ms(r.total).padStart(8)}  avg=${ms(r.total / r.count).padStart(6)}  max=${ms(r.max).padStart(6)}`,
    );
  }
}

// ── CPU profiles ──

async function startMainProfile(app) {
  await app.evaluate(async () => {
    const inspector = process.mainModule.require('node:inspector');
    const session = new inspector.Session();
    session.connect();
    const post = (method, params) =>
      new Promise((resolve, reject) => session.post(method, params, (err, res) => (err ? reject(err) : resolve(res))));
    await post('Profiler.enable');
    await post('Profiler.setSamplingInterval', { interval: 500 });
    await post('Profiler.start');
    globalThis.__benchProfile = { post };
  });
}

async function stopMainProfile(app) {
  return app.evaluate(async () => (await globalThis.__benchProfile.post('Profiler.stop')).profile);
}

function selfTimeTop(profile, n = 15) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const self = new Map();
  const deltas = profile.timeDeltas;
  for (let i = 0; i < profile.samples.length; i++) {
    const node = byId.get(profile.samples[i]);
    const { functionName, url, lineNumber } = node.callFrame;
    const key = `${functionName || '(anonymous)'} ${url ? `${path.basename(url)}:${lineNumber + 1}` : ''}`.trim();
    self.set(key, (self.get(key) ?? 0) + (deltas[i] ?? 0) / 1000);
  }
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  return { total, top: [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, n) };
}

function printProfile(title, profile, file) {
  fs.writeFileSync(file, JSON.stringify(profile));
  const { total, top } = selfTimeTop(profile);
  console.log(`\n${title} self time (sampled ${ms(total)}), full profile: ${file}`);
  for (const [key, t] of top) console.log(`  ${ms(t).padStart(8)}  ${key}`);
}

// ── Measure: relaunch onto ouid, wait for every terminal and the shown one's changes ──

async function measure(ptyIds) {
  const tLaunch = performance.now();
  const app = await launch();
  await instrumentIpc(app);
  if (opts.profile) await startMainProfile(app);
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  let cdp;
  if (opts.profile) {
    cdp = await app.context().newCDPSession(page);
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    await cdp.send('Profiler.start');
  }
  await page.waitForFunction(() => window.__launchStore?.getState().phase === 'ready', null, { timeout: timeoutMs });
  const tReady = performance.now();

  await page.waitForFunction((ids) => ids.every((id) => window.__terminalStore.getState().displayStates[id]), ptyIds, {
    timeout: timeoutMs,
    polling: 20,
  });
  const tReconnected = performance.now();

  // Usable: the terminal on screen shows its changes, and a request made now is answered.
  const shown = await page.evaluate(() => {
    const selection = window.__appStore.getState().selection;
    return selection.kind === 'terminal'
      ? window.__terminalStore.getState().order.find((id) => {
          const d = window.__terminalStore.getState().displayStates[id];
          return d && d.projectPath === selection.projectPath;
        })
      : null;
  });
  const probeMs = await page.evaluate(async (repo) => {
    const start = performance.now();
    await window.api.task.getAll(repo);
    return performance.now() - start;
  }, repoPath);
  let tShownStatus = null;
  if (shown) {
    await page.waitForFunction(
      (id) => window.__terminalStore.getState().displayStates[id]?.gitFileStatus != null,
      shown,
      { timeout: timeoutMs, polling: 20 },
    );
    tShownStatus = performance.now();
  }

  const ipc = await ipcStats(app);
  const statusRuns = ipc.find((r) => r.channel === 'get-git-file-status')?.count ?? 0;
  const reconnected = await page.evaluate(() => Object.keys(window.__terminalStore.getState().displayStates).length);

  console.log(`\nlaunch → window ready:         ${ms(tReady - tLaunch)}`);
  console.log(`launch → all reconnected:      ${ms(tReconnected - tLaunch)}   (${reconnected}/${taskCount} cards)`);
  console.log(`a request then answered in:    ${ms(probeMs)}`);
  console.log(
    `launch → shown card's changes: ${tShownStatus ? ms(tShownStatus - tLaunch) : 'no card shown'}   (${statusRuns} git status requests so far)`,
  );
  printIpc('launch → usable IPC', ipc);

  if (opts.profile) {
    printProfile('renderer', (await cdp.send('Profiler.stop')).profile, path.join(outDir, 'renderer.cpuprofile'));
    printProfile('main', await stopMainProfile(app), path.join(outDir, 'main.cpuprofile'));
  }

  const result = {
    tasks: taskCount,
    sandbox: opts.sandbox,
    launcherDelayMs: Number(opts['launcher-delay']),
    files: Number(opts.files),
    repo: opts.repo ?? null,
    launchToReadyMs: Math.round(tReady - tLaunch),
    launchToReconnectedMs: Math.round(tReconnected - tLaunch),
    probeMs: Math.round(probeMs),
    launchToShownStatusMs: tShownStatus && Math.round(tShownStatus - tLaunch),
    statusRuns,
    reconnected,
  };
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  await app.close();
  return result;
}

try {
  const source = opts.repo ? `repo=${opts.repo}` : `files=${opts.files}`;
  console.log(`bench-resume: ${taskCount} tasks, sandbox=${opts.sandbox}, ${source}, dir=${root}`);
  const ptyIds = await setup();
  const result = await measure(ptyIds);
  console.log(`\nRESULT ${JSON.stringify(result)}`);
} finally {
  cleanup();
}
