import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { addProject, startOuid } from '../harness/ouid';

const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
};

test('shipping or merging a task that conflicts with main says so, names the files, and leaves main as it was', async () => {
  const ouid = await startOuid();
  const project = await addProject(ouid);
  await ouid.run(['task', 'create-and-start', 'Rename', '--skip-hook', '--project', project]);
  const task = await ouid.run<{ branch: string; worktreePath: string }>(['task', 'get', '1', '--project', project]);

  fs.writeFileSync(path.join(task.worktreePath, 'README.md'), '# from the task\n');
  git(task.worktreePath, 'commit', '-qam', 'task');
  fs.writeFileSync(path.join(project, 'README.md'), '# from main\n');
  git(project, 'commit', '-qam', 'main');
  const main = git(project, 'rev-parse', 'HEAD');

  const conflict = { success: false, error: 'Merge conflicts. Resolve manually.', conflictFiles: ['README.md'] };
  expect(await ouid.call('worktree:ship', project, task.branch, 'Ship it')).toEqual(conflict);
  expect(git(project, 'rev-parse', 'HEAD')).toBe(main);
  expect(git(project, 'status', '--porcelain')).toBe('');

  expect(await ouid.call('worktree:merge', project, task.branch)).toEqual(conflict);
  expect(git(project, 'rev-parse', 'HEAD')).toBe(main);
  expect(git(project, 'status', '--porcelain')).toBe('');
});
