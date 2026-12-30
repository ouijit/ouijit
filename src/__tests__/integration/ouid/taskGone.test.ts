import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import { connectOuid } from '../../../ouid/secret';
import type { TaskWorktreeResult } from '../../../types';
import { writeFakeExecutable } from '../../fakeExecutable';
import { shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-ouid-task-gone-');
const userData = path.join(root, 'data');
const repo = path.join(root, 'project');
let ouid: OuidProcess | undefined;

// Claude stands in as a process that never answers: what is under test is that its chat ends.
const bin = path.join(root, 'bin');
fs.mkdirSync(bin);
writeFakeExecutable(
  path.join(bin, 'claude'),
  '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.0 (Claude Code)" || exec sleep 60\n',
);
const env = { PATH: `${bin}:${process.env.PATH}` };

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

const invoke = <T>(channel: string, ...args: unknown[]) => ouid!.connection.invoke(channel, args) as Promise<T>;

async function api(method: string, route: string): Promise<unknown> {
  const { url, token } = await invoke<{ url: string; token: string }>('e2e:api');
  const response = await fetch(`${url}/api/${route}`, { method, headers: { Authorization: `Bearer ${token}` } });
  return ((await response.json()) as { data: unknown }).data;
}

const deleteTask = (n: number, query = '') =>
  api('DELETE', `tasks/${n}?project=${encodeURIComponent(repo)}${query}`) as Promise<Record<string, unknown>>;

async function running(): Promise<string[]> {
  const ptys = await invoke<{ ptyId: string }[]>('pty:get-active-sessions');
  const chats = await invoke<{ id: string }[]>('chat:list-live');
  return [...ptys.map((s) => s.ptyId), ...chats.map((c) => c.id)].sort();
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A task under way with unsaved work, and an agent's terminal, a script beside it, a chat and a script beside that. */
async function busyTask(name: string) {
  const { task, worktreePath } = await invoke<TaskWorktreeResult>('task:create-and-start', repo, name);
  const taskId = task!.taskNumber;
  fs.writeFileSync(path.join(worktreePath!, 'unsaved.txt'), name);
  const ids = ['terminal', 'chat', 'script', 'chat-script'].map((kind) => `pty-${name}-${kind}`);
  const [terminal, chat, script, chatScript] = ids;
  const session = { projectPath: repo, cwd: worktreePath, worktreePath };
  const pids: number[] = [];
  const spawn = async (options: Record<string, unknown> & { ptyId: string }) => {
    const pidFile = path.join(root, `${options.ptyId}.pid`);
    const command = `sh -c 'echo $$ > ${pidFile}; exec sleep 600'`;
    expect(await invoke('pty:spawn', { ...session, ...options, command })).toMatchObject({ success: true });
    await vi.waitFor(() => expect(fs.readFileSync(pidFile, 'utf8')).toMatch(/\d+\n/), { timeout: 15_000 });
    pids.push(Number(fs.readFileSync(pidFile, 'utf8')));
  };
  await invoke('chat:start', { ...session, id: chat, agent: 'claude', taskId, eager: true });
  await Promise.all([
    spawn({ ptyId: terminal, taskId }),
    spawn({ ptyId: script, isRunner: true, parentPtyId: terminal }),
    spawn({ ptyId: chatScript, isRunner: true, parentPtyId: chat }),
  ]);
  return { taskId, worktreePath: worktreePath!, ids: [...ids].sort(), pids };
}

const ended = (pids: number[]) =>
  vi.waitFor(() => expect(pids.map(alive)).toEqual(pids.map(() => false)), { timeout: 15_000 });

test('all that runs on a task ends when it is trashed or deleted, from the CLI or the app, or went while ouid was away, and every window is told', async () => {
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], {
    cwd: repo,
  });
  ouid = await startOuid(userData, env);
  await invoke('add-project', repo);
  const windows = [ouid.connection, await connectOuid(userData)];
  const told: unknown[][] = windows.map((window) => {
    const heard: unknown[] = [];
    window.onPush((channel, args) => channel === 'work:gone' && heard.push(args[0]));
    return heard;
  });
  const trashed = await busyTask('trashed');
  const deleted = await busyTask('deleted');
  const fromApp = await busyTask('from-app');
  const orphan = await busyTask('orphan');
  const kept = await busyTask('kept');

  expect(await deleteTask(trashed.taskId)).toMatchObject({ trashed: true, uncommittedFiles: 1 });
  expect(await running()).toEqual([...deleted.ids, ...fromApp.ids, ...orphan.ids, ...kept.ids].sort());
  expect(await deleteTask(deleted.taskId, '&permanent=1')).toMatchObject({ deleted: true });
  expect(await invoke('task:trash', repo, fromApp.taskId)).toMatchObject({ trashed: true });
  expect(await running()).toEqual([...orphan.ids, ...kept.ids].sort());
  await ended([...trashed.pids, ...deleted.pids, ...fromApp.pids]);
  const gone = (taskNumber: number) => ({ projectPath: repo, taskNumber });
  for (const heard of told) {
    for (const { taskId } of [trashed, deleted, fromApp]) expect(heard).toContainEqual(gone(taskId));
    expect(heard).not.toContainEqual(gone(kept.taskId));
  }
  windows[1].close();

  // Its unsaved work comes back with it.
  await api('POST', `tasks/${trashed.taskId}/restore?project=${encodeURIComponent(repo)}`);
  expect(fs.readFileSync(path.join(trashed.worktreePath, 'unsaved.txt'), 'utf8')).toBe('trashed');

  // A version that left a trashed task's terminals running has the next one end them.
  await ouid.stop();
  const db = new Database(path.join(userData, 'ouijit.db'));
  db.prepare('UPDATE tasks SET trashed_at = ? WHERE task_number = ?').run(new Date().toISOString(), orphan.taskId);
  db.close();
  ouid = await startOuid(userData, env);
  await vi.waitFor(async () => expect(await running()).toEqual(kept.ids), { timeout: 15_000 });
  await ended(orphan.pids);
  expect(kept.pids.map(alive)).toEqual([true, true, true]);
}, 90_000);
