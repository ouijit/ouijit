import { test, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startHookServer, stopHookServer } from '../../../hookServer';
import { chatHost } from '../../../chat/host';
import { _resetCacheForTesting, addProject, createTask } from '../../../db';
import { invoke } from '../../../ipc/helpers';
import { registerProjectHandlers } from '../../../ipc/handlers/project';
import { getHookStatus, recordHookStatus } from '../../../hookStatus';
import {
  endAllPtys,
  getActiveSessionCount,
  isPtyActive,
  reconnectPty,
  spawnPty,
  writeToPty,
} from '../../../ptyManager';
import { getOuidSocketDir } from '../../../paths';
import { getShellIntegrationDir, installShellIntegration } from '../../../shellIntegration';
import { localSessions, stopLocalSessions } from '../../../ouid/sessions';
import { loadCassettes, replayingSpawn } from '../chat/cassette';
import { writeFakeExecutable } from '../../fakeExecutable';

const originalPath = process.env.PATH;
let tmp: string;

beforeAll(async () => {
  _resetCacheForTesting();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-stop-all-')));
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  writeFakeExecutable(path.join(bin, 'claude'), '#!/bin/sh\necho "2.1.316"\n');
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
  chatHost._setOptionsForTesting({ spawnProcess: replayingSpawn(loadCassettes('claude-background')) });
  registerProjectHandlers();
  await startHookServer();
});

afterAll(async () => {
  endAllPtys();
  process.env.PATH = originalPath;
  delete process.env.CLAUDE_CONFIG_DIR;
  await stopHookServer();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until<T>(read: () => T | undefined | null | false, what: string): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() - started > 15_000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test('Stop All counts what runs here, then ends every terminal with what it started, even outside its group, and every chat', async () => {
  const project = path.join(tmp, 'web');
  fs.mkdirSync(project);
  execFileSync('git', ['init', '-q'], { cwd: project });

  // A program in a process group of its own, as the shell puts a background job, that ignores the hangup
  // and the polite request both.
  const pidFile = path.join(tmp, 'escaped.pid');
  const escape = `python3 -c "import os,signal,time; [signal.signal(s, signal.SIG_IGN) for s in (signal.SIGHUP, signal.SIGTERM)]; open('${pidFile}','w').write(str(os.getpid())); [(os.kill(${process.pid}, 0), time.sleep(0.5)) for _ in range(600)]"`;
  const shell = await spawnPty({ cwd: project, projectPath: project, label: 'npm run dev' });
  const agent = await spawnPty({ cwd: project, projectPath: project, taskId: 1, label: 'Fix auth' });
  if (!shell.success || !agent.success) throw new Error('could not start the terminals');
  recordHookStatus(agent.ptyId!, 'thinking');
  await chatHost.start({ id: 'chat-stop-all', agent: 'claude', projectPath: project, cwd: project, taskId: null });

  await until(() => reconnectPty(shell.ptyId!).bufferedOutput?.includes('\x1b[?2004h'), 'the prompt');
  writeToPty(shell.ptyId!, `${escape} &\r`);
  const escaped = await until(
    () => fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf8')),
    'the escaped program',
  );
  expect(alive(escaped)).toBe(true);

  expect(localSessions()).toMatchObject({
    host: null,
    agents: 2,
    working: 1,
    terminals: 1,
  });
  expect(
    localSessions()
      .sessions.map((session) => session.label)
      .sort(),
  ).toEqual(['web', 'web / Fix auth', 'web / npm run dev']);

  recordHookStatus(agent.ptyId!, 'ready');
  expect(localSessions().waiting).toEqual([{ label: 'web / Fix auth', projectPath: project, sessionId: agent.ptyId }]);

  expect(await stopLocalSessions()).toEqual({ left: 0 });
  expect(alive(escaped)).toBe(false);
  expect(getActiveSessionCount()).toBe(0);
  expect(chatHost.isLive('chat-stop-all')).toBe(false);
  expect(localSessions()).toMatchObject({ agents: 0, terminals: 0, working: 0, sessions: [] });
}, 40_000);

test('removing a project ends its terminals and chats, and leaves other projects running', async () => {
  const [removed, kept] = ['removed', 'kept'].map((name) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    return dir;
  });
  for (const dir of [removed, kept]) await addProject(dir);
  const terminals = await Promise.all([removed, kept].map((dir) => spawnPty({ cwd: dir, projectPath: dir })));
  for (const [id, dir] of [
    ['chat-removed', removed],
    ['chat-kept', kept],
  ])
    await chatHost.start({ id, agent: 'claude', projectPath: dir, cwd: dir, taskId: 2 });

  await invoke('remove-project', [removed]);

  expect(terminals.map(({ ptyId }) => isPtyActive(ptyId!))).toEqual([false, true]);
  expect([chatHost.isLive('chat-removed'), chatHost.isLive('chat-kept')]).toEqual([false, true]);
  expect(localSessions().sessions.map((session) => session.projectPath)).toEqual([kept, kept]);
  await stopLocalSessions();
}, 40_000);

test('what a new terminal asks of Ouijit while ouid is too busy to have attached to it is answered as that terminal', async () => {
  const project = path.join(tmp, 'early');
  fs.mkdirSync(project);
  execFileSync('git', ['init', '-q'], { cwd: project });
  await addProject(project);
  await createTask(project, 1, 'Early');
  installShellIntegration(getShellIntegrationDir());

  const [status, task, answered] = ['status', 'task', 'answered'].map((name) => path.join(tmp, name));
  const call = (request: string, to: string) =>
    `curl -sv -H "Authorization: Bearer $(cat "$OUIJIT_API_TOKEN_FILE")" ${request} >${to} 2>${to}.sent`;
  const command = [
    call(`-d '{"action":"status","ptyId":"pty-early","status":"thinking"}' "$OUIJIT_API_URL/hook"`, status),
    call('"$OUIJIT_API_URL/api/tasks/current"', task),
  ].join(' & ');
  const sockets = () => (fs.existsSync(getOuidSocketDir()) ? fs.readdirSync(getOuidSocketDir()) : []);
  const before = sockets().length;
  const spawned = spawnPty({
    cwd: project,
    projectPath: project,
    taskId: 1,
    ptyId: 'pty-early',
    command: `${command}; wait; touch ${answered}`,
  });

  // ouid is this process, so it hears nothing, its new holder included, until both calls are waiting on it.
  while (sockets().length === before) await new Promise((resolve) => setImmediate(resolve));
  const sent = (to: string) =>
    fs.existsSync(`${to}.sent`) && fs.readFileSync(`${to}.sent`, 'utf8').includes('> Authorization');
  const deadline = Date.now() + 15_000;
  while (!(sent(status) && sent(task)) && Date.now() < deadline) execFileSync('sleep', ['0.01']);

  expect(await spawned).toMatchObject({ success: true });
  await until(() => fs.existsSync(answered), 'the answers');
  expect(JSON.parse(fs.readFileSync(task, 'utf8'))).toMatchObject({ data: { taskNumber: 1, name: 'Early' } });
  expect(getHookStatus('pty-early')?.status).toBe('thinking');
  await stopLocalSessions();
}, 40_000);
