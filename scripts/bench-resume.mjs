#!/usr/bin/env node
// Benchmarks "Pick up where you left off" → Reopen with many task terminals.
//
//   npm run bench:resume -- --tasks 90 [--sandbox nono] [--files 5000 | --repo <path>] [--real-shell] [--profile] [--keep]
//
// Everything lives under one tmpdir: HOME, the app's userData (so its DB and
// the task worktrees), and the project repo. Runs against the e2e build in
// .vite-e2e, which `npm run bench:resume` refreshes first.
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
    'real-shell': { type: 'boolean', default: false },
    timeout: { type: 'string', default: '600' },
  },
});
const taskCount = Number(opts.tasks);
const timeoutMs = Number(opts.timeout) * 1000;
const SNAPSHOT_KEY = 'lastSession:snapshot';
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
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    cleanup();
    process.exit(130);
  });
}

const launcherPath = path.join(root, 'launcher.sh');
fs.writeFileSync(launcherPath, `#!/bin/sh\nsleep ${Number(opts['launcher-delay']) / 1000}\n[ "$1" = -- ] && shift\nexec "$@"\n`, {
  mode: 0o755,
});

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

// --real-shell keeps the user's HOME so each PTY runs their real shell rc, as a
// user's would; worktrees and the DB stay under userData either way.
const env = {
  ...process.env,
  ...(opts['real-shell'] ? {} : { HOME: home, ZDOTDIR: home }),
  OUIJIT_TEST_USER_DATA: userData,
  OUIJIT_E2E: '1',
  OUIJIT_E2E_STUB_AGENTS: '1',
};
delete env.OUIJIT_SESSION_ID;
delete env.OUIJIT_API_URL;
delete env.OUIJIT_API_TOKEN;

function launch() {
  return _electron.launch({ args: [mainEntry, '--no-sandbox'], env, timeout: 60_000 });
}

async function rendererReady(app) {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => !!window.__appStore && !!window.api, null, { timeout: 30_000 });
  return page;
}

const ms = (n) => `${Math.round(n)}ms`;

// ── Setup: a project with N started tasks, and a snapshot naming a terminal per task ──

async function setup() {
  const t0 = performance.now();
  const app = await launch();
  const page = await rendererReady(app);
  const snapshot = await page.evaluate(
    async ({ repoPath, taskCount, sandbox, launcherPath, SNAPSHOT_KEY }) => {
      await window.api.addProject(repoPath);
      if (sandbox === 'custom') await window.api.sandbox.setCustomConfig(repoPath, { command: launcherPath });
      const projects = await window.api.refreshProjects();
      window.__appStore.getState().setProjects(projects);
      const terminals = [];
      for (let i = 0; i < taskCount; i++) {
        const result = await window.api.task.createAndStart(repoPath, `Bench task ${i + 1}`);
        if (!result.success) throw new Error(`task ${i + 1}: ${result.error}`);
        terminals.push({
          ptyId: `bench-${i}`,
          projectPath: repoPath,
          taskNumber: result.task.taskNumber,
          worktreePath: result.worktreePath,
          worktreeBranch: result.task.branch ?? null,
          ...(sandbox !== 'none' && { sandboxProvider: sandbox }),
          label: null,
          ordinalInProject: i,
          isActiveInProject: i === 0,
          recencyRank: i,
          ui: { panels: [], activePanelIndex: null, tags: [] },
        });
      }
      const snapshot = {
        version: 1,
        capturedAt: new Date().toISOString(),
        activeProjectPath: repoPath,
        terminals,
        views: {},
      };
      await window.api.globalSettings.set(SNAPSHOT_KEY, JSON.stringify(snapshot));
      return snapshot;
    },
    { repoPath, taskCount, sandbox: opts.sandbox, launcherPath, SNAPSHOT_KEY },
  );
  await app.close();
  console.log(`setup: ${snapshot.terminals.length} tasks with worktrees in ${ms(performance.now() - t0)}`);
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
          const s = stats.get(channel) ?? { count: 0, total: 0, max: 0, first: Infinity, last: 0 };
          const dur = performance.now() - start;
          s.count++;
          s.total += dur;
          s.max = Math.max(s.max, dur);
          s.first = Math.min(s.first, start);
          s.last = Math.max(s.last, start + dur);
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
  return app.evaluate(() => {
    const out = [...globalThis.__benchIpc.entries()].map(([channel, s]) => ({ channel, ...s }));
    globalThis.__benchIpc.clear();
    return out;
  });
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
  return {
    total,
    top: [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, n),
  };
}

function printProfile(title, profile, file) {
  fs.writeFileSync(file, JSON.stringify(profile));
  const { total, top } = selfTimeTop(profile);
  console.log(`\n${title} self time (sampled ${ms(total)}), full profile: ${file}`);
  for (const [key, t] of top) console.log(`  ${ms(t).padStart(8)}  ${key}`);
}

// ── Measure: relaunch, wait for the banner, Reopen, wait for every terminal ──

