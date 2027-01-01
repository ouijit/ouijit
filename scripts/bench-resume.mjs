#!/usr/bin/env node
// Benchmarks a launch onto ouid still running many task terminals: from launch
// to every terminal reconnected, and to the terminal on screen showing its
// changes, with how long a request waits behind the rest at that point.
//
//   npm run bench:resume -- --tasks 90 [--sandbox nono|custom [--launcher-delay ms]] [--files 5000 | --repo <path>] [--profile] [--keep]
//   npm run bench:resume -- --chats 50 [--nodes 300] [--agent-start ms] [--update] [--profile] [--keep]
//
// --chats benches chat cards instead: each on its own task, holding a
// transcript of --nodes nodes, its agent replaying a recorded Claude Code
// handshake that takes --agent-start to answer. It measures launch to every
// chat card back, and to the shown chat's transcript on screen and its agent
// ready; --update also measures a launch after ouid was stopped for an update,
// so the app starts another that resumes every chat.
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
import { createHash } from 'node:crypto';
import * as net from 'node:net';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { MAIN, holdBuild, launchableElectron } from '../e2e/launchable.cjs';
import { privateTemp } from './tests/privateTemp.mjs';

const { values: opts } = parseArgs({
  options: {
    tasks: { type: 'string' },
    chats: { type: 'string', default: '0' },
    nodes: { type: 'string', default: '300' },
    'agent-start': { type: 'string', default: '1500' },
    update: { type: 'boolean', default: false },
    files: { type: 'string', default: '0' },
    repo: { type: 'string' },
    sandbox: { type: 'string', default: 'none' },
    'launcher-delay': { type: 'string', default: '0' },
    profile: { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
    timeout: { type: 'string', default: '600' },
  },
});
const chatCount = Number(opts.chats);
const taskCount = Number(opts.tasks ?? (chatCount ? 0 : 90));
const timeoutMs = Number(opts.timeout) * 1000;
const repoRoot = path.resolve(import.meta.dirname, '..');

const root = privateTemp('bench-');
const home = path.join(root, 'home');
const userData = path.join(root, 'userdata');
const repoPath = path.join(root, 'bench-project');
const outDir = path.join(root, 'out');
for (const dir of [home, userData, repoPath, outDir]) fs.mkdirSync(dir, { recursive: true });

process.once('exit', holdBuild());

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
  OUIJIT_E2E_RUN_DIR: root,
  OUIJIT_E2E_OWNER: String(process.pid),
  OUIJIT_OUID_NODE: process.execPath,
  OUIJIT_E2E_STUB_AGENTS: '1',
};
if (chatCount) env.OUIJIT_E2E_CHAT = idleAgentCassettes();
delete env.OUIJIT_SESSION_ID;
delete env.OUIJIT_API_URL;
delete env.OUIJIT_API_TOKEN;
delete env.OUIJIT_CREDENTIAL_FILE;

/**
 * Every agent start answers Claude Code's handshake and nothing more, its
 * first answer --agent-start after it is asked. Each ouid counts its own spawns.
 */
function idleAgentCassettes() {
  const dir = path.join(root, 'cassettes');
  fs.mkdirSync(dir);
  const turn = JSON.parse(fs.readFileSync(path.join(repoRoot, 'e2e', 'cassettes', 'chat-turn.json'), 'utf8'));
  const handshake = turn.entries.slice(0, 5);
  const firstOut = handshake.findIndex((entry) => entry.dir === 'out');
  const delay = Number(opts['agent-start']) - (handshake[firstOut].t - handshake[firstOut - 1].t);
  const entries = handshake.map((entry, i) => (i >= firstOut ? { ...entry, t: entry.t + Math.max(0, delay) } : entry));
  for (let i = 0; i < chatCount + 10; i++) {
    fs.writeFileSync(
      path.join(dir, i === 0 ? 'idle.json' : `idle.${i + 1}.json`),
      JSON.stringify({ ...turn, entries }),
    );
  }
  return path.join(dir, 'idle');
}

/** ouid's socket for this userData, as src/paths.ts places it. */
function ouidSocket() {
  const beside = path.join(userData, 'ouid', 'run');
  if (Buffer.byteLength(beside) <= 76) return path.join(beside, 'ouid.sock');
  const hash = createHash('sha256').update(userData).digest('hex').slice(0, 12);
  return path.join(`/tmp/ouijit-${os.userInfo().uid}`, hash, 'ouid.sock');
}

