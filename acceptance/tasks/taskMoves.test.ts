import * as fs from 'node:fs';
import { describe, expect, test } from 'vitest';
import { addProject, startOuid } from '../harness/ouid';
import { recordPushes } from './pushes';

interface Started {
  success: boolean;
  task: { taskNumber: number; branch: string; createdAt: string };
  worktreePath: string;
}

interface Task {
  taskNumber: number;
  status: string;
  closedAt?: string;
}

describe('task moves from the CLI', () => {
  test('starting a task tells the window to open it, with how its start hook should run and who asked', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const pushes = recordPushes(ouid);
    const cli = <T = Started>(...args: string[]) =>
      ouid.run<T>([...args, '--project', project], { session: 'pty-asker' });

    const alpha = await cli('task', 'create-and-start', 'Alpha', '--hook-command', 'echo hi');
    expect(fs.existsSync(alpha.worktreePath)).toBe(true);
    expect(await pushes.next('cli:task-started')).toEqual({
      project,
      taskNumber: alpha.task.taskNumber,
      worktreePath: alpha.worktreePath,
      branch: alpha.task.branch,
      createdAt: alpha.task.createdAt,
      hookMode: 'command',
      hookCommand: 'echo hi',
      fromPtyId: 'pty-asker',
    });
    expect(pushes.of('cli-change')).toEqual([
      expect.objectContaining({ project, action: 'POST /api/tasks/start', resource: 'tasks' }),
    ]);

    for (const name of ['Beta', 'Gamma', 'Delta']) await cli('task', 'create', name);
    const beta = await cli('task', 'start', '2', '--run-hook');
    expect(await pushes.next('cli:task-started')).toMatchObject({
      taskNumber: 2,
      worktreePath: beta.worktreePath,
      hookMode: 'run',
    });
    await cli('task', 'start', '3', '--skip-hook', '--sandbox', 'host');
    expect(await pushes.next('cli:task-started')).toMatchObject({ taskNumber: 3, hookMode: 'skip', sandbox: 'none' });
    await cli('task', 'start', '4', '--sandbox', 'custom');
    const delta = await pushes.next('cli:task-started');
    expect(delta).toMatchObject({ taskNumber: 4, sandbox: { provider: 'custom', settings: project } });
    expect(delta.hookMode).toBeUndefined();
    await cli('task', 'create-and-start', 'Epsilon', '--surface', 'chat');
    expect(await pushes.next('cli:task-started')).toMatchObject({ taskNumber: 5, surface: 'chat' });

    await cli('task', 'create', 'Zeta');
    const refused = [
      { hookMode: 'bogus' },
      { hookMode: 'command' },
      { hookMode: 'command', hookCommand: '  ' },
      { surface: 'window' },
      { hookSandbox: 'vm' },
    ];
    for (const body of refused) {
      const created = await ouid.request('POST', `/api/tasks/start?project=${encodeURIComponent(project)}`, {
        body: { name: 'Never', ...body },
      });
      expect(created.status, JSON.stringify(body)).toBe(400);
      const begun = await ouid.request('POST', `/api/tasks/6/start?project=${encodeURIComponent(project)}`, { body });
      expect(begun.status, JSON.stringify(body)).toBe(400);
    }
    const tasks = await cli<Task[]>('task', 'list');
    expect(tasks.map((task) => [task.taskNumber, task.status]).sort()).toEqual([
      [1, 'in_progress'],
      [2, 'in_progress'],
      [3, 'in_progress'],
      [4, 'in_progress'],
      [5, 'in_progress'],
      [6, 'todo'],
    ]);

    const missing = await ouid.cli(['task', 'start', '99', '--project', project]);
    expect(missing.code).not.toBe(0);
    await cli('task', 'set-name', '6', 'Zeta renamed');
    await cli('script', 'set', '--name', 'Dev', '--command', 'npm run dev');
    expect(pushes.of('cli-change').slice(-2)).toEqual([
      expect.objectContaining({ action: 'PATCH /api/tasks/6/name', resource: 'tasks' }),
      expect.objectContaining({ resource: 'scripts' }),
    ]);
    await cli('task', 'start', '6');
    expect(await pushes.next('cli:task-started')).toMatchObject({ taskNumber: 6 });
    expect(pushes.of('cli:task-started')).toHaveLength(6);
  });

  test('a status change tells the window which move it was, once per real change, and a done task is completed', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const pushes = recordPushes(ouid);
    const cli = <T = unknown>(...args: string[]) => ouid.run<T>([...args, '--project', project]);
    const status = async (n: number) => (await cli<Task>('task', 'get', String(n))).status;

    await cli('task', 'create-and-start', 'One');
    await cli('task', 'create-and-start', 'Two');
    await cli('task', 'create', 'Three');
    await cli('task', 'create', 'Four');

    expect(await cli('task', 'set-status', '1', 'in_review', '--hook-command', 'claude review')).toEqual({
      success: true,
      status: 'In Review',
    });
    expect(await pushes.next('cli:task-transitioned')).toMatchObject({
      project,
      taskNumber: 1,
      origStatus: 'in_progress',
      newStatus: 'in_review',
      task: { taskNumber: 1, status: 'in_review' },
      hookMode: 'command',
      hookCommand: 'claude review',
    });
    await cli('task', 'set-status', '1', 'in_review');
    await cli('task', 'set-status', '1', 'in_progress', '--skip-hook');
    expect(await pushes.next('cli:task-transitioned')).toMatchObject({
      taskNumber: 1,
      origStatus: 'in_review',
      newStatus: 'in_progress',
      hookMode: 'skip',
    });
    await cli('task', 'set-status', '3', 'in_progress', '--run-hook');
    expect(await pushes.next('cli:task-transitioned')).toMatchObject({
      taskNumber: 3,
      origStatus: 'todo',
      newStatus: 'in_progress',
      hookMode: 'run',
    });

    await cli('task', 'set-status', '1', 'done');
    const one = await pushes.next('cli:task-completed');
    expect(one).toMatchObject({ project, taskNumber: 1, task: { taskNumber: 1, status: 'done' } });
    expect((one.task as Task).closedAt).toBeTruthy();
    expect(one.hookMode).toBeUndefined();
    await cli('task', 'set-status', '1', 'done');
    await cli('task', 'set-status', '2', 'done', '--hook-command', 'npm run deploy', '--sandbox', 'custom');
    expect(await pushes.next('cli:task-completed')).toMatchObject({
      taskNumber: 2,
      hookMode: 'command',
      hookCommand: 'npm run deploy',
      sandbox: { provider: 'custom', settings: project },
    });
    expect(pushes.of('cli:task-transitioned').map((push) => push.newStatus)).not.toContain('done');

    const bogus = await ouid.request('PATCH', `/api/tasks/4/status?project=${encodeURIComponent(project)}`, {
      body: { status: 'in_review', hookMode: 'bogus' },
    });
    expect(bogus.status).toBe(400);
    const bogusDone = await ouid.request('PATCH', `/api/tasks/4/status?project=${encodeURIComponent(project)}`, {
      body: { status: 'done', hookMode: 'bogus' },
    });
    expect(bogusDone.status).toBe(400);
    expect(await status(4)).toBe('todo');
    const toTodo = await ouid.cli(['task', 'set-status', '4', 'todo', '--run-hook', '--project', project]);
    expect(toTodo.code).not.toBe(0);
    expect(toTodo.stderr).toMatch(/no hook runs/);
    const sandboxed = await ouid.cli(
      ['task', 'set-status', '4', 'in_review', '--hook-command', 'rm -rf /', '--project', project],
      { session: 'pty-guest', sandboxed: true },
    );
    expect(sandboxed.code).not.toBe(0);
    expect(await status(4)).toBe('todo');

    const bulk = await cli<{ success: boolean; succeeded: number[]; failed: Array<{ taskNumber: number }> }>(
      'task',
      'bulk-set-status',
      'done',
      '3',
      '4',
      '99',
      '--skip-hook',
    );
    expect(bulk).toMatchObject({ success: false, status: 'Done', failed: [{ taskNumber: 99 }] });
    expect(bulk.succeeded.sort()).toEqual([3, 4]);
    const completed = [await pushes.next('cli:task-completed'), await pushes.next('cli:task-completed')];
    expect(completed.map((push) => [push.taskNumber, push.hookMode]).sort()).toEqual([
      [3, 'skip'],
      [4, 'skip'],
    ]);
    expect(pushes.of('cli:task-completed').map((push) => push.taskNumber)).toEqual([
      1,
      2,
      ...completed.map((p) => p.taskNumber),
    ]);
    expect(pushes.of('cli:task-transitioned')).toHaveLength(3);
  });

  test('hooks are kept per project with their sandbox, and refused where they cannot run', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const other = await addProject(ouid, 'other');
    const pushes = recordPushes(ouid);
    const cli = <T = unknown>(...args: string[]) => ouid.run<T>([...args, '--project', project]);

    await cli('hook', 'set', 'start', '--name', 'Agent', '--command', 'claude', '--sandbox', 'custom');
    await cli('hook', 'set', 'run', '--name', 'Dev', '--command', 'npm run dev', '--sandbox', 'host');
    await cli('hook', 'set', 'done', '--name', 'Ship', '--command', 'npm run deploy');
    expect(await cli('hook', 'get', 'start')).toMatchObject({ name: 'Agent', command: 'claude', sandbox: 'custom' });
    expect(await cli('hook', 'list')).toMatchObject({
      start: { command: 'claude' },
      run: { command: 'npm run dev' },
      done: { command: 'npm run deploy' },
    });
    expect(await ouid.run(['hook', 'list', '--project', other])).toEqual({});
    expect(pushes.of('cli-change').map((push) => push.resource)).toEqual(['hooks', 'hooks', 'hooks']);

    const put = (type: string, sandbox: string) =>
      ouid.request('PUT', `/api/hooks/${type}?project=${encodeURIComponent(project)}`, {
        body: { name: 'Agent', command: 'codex', sandbox },
      });
    expect((await put('start', 'vm')).status).toBe(400);
    expect((await put('run', 'nono')).status).toBe(400);
    const cliRefusal = await ouid.cli(['hook', 'set', 'run', '--name', 'x', '--command', 'x', '--sandbox', 'nono']);
    expect(cliRefusal.code).not.toBe(0);
    const guest = await ouid.cli(['hook', 'set', 'start', '--name', 'x', '--command', 'x', '--project', project], {
      session: 'pty-guest',
      sandboxed: true,
    });
    expect(guest.code).not.toBe(0);
    expect(await cli('hook', 'get', 'start')).toMatchObject({ command: 'claude', sandbox: 'custom' });

    await cli('hook', 'delete', 'run');
    expect(await cli('hook', 'get', 'run')).toBeNull();
    expect(Object.keys((await cli<Record<string, unknown>>('hook', 'list')) ?? {}).sort()).toEqual(['done', 'start']);
  });
});
