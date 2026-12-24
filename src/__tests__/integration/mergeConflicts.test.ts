import { test, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { _resetCacheForTesting } from '../../db';
import { mergeIntoMain } from '../../git';
import { createTodoTask, shipWorktree, startTask } from '../../worktree';

let tmpDir: string;
let projectDir: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function commit(cwd: string, file: string, text: string): void {
  fs.writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', text.trim());
}

beforeEach(() => {
  _resetCacheForTesting();
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-merge-conflicts-')));
  projectDir = path.join(tmpDir, 'project');
  fs.mkdirSync(projectDir);
  git(projectDir, 'init', '-q', '-b', 'main');
  git(projectDir, 'config', 'user.email', 'test@test.com');
  git(projectDir, 'config', 'user.name', 'Test');
  commit(projectDir, 'shared.txt', 'first\n');
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('a conflicting ship or merge says so and names the files, leaving both branches as they were', async () => {
  const todo = await createTodoTask(projectDir, 'Feature');
  const started = await startTask(projectDir, todo.task!.taskNumber);
  const worktree = started.worktreePath!;
  const branch = started.task!.branch!;
  commit(worktree, 'shared.txt', 'from the task\n');
  commit(worktree, 'clean.txt', 'only the task\n');
  commit(projectDir, 'shared.txt', 'from main\n');
  const main = git(projectDir, 'rev-parse', 'main');

  expect(await shipWorktree(projectDir, branch)).toEqual({
    success: false,
    error: 'Merge conflicts. Resolve manually.',
    conflictFiles: ['shared.txt'],
  });
  expect(git(projectDir, 'rev-parse', 'main')).toBe(main);
  expect(git(projectDir, 'status', '--porcelain')).toBe('');

  git(projectDir, 'checkout', '-q', '-b', 'side', 'main~1');
  commit(projectDir, 'shared.txt', 'from the side\n');
  expect(mergeIntoMain(projectDir)).toEqual({
    success: false,
    error: 'Merge conflicts. Resolve manually.',
    conflictFiles: ['shared.txt'],
  });
  expect(git(projectDir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('side');
  expect(git(projectDir, 'status', '--porcelain')).toBe('');
  expect(git(projectDir, 'rev-parse', 'main')).toBe(main);
});
