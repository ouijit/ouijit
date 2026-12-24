import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { addProject, startOuid, until, type Ouid } from '../harness/ouid';
import { openWindow, type OpHandler } from '../harness/window';
import { opsOf, withoutWindow } from './board';

async function startedTask(ouid: Ouid, project: string): Promise<{ taskNumber: number; worktreePath: string }> {
  const started = await ouid.call<{ success: boolean; task: { taskNumber: number }; worktreePath: string }>(
    'task:create-and-start',
    project,
    'Fix auth',
  );
  expect(started.success).toBe(true);
  return { taskNumber: started.task.taskNumber, worktreePath: started.worktreePath };
}

async function shell(ouid: Ouid, project: string, task?: { taskNumber: number; worktreePath: string }) {
  const spawned = await ouid.call<{ success: boolean; ptyId: string; error?: string }>('pty:spawn', {
    cwd: task?.worktreePath ?? project,
    projectPath: project,
    cols: 80,
    rows: 24,
    ...(task && { taskId: task.taskNumber, worktreePath: task.worktreePath }),
  });
  if (!spawned.success) throw new Error(spawned.error);
  return spawned.ptyId;
}

describe('ouijit session and terminal', () => {
  test('list, read, paste into, open and close terminals through the window, a sandbox reading only its own, and say why when the window cannot', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const task = await startedTask(ouid, project);
    const window = openWindow(ouid);
    let instead: OpHandler = () => undefined;
    window.handle('terminal', (op) => instead(op));
    window.handle('terminal', (op) => {
      if (op.action !== 'paste') return undefined;
      const text = op.text as string;
      if (text.includes('\n')) return { ok: false, error: 'send one line' };
      ouid.send('pty:write', op.ptyId, text);
      return { ok: true, ptyId: op.ptyId as string };
    });
    window.handle('terminal', async (op) =>
      op.action === 'open' && op.taskNumber === task.taskNumber
        ? { ok: true, ptyId: await shell(ouid, project, task) }
        : undefined,
    );
    const a = await shell(ouid, project, task);
    const b = await shell(ouid, project);
    const ouijit = (args: string[], options = {}) => ouid.cli(args, { session: a, cwd: project, ...options });
    const json = async (args: string[], options = {}) => {
      const result = await ouijit(args, options);
      expect(result.stderr).toBe('');
      return result.json;
    };

    expect(await json(['session', 'list', '--task', String(task.taskNumber)])).toEqual([
      expect.objectContaining({
        sessionId: a,
        kind: 'terminal',
        projectPath: project,
        taskNumber: task.taskNumber,
        worktreePath: task.worktreePath,
        sandbox: 'host',
      }),
    ]);
    expect(await json(['session', 'list', '--task', String(task.taskNumber + 1)])).toEqual([]);
    expect(await json(['session', 'list'])).toEqual(
      expect.arrayContaining([expect.objectContaining({ sessionId: a }), expect.objectContaining({ sessionId: b })]),
    );

    expect(await json(['session', 'paste', a, 'echo three $((1+2)) failing'])).toEqual({
      sessionId: a,
      pasted: true,
    });
    ouid.send('pty:write', a, '\r');
    await until('the paste runs', () => window.output(a).includes('three 3 failing'));
    const read = (await json(['session', 'read', a, '--lines', '40'])) as { text: string };
    expect(read).toEqual({ sessionId: a, text: expect.stringContaining('three 3 failing'), alternateScreen: false });

    const twoLines = await ouijit(['session', 'paste', a, 'one\ntwo']);
    expect(twoLines.code).not.toBe(0);
    expect(twoLines.stderr).toContain('send one line (HTTP 400)');

    const opened = (await json([
      'terminal',
      'open',
      '--task',
      String(task.taskNumber),
      '--resume',
      '--sandbox',
      'host',
    ])) as { sessionId: string };
    expect(opened).toEqual(
      expect.objectContaining({ projectPath: project, taskNumber: task.taskNumber, sandbox: 'host' }),
    );
    expect(opened.sessionId).not.toBe(a);
    expect(await json(['session', 'close', opened.sessionId])).toEqual({ sessionId: opened.sessionId, closed: true });
    await until('the terminal closes', async () => {
      const left = (await json(['session', 'list', '--task', String(task.taskNumber)])) as Array<{ sessionId: string }>;
      return left.every((session) => session.sessionId !== opened.sessionId);
    });

    expect(opsOf(window, 'terminal')).toEqual([
      { action: 'paste', ptyId: a, text: 'echo three $((1+2)) failing' },
      { action: 'read', ptyId: a, lines: 40 },
      { action: 'paste', ptyId: a, text: 'one\ntwo' },
      { action: 'open', projectPath: project, taskNumber: task.taskNumber, resume: true, sandbox: 'none' },
      { action: 'close', ptyId: opened.sessionId },
    ]);

    const asked = window.ops.length;
    const gone = await ouijit(['session', 'read', 'pty-gone']);
    expect(gone.stderr).toContain('PTY pty-gone not found or inactive (HTTP 404)');
    expect((await ouijit(['session', 'paste', a, ''])).stderr).toContain('Missing text');
    expect(window.ops.length).toBe(asked);

    const sandboxed = { sandboxed: true };
    expect(await json(['session', 'read', a], sandboxed)).toEqual(expect.objectContaining({ sessionId: a }));
    expect((await ouijit(['session', 'read', b], sandboxed)).stderr).toMatch(/Forbidden|outside your sandbox/);
    expect((await ouijit(['session', 'paste', a, 'hi'], sandboxed)).stderr).toMatch(/Forbidden/);
    expect((await ouijit(['terminal', 'open'], sandboxed)).stderr).toMatch(/Forbidden/);
    expect(window.ops.length).toBe(asked + 1);

    instead = (op) => (op.action === 'read' ? { ok: false, error: 'The user ran this privately' } : undefined);
    const privately = await ouijit(['session', 'read', a]);
    expect(privately.code).not.toBe(0);
    expect(privately.stderr).toContain('The user ran this privately (HTTP 404)');
    instead = (op) => (op.action === 'open' ? { ok: false, error: 'Task 9 not found' } : undefined);
    expect((await ouijit(['terminal', 'open'])).stderr).toContain('Task 9 not found (HTTP 404)');
    instead = (op) => (op.action === 'open' ? { ok: true, ptyId: 'pty-never' } : undefined);
    expect((await ouijit(['terminal', 'open'])).stderr).toContain('The terminal did not open');

    const token = await ouid.tokenFor(a, true);
    await withoutWindow(ouid, async () => {
      for (const args of [
        ['session', 'read', a],
        ['session', 'paste', a, 'hi'],
        ['session', 'close', a],
        ['terminal', 'open'],
      ]) {
        const alone = await ouijit(args, { token });
        expect(alone.code).not.toBe(0);
        expect(alone.stderr).toContain('Ouijit window is not available');
      }
    });
  });

  test("open, list, focus, hide and close a terminal's panels and its diff through the window, on its own card unless another is named", async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const window = openWindow(ouid);
    const shown = [{ id: 'panel-1', kind: 'markdown', label: 'plan.md', active: true }];
    window.handle('panel', (op) => ({ ok: true, panels: shown, diffOpen: op.action === 'diff-open' }));
    const a = await shell(ouid, project);
    const b = await shell(ouid, project);
    const ouijit = (...args: string[]) => ouid.run(args, { session: a, cwd: project });

    expect(await ouijit('panel', 'open', 'markdown', 'notes/plan.md')).toEqual({
      sessionId: a,
      kind: 'markdown',
      panels: shown,
    });
    expect(await ouijit('panel', 'open', 'browser', 'http://localhost:3000', b)).toEqual({
      sessionId: b,
      kind: 'browser',
      panels: shown,
    });
    await ouijit('panel', 'open', 'script', 'Dev server');
    await ouijit('panel', 'open', 'shell');
    expect(await ouijit('panel', 'list')).toEqual({ sessionId: a, panels: shown, diffOpen: false });
    await ouijit('panel', 'focus', 'panel-2', a);
    await ouijit('panel', 'hide');
    await ouijit('panel', 'close', 'panel-2');
    expect(await ouijit('diff', 'open')).toEqual({ sessionId: a, panels: shown, diffOpen: true });
    await ouijit('diff', 'close');

    expect(opsOf(window, 'panel')).toEqual([
      { ptyId: a, action: 'add', kind: 'markdown', value: path.join(project, 'notes/plan.md') },
      { ptyId: b, action: 'add', kind: 'browser', value: 'http://localhost:3000' },
      { ptyId: a, action: 'add', kind: 'runner', value: 'Dev server' },
      { ptyId: a, action: 'add', kind: 'runner', value: 'Shell', shell: true },
      { ptyId: a, action: 'list-all' },
      { ptyId: a, action: 'focus', value: 'panel-2' },
      { ptyId: a, action: 'hide' },
      { ptyId: a, action: 'close', value: 'panel-2' },
      { ptyId: a, action: 'diff-open' },
      { ptyId: a, action: 'diff-close' },
    ]);

    const asked = window.ops.length;
    const refused = async (args: string[], message: string) => {
      const result = await ouid.cli(args, { session: a, cwd: project });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(message);
    };
    await refused(['panel', 'open', 'markdown', 'notes.txt'], 'Markdown path must be a .md file');
    await refused(['panel', 'open', 'browser', 'file:///etc/passwd'], 'A browser url must be http(s)');
    await refused(['panel', 'open', 'browser', 'not a url'], 'Invalid url');
    await refused(['panel', 'list', 'pty-gone'], 'PTY pty-gone not found or inactive');
    expect(window.ops.length).toBe(asked);

    const token = await ouid.tokenFor(a, true);
    await withoutWindow(ouid, async () => {
      const alone = await ouid.cli(['diff', 'open'], { session: a, token });
      expect(alone.stderr).toContain('Ouijit window is not available (HTTP 404)');
    });
  });
});
