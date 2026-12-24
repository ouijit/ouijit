/**
 * What restoring many task terminals at once costs in git processes. Each
 * process is counted by a `git` on PATH that logs and runs the real one.
 */

import { test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFileSync } from 'node:child_process';
import { getGitFileStatus } from '../../git';
import { getTaskWithWorkspace } from '../../taskLifecycle';
import { getWorktreeBaseDir } from '../../worktree';
import { createTask, _resetCacheForTesting } from '../../db';
import { writeFakeExecutable } from '../fakeExecutable';

let tmpDir: string;
let repoDir: string;
let worktreesDir: string;
let gitLog: string;
const realPath = process.env.PATH;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function gitRuns(): { count: number; mostAtOnce: number } {
  const lines = fs.existsSync(gitLog) ? fs.readFileSync(gitLog, 'utf8').split('\n').filter(Boolean) : [];
  fs.rmSync(gitLog, { force: true });
  let running = 0;
  let mostAtOnce = 0;
  for (const line of lines) {
    running += line === 'start' ? 1 : -1;
    mostAtOnce = Math.max(mostAtOnce, running);
  }
  return { count: lines.filter((l) => l === 'start').length, mostAtOnce };
}

async function addTask(taskNumber: number): Promise<string> {
  const worktree = path.join(worktreesDir, `T-${taskNumber}`);
  git(repoDir, 'worktree', 'add', '-q', '-b', `task-${taskNumber}`, worktree);
  await createTask(repoDir, taskNumber, `Task ${taskNumber}`, { branch: `task-${taskNumber}`, worktreePath: worktree });
  return worktree;
}

beforeAll(() => {
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-counting-git-'));
  gitLog = path.join(bin, 'runs.log');
  writeFakeExecutable(
    path.join(bin, 'git'),
    `#!/bin/sh\necho start >> "\${0%/*}/runs.log"\n'${realGit}' "$@"\ncode=$?\necho end >> "\${0%/*}/runs.log"\nexit $code\n`,
  );
  process.env.PATH = `${bin}:${realPath}`;
});

afterAll(() => {
  process.env.PATH = realPath;
  fs.rmSync(path.dirname(gitLog), { recursive: true, force: true });
});

beforeEach(() => {
  _resetCacheForTesting();
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-git-load-')));
  repoDir = path.join(tmpDir, 'project');
  worktreesDir = getWorktreeBaseDir('project');
  fs.mkdirSync(repoDir);
  git(repoDir, 'init', '-q', '--initial-branch=main');
  git(repoDir, 'config', 'user.email', 'test@test.com');
  git(repoDir, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(repoDir, 'app.txt'), 'one\n');
  fs.writeFileSync(path.join(repoDir, 'moved.txt'), Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join(''));
  git(repoDir, 'add', '.');
  git(repoDir, 'commit', '-q', '-m', 'first');
});

afterEach(() => {
  fs.rmSync(worktreesDir, { recursive: true, force: true });
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('concurrent status requests for one worktree cost one run, and many worktrees run a bounded number at once', async () => {
  const worktree = await addTask(1);
  fs.writeFileSync(path.join(worktree, 'app.txt'), 'one\ntwo\n');
  git(worktree, 'commit', '-q', '-am', 'second');
  fs.writeFileSync(path.join(worktree, 'app.txt'), 'one\ntwo\nthree\n');
  git(worktree, 'mv', 'moved.txt', 'renamed.txt');
  fs.appendFileSync(path.join(worktree, 'renamed.txt'), 'line 20\n');
  fs.writeFileSync(path.join(worktree, 'é new.txt'), 'a\nb\n');

  await getGitFileStatus(worktree, 'main');
  gitRuns();
  const alone = await getGitFileStatus(worktree, 'main');
  const oneRun = gitRuns().count;

  const together = await Promise.all(Array.from({ length: 20 }, () => getGitFileStatus(worktree, 'main')));
  expect(gitRuns().count).toBe(oneRun);
  for (const status of together) expect(status).toEqual(alone);

  expect(alone).toMatchObject({ branch: 'task-1', base: 'main', commitsAheadOfMain: 1 });
  expect(alone?.changedFiles).toEqual(
    expect.arrayContaining([
      { path: 'app.txt', status: 'M', additions: 2, deletions: 0 },
      { path: 'renamed.txt', status: 'R', oldPath: 'moved.txt', additions: 1, deletions: 0 },
    ]),
  );
  expect(alone?.changedFiles).toHaveLength(2);
  expect(alone?.untrackedFiles).toEqual([{ path: 'é new.txt', status: '?', additions: 2, deletions: 0 }]);

  const worktrees = [worktree];
  for (let n = 2; n <= 12; n++) worktrees.push(await addTask(n));
  await Promise.all(worktrees.map((w) => getGitFileStatus(w, 'main')));
  gitRuns();
  const statuses = await Promise.all(worktrees.map((w) => getGitFileStatus(w, 'main')));
  expect(statuses.map((s) => s?.branch)).toEqual(worktrees.map((_, i) => `task-${i + 1}`));
  const load = gitRuns();
  expect(load.count).toBe(worktrees.length * oneRun);
  expect(load.mostAtOnce).toBeLessThanOrEqual(4 * oneRun);
}, 60_000);

test('looking up a task runs no git however many worktrees the project has, and still names a removed one', async () => {
  for (let n = 1; n <= 5; n++) await addTask(n);
  gitRuns();
  expect((await getTaskWithWorkspace(repoDir, 3))?.worktreePath).toBe(path.join(worktreesDir, 'T-3'));
  expect(gitRuns().count).toBe(0);

  for (let n = 6; n <= 50; n++) await addTask(n);
  gitRuns();
  expect((await getTaskWithWorkspace(repoDir, 40))?.worktreePath).toBe(path.join(worktreesDir, 'T-40'));
  expect(gitRuns().count).toBe(0);

  const removed = path.join(worktreesDir, 'T-8');
  git(repoDir, 'worktree', 'remove', removed);
  expect((await getTaskWithWorkspace(repoDir, 8))?.worktreePath).toBe(removed);
}, 60_000);