async function measure() {
  const tLaunch = performance.now();
  const app = await launch();
  await instrumentIpc(app);
  const page = await app.firstWindow();
  const tWindow = performance.now();
  const reopen = page.getByRole('button', { name: 'Reopen' });
  await reopen.waitFor({ state: 'visible', timeout: timeoutMs });
  const tBanner = performance.now();
  const launchIpc = await ipcStats(app);

  let cdp;
  if (opts.profile) {
    await startMainProfile(app);
    cdp = await app.context().newCDPSession(page);
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    await cdp.send('Profiler.start');
  }

  // Arrival time of each terminal in the store, sampled in the renderer.
  await page.evaluate(() => {
    const arrivals = [];
    const start = performance.now();
    let seen = 0;
    const outputs = [];
    const heard = new Set();
    const timer = setInterval(() => {
      const order = window.__terminalStore.getState().order;
      while (seen < order.length) arrivals[seen++] = performance.now() - start;
      for (const id of order) {
        if (heard.has(id)) continue;
        heard.add(id);
        const stop = window.api.pty.onData(id, () => {
          outputs.push(performance.now() - start);
          stop();
        });
      }
    }, 20);
    window.__benchArrivals = { arrivals, outputs, stop: () => clearInterval(timer) };
  });

  const tClick = performance.now();
  await reopen.click();
  await page.getByRole('button', { name: /Reopen/ }).waitFor({ state: 'detached', timeout: timeoutMs });
  const tDone = performance.now();
  // The banner can go before every shell is up; done is when every shell has printed.
  await page.waitForFunction(
    (n) => window.__benchArrivals.outputs.length >= n,
    taskCount,
    { timeout: timeoutMs, polling: 50 },
  );
  const tShells = performance.now();

  const { arrivals, outputs } = await page.evaluate(() => {
    window.__benchArrivals.stop();
    return { arrivals: window.__benchArrivals.arrivals, outputs: window.__benchArrivals.outputs.sort((a, b) => a - b) };
  });
  const restoreIpc = await ipcStats(app);
  const restored = await page.evaluate(() => window.__terminalStore.getState().order.length);
  const live = await page.evaluate(async () => (await window.api.pty.getActiveSessions()).length);

  console.log(`\nlaunch → window:        ${ms(tWindow - tLaunch)}`);
  console.log(`launch → banner:        ${ms(tBanner - tLaunch)}`);
  console.log(`Reopen → done:          ${ms(tDone - tClick)}   (banner gone, restoreSession resolved)`);
  console.log(`Reopen → every shell printed: ${ms(tShells - tClick)}   (first ${ms(outputs[0])}, last ${ms(outputs.at(-1))})`);
  console.log(`terminals in store:     ${restored}/${taskCount}, live PTYs: ${live}`);
  if (arrivals.length) {
    const quart = (q) => arrivals[Math.min(arrivals.length - 1, Math.floor(q * arrivals.length))];
    const gaps = arrivals.slice(1).map((t, i) => t - arrivals[i]);
    const firstTenth = gaps.slice(0, Math.max(1, Math.floor(gaps.length / 10)));
    const lastTenth = gaps.slice(-Math.max(1, Math.floor(gaps.length / 10)));
    const avg = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
    console.log(
      `arrivals:               first ${ms(arrivals[0])}, 25% ${ms(quart(0.25))}, 50% ${ms(quart(0.5))}, 75% ${ms(quart(0.75))}, last ${ms(arrivals.at(-1))}`,
    );
    console.log(`gap per terminal:       first 10% avg ${ms(avg(firstTenth))}, last 10% avg ${ms(avg(lastTenth))}`);
  }
  printIpc('launch → banner IPC', launchIpc);
  printIpc('Reopen → done IPC', restoreIpc);

  if (opts.profile) {
    const renderer = (await cdp.send('Profiler.stop')).profile;
    printProfile('renderer', renderer, path.join(outDir, 'renderer.cpuprofile'));
    printProfile('main', await stopMainProfile(app), path.join(outDir, 'main.cpuprofile'));
  }

  const result = {
    tasks: taskCount,
    sandbox: opts.sandbox,
    files: Number(opts.files),
    repo: opts.repo ?? null,
    launchToBannerMs: Math.round(tBanner - tLaunch),
    launcherDelayMs: Number(opts['launcher-delay']),
    reopenToDoneMs: Math.round(tDone - tClick),
    reopenToShellsMs: Math.round(tShells - tClick),
    restored,
    arrivals: arrivals.map(Math.round),
  };
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  await app.close();
  return result;
}

try {
  const source = opts.repo ? `repo=${opts.repo}` : `files=${opts.files}`;
  console.log(`bench-resume: ${taskCount} tasks, sandbox=${opts.sandbox}, ${source}, dir=${root}`);
  await setup();
  const result = await measure();
  console.log(`\nRESULT ${JSON.stringify({ ...result, arrivals: undefined })}`);
} finally {
  cleanup();
}