/** One call on ouid's socket, in its line protocol (src/ouid/wire.ts); resolves its hello's pid. */
function ouidCall(call) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(ouidSocket());
    const secret = fs.readFileSync(path.join(userData, 'ouid', 'secret'), 'utf8');
    socket.write(`${JSON.stringify({ auth: secret })}\n`);
    let buffer = '';
    let pid = null;
    socket.on('error', reject);
    socket.on('close', () => resolve(pid));
    socket.on('data', (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const message = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (message.hello) {
          pid = message.hello.pid;
          if (!call) socket.end();
          else socket.write(`${JSON.stringify({ id: 1, call, args: [] })}\n`);
        } else if (message.id === 1) socket.end();
      }
    });
  });
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Asks ouid to stop for an update, as an app newer than it does, and resolves once it has gone. */
async function replaceOuid() {
  const pid = await ouidCall('ouid:stop-for-update').catch(() => null);
  while (pid && alive(pid)) await new Promise((resolve) => setTimeout(resolve, 20));
}

async function launch() {
  fs.rmSync(path.join(userData, 'e2e-api.json'), { force: true });
  const app = await _electron.launch({
    executablePath: launchableElectron(),
    args: ['-r', path.join(repoRoot, 'e2e', 'silent.cjs'), MAIN, '--no-sandbox'],
    env,
    timeout: 60_000,
  });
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
  // The window reopens on the first task's terminal, the last view at quit.
  const shown = await page.evaluate(
    (id) => (window.__appStore.getState().selection.kind === 'terminal' ? id : null),
    ptyIds[0],
  );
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

// ── Chats: N chat cards, each on a task, each holding a transcript ──

const marker = (i) => `bench-transcript-end-${i}`;

/** A transcript of `count` nodes, a turn at a time, sized like real ones; its last line is `marker(i)`. */
function transcript(i, count) {
  const words = (n, seed) => Array.from({ length: n }, (_, k) => `word${(seed * 31 + k) % 997}`).join(' ');
  const nodes = [];
  const at = Date.now() - count * 1000;
  for (let n = 0; n < count; n++) {
    const base = { id: `bench-${i}-${n}`, parentId: null, createdAt: at + n * 1000 };
    const last = n === count - 1;
    switch (last ? 3 : n % 4) {
      case 0:
        nodes.push({ ...base, kind: 'user_message', text: words(60, n), attachments: [], delivery: 'prompt' });
        break;
      case 1:
        nodes.push({ ...base, kind: 'reasoning', text: words(120, n), status: 'completed', endedAt: base.createdAt });
        break;
      case 2:
        nodes.push({
          ...base,
          kind: 'tool_call',
          tool: 'command',
          name: 'Bash',
          title: `npm test -- part ${n}`,
          input: { command: `npm test -- part ${n}` },
          command: `npm test -- part ${n}`,
          output: Array.from({ length: 40 }, (_, k) => `  ✓ case ${k} ${words(8, n + k)}`).join('\n'),
          exitCode: 0,
          files: [],
          status: 'completed',
          endedAt: base.createdAt,
        });
        break;
      default:
        nodes.push({
          ...base,
          kind: 'assistant_message',
          text: last ? marker(i) : words(100, n),
          status: 'completed',
        });
    }
  }
  return nodes;
}

const sqlString = (value) => `'${value.replaceAll("'", "''")}'`;

/** Writes each chat's transcript into ouid's database, which only an ouid that is not running may have changed under it. */
function writeTranscripts(chatIds) {
  const sql = ['BEGIN;'];
  chatIds.forEach((id, i) => {
    transcript(i, Number(opts.nodes)).forEach((node, position) =>
      sql.push(
        `INSERT INTO chat_nodes (session_id, node_id, position, body) VALUES (${sqlString(id)}, ${sqlString(node.id)}, ${position}, ${sqlString(JSON.stringify(node))});`,
      ),
    );
  });
  sql.push('COMMIT;');
  const file = path.join(root, 'transcripts.sql');
  fs.writeFileSync(file, sql.join('\n'));
  execFileSync('sqlite3', [path.join(userData, 'ouijit.db'), `.read ${file}`]);
  const bytes = Number(
    execFileSync('sqlite3', [path.join(userData, 'ouijit.db'), 'SELECT SUM(LENGTH(body)) FROM chat_nodes'], {
      encoding: 'utf8',
    }),
  );
  return bytes;
}

async function chatsBack(page, chatIds) {
  await page.waitForFunction((ids) => ids.every((id) => window.__terminalStore.getState().displayStates[id]), chatIds, {
    timeout: timeoutMs,
    polling: 20,
  });
}

async function setupChats() {
  const t0 = performance.now();
  let app = await launch();
  let page = await launched(app);
  const chatIds = await page.evaluate(
    async ({ repoPath, chatCount }) => {
      await window.api.addProject(repoPath);
      window.__appStore.getState().setProjects(await window.api.refreshProjects());
      const ids = [];
      for (let i = 0; i < chatCount; i++) {
        const result = await window.api.task.createAndStart(repoPath, `Bench chat ${i + 1}`);
        if (!result.success) throw new Error(`task ${i + 1}: ${result.error}`);
        const id = `pty-bench-${i}`;
        await window.api.chat.start({
          id,
          agent: 'claude',
          projectPath: repoPath,
          cwd: result.worktreePath,
          worktreePath: result.worktreePath,
          taskId: result.task.taskNumber,
          label: `Bench chat ${i + 1}`,
          eager: true,
        });
        ids.push(id);
      }
      return ids;
    },
    { repoPath, chatCount },
  );
  await page.waitForFunction(
    async (count) => (await window.api.chat.listLive()).filter((c) => c.status === 'idle').length === count,
    chatCount,
    { timeout: timeoutMs, polling: 200 },
  );
  // Reloaded, the window takes the chats up as cards, which ouid keeps from then on.
  await page.reload();
  await page.waitForFunction(() => window.__launchStore?.getState().phase === 'ready', null, { timeout: timeoutMs });
  await chatsBack(page, chatIds);
  await page.evaluate(
    (id) => window.api.globalSettings.set('lastActiveView', JSON.stringify({ type: 'terminal', ptyId: id })),
    chatIds[0],
  );
  await app.close();
  await replaceOuid();
  const bytes = writeTranscripts(chatIds);

  // ouid comes back with the transcripts, and the window once onto it, so the runs measured start warm.
  app = await launch();
  page = await launched(app);
  await chatsBack(page, chatIds);
  await page.getByText(marker(0)).waitFor({ timeout: timeoutMs });
  await app.close();
  console.log(
    `setup: ${chatIds.length} chats, ${opts.nodes} nodes each (${(bytes / 1024 / 1024).toFixed(1)}MB of transcripts) in ${ms(performance.now() - t0)}`,
  );
  return chatIds;
}

async function measureChats(chatIds, update) {
  // As an update leaves it: the ouid that had the chats gone, and the app starting this build's, which resumes them.
  if (update) await replaceOuid();
  const tLaunch = performance.now();
  const app = await launch();
  await instrumentIpc(app);
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  let cdp;
  if (opts.profile) {
    cdp = await app.context().newCDPSession(page);
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    await cdp.send('Profiler.start');
  }
  const shownId = chatIds[0];
  const times = {};
  const at = (name) => () => (times[name] = performance.now() - tLaunch);
  await Promise.all([
    page
      .waitForFunction(() => window.__launchStore?.getState().phase === 'ready', null, { timeout: timeoutMs })
      .then(at('ready')),
    chatsBack(page, chatIds).then(at('allBack')),
    page
      .waitForFunction(() => window.__appStore.getState().selection.kind === 'terminal', null, {
        timeout: timeoutMs,
        polling: 20,
      })
      .then(at('shown')),
    // A locator's wait backs off to half a second between looks, which would swamp what is measured.
    page
      .waitForFunction((text) => document.body.textContent.includes(text), marker(0), {
        timeout: timeoutMs,
        polling: 20,
      })
      .then(at('shownTranscript')),
    page
      .waitForFunction((id) => window.__chatStore?.getState().sessions[id]?.info.status === 'idle', shownId, {
        timeout: timeoutMs,
        polling: 20,
      })
      .then(at('shownAgentReady')),
  ]);
  const ipc = await ipcStats(app);
  const shown = await page.evaluate(() => window.__appStore.getState().selection.kind);

  const label = update ? 'update' : 'relaunch';
  console.log(`\n[${label}] launch → window ready:          ${ms(times.ready)}`);
  console.log(`[${label}] launch → all ${chatIds.length} chats back:     ${ms(times.allBack)}`);
  console.log(`[${label}] launch → chat shown:          ${ms(times.shown)}`);
  console.log(`[${label}] launch → shown transcript:     ${ms(times.shownTranscript)}   (showing ${shown})`);
  console.log(`[${label}] launch → shown agent ready:    ${ms(times.shownAgentReady)}`);
  printIpc(`[${label}] IPC`, ipc);
  if (opts.profile) {
    printProfile(
      'renderer',
      (await cdp.send('Profiler.stop')).profile,
      path.join(outDir, `renderer-${label}.cpuprofile`),
    );
  }
  await app.close();
  return Object.fromEntries(Object.entries(times).map(([k, v]) => [k, Math.round(v)]));
}

async function benchChats() {
  console.log(
    `bench-resume: ${chatCount} chats, ${opts.nodes} nodes each, agent start ${opts['agent-start']}ms, dir=${root}`,
  );
  const chatIds = await setupChats();
  const result = { chats: chatCount, nodes: Number(opts.nodes), relaunch: await measureChats(chatIds, false) };
  if (opts.update) result.update = await measureChats(chatIds, true);
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  console.log(`\nRESULT ${JSON.stringify(result)}`);
}

async function benchTerminals() {
  const source = opts.repo ? `repo=${opts.repo}` : `files=${opts.files}`;
  console.log(`bench-resume: ${taskCount} tasks, sandbox=${opts.sandbox}, ${source}, dir=${root}`);
  const ptyIds = await setup();
  const result = await measure(ptyIds);
  console.log(`\nRESULT ${JSON.stringify(result)}`);
}

try {
  await (chatCount ? benchChats() : benchTerminals());
} finally {
  cleanup();
}
