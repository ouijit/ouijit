import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import type { ActiveSession, CardState } from '../../../types';
import { output, shutDown, signalAll, startOuid, tmpDir, writeResumeReporter, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-updating-');
const userData = path.join(root, 'ud');
const project = path.join(root, 'alpha');
const hookLog = path.join(root, 'hooklog');
const worktree = (task: number) => path.join(userData, 'worktrees', 'alpha', `T-${task}`);
let ouid: OuidProcess | undefined;

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

/** The database 1.13.0 left on quitting with three shells open on task 2, one of them tagged and showing a file, and a chat on task 4. */
function leftByStable(): void {
  for (const dir of [project, path.join(root, 'beta app')]) {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: dir });
  }
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project });
  git('commit', '-q', '--allow-empty', '-m', 'init');
  git('worktree', 'add', '-q', '-b', 'in-progress-2', worktree(2));
  git('worktree', 'add', '-q', '-b', 'before-rename-3', worktree(3));
  git('worktree', 'add', '-q', '-b', 'feature/custom-one', worktree(4));
  const dump = fs.readFileSync(path.join(__dirname, '../../fixtures/ouijit-1.13.0.sql'), 'utf8');
  const db = new Database(path.join(userData, 'ouijit.db'));
  db.exec(dump.replaceAll('{{root}}', root));
  db.close();
}

async function terminals(): Promise<ActiveSession[]> {
  const all = (await ouid!.connection.invoke('pty:get-active-sessions', [])) as ActiveSession[];
  return all.filter((s) => s.projectPath === project);
}

async function open(task: number, command?: string): Promise<string> {
  const options = {
    cwd: worktree(task),
    projectPath: project,
    taskId: task,
    worktreePath: worktree(task),
    command,
  };
  const { ptyId } = (await ouid!.connection.invoke('pty:spawn', [{ ...options, cols: 80, rows: 24 }])) as {
    ptyId: string;
  };
  return ptyId;
}

/** Which tasks' continue hooks have run, once every terminal is at a prompt and so past whatever it started with. */
async function continued(): Promise<string[]> {
  for (const { ptyId } of await terminals()) {
    const printed = output(ouid!.connection, ptyId);
    ouid!.connection.send('pty:write', [ptyId, 'echo "up=$((40 + 2))"\r']);
    await printed.waitFor('up=42');
  }
  if (!fs.existsSync(hookLog)) return [];
  return fs
    .readFileSync(hookLog, 'utf8')
    .trim()
    .split('\n')
    .map((line) => path.basename(line));
}

const killHolders = (ids: string[]) => ids.forEach((id) => signalAll(`--${id.split('-').pop()}.sock`, 'KILL'));

test('terminals open in 1.13.0 come back as shells with their panels and tags, and a task whose terminals later go down runs its continue hook in one of them, unless a program resumed there', async () => {
  leftByStable();
  ouid = await startOuid(userData);

  const carried = await terminals();
  expect(carried.map((s) => [s.taskId, s.worktreePath, s.label])).toEqual(
    Array(3).fill([2, worktree(2), 'In progress']),
  );
  expect(await continued()).toEqual([]);
  const cards = (await ouid.connection.invoke('card:states', [])) as Record<string, CardState>;
  const frontFirst = carried.map((s) => cards[s.ptyId]).sort((a, b) => b.focusedAt! - a.focusedAt!);
  expect(frontFirst.map((card) => card.ui)).toMatchObject([
    {
      tags: ['urgent'],
      panels: [{ kind: 'plan', planPath: path.join(project, 'notes.md') }],
      activePanelIndex: 0,
    },
    { tags: [], panels: [] },
    { tags: [], panels: [] },
  ]);
  expect(cards['pty-1798258082685-ce7pair']).toMatchObject({
    chat: true,
    ui: { tags: [] },
  });

  // Two agents on task 2; on task 3 one that never says how to resume it, then one that does.
  for (const task of [2, 2, 3]) await open(task, 'exec /bin/sh');
  const reporting = await open(3, 'exec /bin/sh');
  const reporter = path.join(root, 'report.sh');
  writeResumeReporter(reporter, ['/bin/sh']);
  ouid.connection.send('pty:write', [reporting, `sh ${reporter} $$\r`]);
  await expect
    .poll(() => fs.existsSync(path.join(userData, 'ouid', 'resume', `${reporting}.json`)), { timeout: 20_000 })
    .toBe(true);

  // A reboot takes ouid and every holder.
  const open1 = (await terminals()).map((s) => s.ptyId);
  await ouid.stop('SIGKILL');
  killHolders(open1);
  ouid = await startOuid(userData);
  expect((await terminals()).map((s) => s.ptyId).sort()).toEqual([...open1].sort());
  expect(await continued()).toEqual(['T-2']);

  // Holders that crash while ouid runs, all at once.
  await open(2, 'exec /bin/sh');
  const onTask2 = (await terminals()).filter((s) => s.taskId === 2).map((s) => s.ptyId);
  const restarted = new Set<unknown>();
  ouid.connection.onPush((channel, args) => channel === 'pty:restarted' && restarted.add(args[0]));
  killHolders(onTask2);
  await expect.poll(() => restarted.size, { timeout: 20_000 }).toBe(onTask2.length);
  expect(await continued()).toEqual(['T-2', 'T-2']);
}, 90_000);
