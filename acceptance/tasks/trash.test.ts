import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { addProject, startOuid } from '../harness/ouid';

interface Started {
  task: { taskNumber: number; branch: string };
  worktreePath: string;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

describe('the trash', () => {
  test('keeps a trashed task’s branch and uncommitted work, gives both back on restore, and deletes for good on request', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const cli = <T = Record<string, unknown>>(...args: string[]) => ouid.run<T>([...args, '--project', project]);

    const started = await cli<Started>('task', 'create-and-start', 'Fix auth', '--skip-hook');
    const { worktreePath } = started;
    const { branch } = started.task;
    git(worktreePath, 'commit', '-q', '--allow-empty', '-m', 'wip');
    fs.writeFileSync(path.join(worktreePath, 'auth.ts'), 'export function login() {}\n');
    await cli('task', 'create', 'Untouched');

    expect(await cli('task', 'trash', '1')).toEqual(
      expect.objectContaining({
        success: true,
        trashed: true,
        taskNumber: 1,
        branch,
        branchKept: true,
        unmergedCommits: 1,
        uncommittedFiles: 1,
        worktreeTrashed: worktreePath,
        restore: 'ouijit task restore 1',
      }),
    );
    expect(fs.existsSync(worktreePath)).toBe(false);
    expect(git(project, 'branch', '--list', branch)).toContain(branch);
    expect((await cli<Array<{ taskNumber: number }>>('task', 'list')).map((t) => t.taskNumber)).toEqual([2]);
    expect(await cli('task', 'get', '1').catch((error: Error) => error.message)).toMatch(/not found/);
    expect(await cli('trash', 'list')).toEqual({
      tasks: [expect.objectContaining({ projectPath: project, taskNumber: 1, name: 'Fix auth', branch })],
      chats: [],
      retentionDays: 30,
    });

    const restored = await cli<{ success: boolean; worktreePath: string; task: { taskNumber: number } }>(
      'task',
      'restore',
      '1',
    );
    expect(restored).toMatchObject({ success: true, task: { taskNumber: 1, branch } });
    expect(fs.readFileSync(path.join(restored.worktreePath, 'auth.ts'), 'utf8')).toContain('login');
    expect(git(restored.worktreePath, 'status', '--porcelain')).toContain('auth.ts');
    expect((await cli('trash', 'list')).tasks).toEqual([]);
    const missing = await ouid.cli(['task', 'restore', '1', '--project', project]);
    expect(missing.code).not.toBe(0);

    expect(await cli('task', 'trash', '1', '--permanent')).toEqual(
      expect.objectContaining({ success: true, deleted: true, taskNumber: 1, branch, branchDeleted: true }),
    );
    expect(git(project, 'branch', '--list', branch)).toBe('');
    expect((await cli('trash', 'list')).tasks).toEqual([]);
    expect((await cli<Array<{ taskNumber: number }>>('task', 'list')).map((t) => t.taskNumber)).toEqual([2]);
  });
});
