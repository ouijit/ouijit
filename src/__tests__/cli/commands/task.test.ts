import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { Command } from 'commander';
import { registerTaskCommands } from '../../../cli/commands/task';

import { get, post, patch, del } from '../../../cli/api';

vi.mock('../../../cli/api', () => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  projectQuery: (p: string) => '?project=' + encodeURIComponent(p),
}));

function captureOutput() {
  const chunks: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((data) => {
    chunks.push(typeof data === 'string' ? data : data.toString());
    return true;
  });
  return {
    spy,
    getJson: () => {
      spy.mockRestore();
      return JSON.parse(chunks.join(''));
    },
  };
}

const PROJECT = '/test/project';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerTaskCommands(program, async () => PROJECT);
  return program;
}

describe('task commands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('list calls GET /api/tasks', async () => {
    vi.mocked(get).mockResolvedValue([{ taskNumber: 1, name: 'Task A' }]);
    const output = captureOutput();
    await createProgram().parseAsync(['task', 'list'], { from: 'user' });
    const result = output.getJson();
    expect(get).toHaveBeenCalledWith(`/api/tasks?project=${encodeURIComponent(PROJECT)}`);
    expect(result).toEqual([{ taskNumber: 1, name: 'Task A' }]);
  });

  test('get calls GET /api/tasks/:number', async () => {
    vi.mocked(get).mockResolvedValue({ taskNumber: 1, name: 'My task' });
    const output = captureOutput();
    await createProgram().parseAsync(['task', 'get', '1'], { from: 'user' });
    const result = output.getJson();
    expect(get).toHaveBeenCalledWith(`/api/tasks/1?project=${encodeURIComponent(PROJECT)}`);
    expect(result.name).toBe('My task');
  });

  describe('current', () => {
    const ORIGINAL_PTY_ID = process.env['OUIJIT_SESSION_ID'];

    afterEach(() => {
      if (ORIGINAL_PTY_ID === undefined) delete process.env['OUIJIT_SESSION_ID'];
      else process.env['OUIJIT_SESSION_ID'] = ORIGINAL_PTY_ID;
    });

    test('calls GET /api/tasks/current with no project query', async () => {
      process.env['OUIJIT_SESSION_ID'] = 'pty-123';
      vi.mocked(get).mockResolvedValue({ taskNumber: 7, name: 'Owned task' });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'current'], { from: 'user' });
      const result = output.getJson();
      expect(get).toHaveBeenCalledWith('/api/tasks/current');
      expect(result.taskNumber).toBe(7);
    });

    test('errors and exits non-zero when OUIJIT_SESSION_ID is unset', async () => {
      delete process.env['OUIJIT_SESSION_ID'];
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code}`);
      }) as never);
      try {
        await expect(createProgram().parseAsync(['task', 'current'], { from: 'user' })).rejects.toThrow(/exit:1/);
        expect(get).not.toHaveBeenCalled();
        expect(errSpy).toHaveBeenCalled();
      } finally {
        errSpy.mockRestore();
        exitSpy.mockRestore();
      }
    });
  });

  test('create calls POST /api/tasks', async () => {
    vi.mocked(post).mockResolvedValue({ success: true, task: { name: 'Test task' } });
    const output = captureOutput();
    await createProgram().parseAsync(['task', 'create', 'Test task', '--prompt', 'Do stuff'], { from: 'user' });
    const result = output.getJson();
    expect(post).toHaveBeenCalledWith(`/api/tasks?project=${encodeURIComponent(PROJECT)}`, {
      name: 'Test task',
      prompt: 'Do stuff',
    });
    expect(result.success).toBe(true);
  });

  test('a prompt or description given as - is read from stdin, on create, create-and-start and set-description', async () => {
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
    const feed = (text: string) =>
      Object.defineProperty(process, 'stdin', { value: Readable.from([text]), configurable: true });
    vi.mocked(post).mockResolvedValue({ success: true, task: { taskNumber: 4 } });
    vi.mocked(patch).mockResolvedValue({ success: true });
    try {
      const query = `?project=${encodeURIComponent(PROJECT)}`;
      feed('# Brief\n\nEvery line of it.\n');
      let output = captureOutput();
      await createProgram().parseAsync(['task', 'create', 'Billing', '--prompt', '-'], { from: 'user' });
      output.getJson();
      expect(post).toHaveBeenLastCalledWith(`/api/tasks${query}`, {
        name: 'Billing',
        prompt: '# Brief\n\nEvery line of it.',
      });

      feed('Started from a brief');
      output = captureOutput();
      await createProgram().parseAsync(['task', 'create-and-start', 'Billing', '--prompt', '-', '--run-hook'], {
        from: 'user',
      });
      output.getJson();
      expect(post).toHaveBeenLastCalledWith(
        `/api/tasks/start${query}`,
        expect.objectContaining({ prompt: 'Started from a brief' }),
      );

      feed('A new description');
      output = captureOutput();
      await createProgram().parseAsync(['task', 'set-description', '4', '-'], { from: 'user' });
      output.getJson();
      expect(patch).toHaveBeenLastCalledWith(`/api/tasks/4/description${query}`, { description: 'A new description' });
    } finally {
      Object.defineProperty(process, 'stdin', stdin);
    }
  });

  test('--model opens the task as a chat on that model, and a start its agent refuses fails with why', async () => {
    vi.mocked(post).mockResolvedValue({ success: true });
    const chat = {
      info: { status: 'error', statusDetail: 'No model called gpt-0 for Claude Code. Choose one of: opus, sonnet' },
    };
    vi.mocked(get).mockImplementation(async (url: string) =>
      url.startsWith('/api/chats/') ? chat : { sessions: [{ sessionId: 'pty-chat', kind: 'chat' }] },
    );
    await expect(
      createProgram().parseAsync(['task', 'start', '3', '--model', 'gpt-0', '--run-hook'], { from: 'user' }),
    ).rejects.toThrow(
      'No model called gpt-0 for Claude Code. Choose one of: opus, sonnet. Task 3 is started; its chat did not start.',
    );
    expect(post).toHaveBeenCalledWith(
      `/api/tasks/3/start?project=${encodeURIComponent(PROJECT)}`,
      expect.objectContaining({ model: 'gpt-0', hookMode: 'run' }),
    );
    expect(get).toHaveBeenCalledWith('/api/chats/pty-chat');
  });

  describe('start hook flags', () => {
    test('start with no hook flag omits hookMode', async () => {
      vi.mocked(post).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'start', '3'], { from: 'user' });
      output.getJson();
      expect(post).toHaveBeenCalledWith(`/api/tasks/3/start?project=${encodeURIComponent(PROJECT)}`, {
        branchName: undefined,
      });
    });

    test('start --run-hook sends hookMode run', async () => {
      vi.mocked(post).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'start', '3', '--run-hook'], { from: 'user' });
      output.getJson();
      expect(post).toHaveBeenCalledWith(`/api/tasks/3/start?project=${encodeURIComponent(PROJECT)}`, {
        branchName: undefined,
        hookMode: 'run',
      });
    });

    test('start --skip-hook sends hookMode skip', async () => {
      vi.mocked(post).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'start', '3', '--skip-hook'], { from: 'user' });
      output.getJson();
      expect(post).toHaveBeenCalledWith(`/api/tasks/3/start?project=${encodeURIComponent(PROJECT)}`, {
        branchName: undefined,
        hookMode: 'skip',
      });
    });

    test('start --hook-command sends hookMode command + hookCommand', async () => {
      vi.mocked(post).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'start', '3', '--hook-command', 'claude'], { from: 'user' });
      output.getJson();
      expect(post).toHaveBeenCalledWith(`/api/tasks/3/start?project=${encodeURIComponent(PROJECT)}`, {
        branchName: undefined,
        hookMode: 'command',
        hookCommand: 'claude',
      });
    });

    test('create-and-start --run-hook sends hookMode run', async () => {
      vi.mocked(post).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'create-and-start', 'New task', '--run-hook'], { from: 'user' });
      output.getJson();
      expect(post).toHaveBeenCalledWith(`/api/tasks/start?project=${encodeURIComponent(PROJECT)}`, {
        name: 'New task',
        prompt: undefined,
        branchName: undefined,
        hookMode: 'run',
      });
    });

    test('--sandbox rides along with any hook flag as hookSandbox, and is refused where no hook runs', async () => {
      vi.mocked(post).mockResolvedValue({ success: true });
      vi.mocked(patch).mockResolvedValue({ success: true });
      const run = async (args: string[]) => {
        const output = captureOutput();
        await createProgram().parseAsync(args, { from: 'user' });
        output.getJson();
      };

      await run(['task', 'start', '3', '--run-hook', '--sandbox', 'host']);
      expect(vi.mocked(post).mock.lastCall?.[1]).toMatchObject({ hookMode: 'run', hookSandbox: 'none' });
      await run(['task', 'set-status', '3', 'in_review', '--sandbox', 'custom']);
      expect(vi.mocked(patch).mock.lastCall?.[1]).toEqual({ status: 'in_review', hookSandbox: 'custom' });

      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code}`);
      }) as never);
      vi.mocked(patch).mockClear();
      try {
        await expect(run(['task', 'set-status', '3', 'todo', '--sandbox', 'nono'])).rejects.toThrow(/exit:1/);
        await expect(run(['task', 'set-status', '3', 'done', '--sandbox', 'vm'])).rejects.toThrow(/exit:1/);
        expect(patch).not.toHaveBeenCalled();
      } finally {
        errSpy.mockRestore();
        exitSpy.mockRestore();
      }
    });

    test('mutually exclusive hook flags error and exit non-zero', async () => {
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code}`);
      }) as never);
      try {
        await expect(
          createProgram().parseAsync(['task', 'start', '3', '--run-hook', '--skip-hook'], { from: 'user' }),
        ).rejects.toThrow(/exit:1/);
        expect(post).not.toHaveBeenCalled();
        expect(errSpy).toHaveBeenCalled();
      } finally {
        errSpy.mockRestore();
        exitSpy.mockRestore();
      }
    });
  });

  test('set-status calls PATCH /api/tasks/:number/status', async () => {
    vi.mocked(patch).mockResolvedValue({ success: true });
    const output = captureOutput();
    await createProgram().parseAsync(['task', 'set-status', '1', 'in_progress'], { from: 'user' });
    const result = output.getJson();
    expect(patch).toHaveBeenCalledWith(`/api/tasks/1/status?project=${encodeURIComponent(PROJECT)}`, {
      status: 'in_progress',
    });
    expect(result.success).toBe(true);
  });

  describe('set-status done hook flags', () => {
    test('done with no flags sends just the status (renderer shows the dialog)', async () => {
      vi.mocked(patch).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'set-status', '1', 'done'], { from: 'user' });
      output.getJson();
      expect(patch).toHaveBeenCalledWith(expect.any(String), { status: 'done' });
    });

    test('done --run-hook forwards hookMode run', async () => {
      vi.mocked(patch).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'set-status', '1', 'done', '--run-hook'], { from: 'user' });
      output.getJson();
      expect(patch).toHaveBeenCalledWith(expect.any(String), { status: 'done', hookMode: 'run' });
    });

    test('done --skip-hook forwards hookMode skip', async () => {
      vi.mocked(patch).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'set-status', '1', 'done', '--skip-hook'], { from: 'user' });
      output.getJson();
      expect(patch).toHaveBeenCalledWith(expect.any(String), { status: 'done', hookMode: 'skip' });
    });

    test('done --hook-command forwards hookMode command + hookCommand', async () => {
      vi.mocked(patch).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'set-status', '1', 'done', '--hook-command', 'npm run deploy'], {
        from: 'user',
      });
      output.getJson();
      expect(patch).toHaveBeenCalledWith(expect.any(String), {
        status: 'done',
        hookMode: 'command',
        hookCommand: 'npm run deploy',
      });
    });

    test('done with both --skip-hook and --hook-command exits non-zero', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await createProgram().parseAsync(['task', 'set-status', '1', 'done', '--skip-hook', '--hook-command', 'x'], {
          from: 'user',
        });
        expect(exitSpy).toHaveBeenCalledWith(1);
      } finally {
        exitSpy.mockRestore();
        errSpy.mockRestore();
      }
    });

    test('done with empty --hook-command exits non-zero', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await createProgram().parseAsync(['task', 'set-status', '1', 'done', '--hook-command', '  '], { from: 'user' });
        expect(exitSpy).toHaveBeenCalledWith(1);
      } finally {
        exitSpy.mockRestore();
        errSpy.mockRestore();
      }
    });

    test('done with both --skip-hook and --run-hook exits non-zero', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await createProgram().parseAsync(['task', 'set-status', '1', 'done', '--skip-hook', '--run-hook'], {
          from: 'user',
        });
        expect(exitSpy).toHaveBeenCalledWith(1);
      } finally {
        exitSpy.mockRestore();
        errSpy.mockRestore();
      }
    });
  });

  describe('set-status in_progress/in_review hook flags', () => {
    test('in_review with no flags sends just the status (renderer shows the dialog)', async () => {
      vi.mocked(patch).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'set-status', '1', 'in_review'], { from: 'user' });
      output.getJson();
      expect(patch).toHaveBeenCalledWith(expect.any(String), { status: 'in_review' });
    });

    test('in_review --run-hook forwards hookMode run', async () => {
      vi.mocked(patch).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'set-status', '1', 'in_review', '--run-hook'], { from: 'user' });
      output.getJson();
      expect(patch).toHaveBeenCalledWith(expect.any(String), { status: 'in_review', hookMode: 'run' });
    });

    test('in_review --skip-hook forwards hookMode skip', async () => {
      vi.mocked(patch).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'set-status', '1', 'in_review', '--skip-hook'], { from: 'user' });
      output.getJson();
      expect(patch).toHaveBeenCalledWith(expect.any(String), { status: 'in_review', hookMode: 'skip' });
    });

    test('in_review --hook-command forwards hookMode command + hookCommand', async () => {
      vi.mocked(patch).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'set-status', '1', 'in_review', '--hook-command', 'claude review'], {
        from: 'user',
      });
      output.getJson();
      expect(patch).toHaveBeenCalledWith(expect.any(String), {
        status: 'in_review',
        hookMode: 'command',
        hookCommand: 'claude review',
      });
    });

    test('in_progress --run-hook forwards hookMode run', async () => {
      vi.mocked(patch).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'set-status', '1', 'in_progress', '--run-hook'], { from: 'user' });
      output.getJson();
      expect(patch).toHaveBeenCalledWith(expect.any(String), { status: 'in_progress', hookMode: 'run' });
    });

    test('in_review with both --run-hook and --skip-hook exits non-zero', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await createProgram().parseAsync(['task', 'set-status', '1', 'in_review', '--run-hook', '--skip-hook'], {
          from: 'user',
        });
        expect(exitSpy).toHaveBeenCalledWith(1);
      } finally {
        exitSpy.mockRestore();
        errSpy.mockRestore();
      }
    });

    test('hook flags on todo exit non-zero (no hook on that transition)', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await createProgram().parseAsync(['task', 'set-status', '1', 'todo', '--skip-hook'], { from: 'user' });
        expect(exitSpy).toHaveBeenCalledWith(1);
      } finally {
        exitSpy.mockRestore();
        errSpy.mockRestore();
      }
    });
  });

  describe('bulk-set-status', () => {
    test('fans out N parallel PATCH requests and aggregates success', async () => {
      vi.mocked(patch).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'bulk-set-status', 'in_review', '1', '2', '3'], { from: 'user' });
      const result = output.getJson();

      expect(patch).toHaveBeenCalledTimes(3);
      expect(patch).toHaveBeenCalledWith(expect.stringContaining('/api/tasks/1/status'), { status: 'in_review' });
      expect(patch).toHaveBeenCalledWith(expect.stringContaining('/api/tasks/2/status'), { status: 'in_review' });
      expect(patch).toHaveBeenCalledWith(expect.stringContaining('/api/tasks/3/status'), { status: 'in_review' });
      expect(result).toEqual({ success: true, status: 'In Review', succeeded: [1, 2, 3], failed: [] });
    });

    test('done forwards --skip-hook (hookMode skip) to every task', async () => {
      vi.mocked(patch).mockResolvedValue({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'bulk-set-status', 'done', '5', '6', '--skip-hook'], { from: 'user' });
      output.getJson();
      expect(patch).toHaveBeenCalledWith(expect.stringContaining('/api/tasks/5/status'), {
        status: 'done',
        hookMode: 'skip',
      });
      expect(patch).toHaveBeenCalledWith(expect.stringContaining('/api/tasks/6/status'), {
        status: 'done',
        hookMode: 'skip',
      });
    });

    test('aggregates per-task failures without rejecting the whole batch', async () => {
      vi.mocked(patch)
        .mockResolvedValueOnce({ success: true })
        .mockResolvedValueOnce({ success: false, error: 'not found' })
        .mockResolvedValueOnce({ success: true });
      const output = captureOutput();
      await createProgram().parseAsync(['task', 'bulk-set-status', 'done', '1', '2', '3'], { from: 'user' });
      const result = output.getJson();
      expect(result).toEqual({
        success: false,
        status: 'Done',
        succeeded: [1, 3],
        failed: [{ taskNumber: 2, error: 'not found' }],
      });
    });

    test('rejects --skip-hook + --hook-command together', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await createProgram().parseAsync(
          ['task', 'bulk-set-status', 'done', '1', '2', '--skip-hook', '--hook-command', 'x'],
          { from: 'user' },
        );
        expect(exitSpy).toHaveBeenCalledWith(1);
      } finally {
        exitSpy.mockRestore();
        errSpy.mockRestore();
      }
    });

    test('rejects non-integer task numbers', async () => {
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await createProgram().parseAsync(['task', 'bulk-set-status', 'done', '1', 'abc'], { from: 'user' });
        expect(exitSpy).toHaveBeenCalledWith(1);
      } finally {
        exitSpy.mockRestore();
        errSpy.mockRestore();
      }
    });
  });

  test('set-name calls PATCH /api/tasks/:number/name', async () => {
    vi.mocked(patch).mockResolvedValue({ success: true });
    const output = captureOutput();
    await createProgram().parseAsync(['task', 'set-name', '1', 'New', 'name'], { from: 'user' });
    const result = output.getJson();
    expect(patch).toHaveBeenCalledWith(`/api/tasks/1/name?project=${encodeURIComponent(PROJECT)}`, {
      name: 'New name',
    });
    expect(result.success).toBe(true);
  });

  test('trash calls DELETE /api/tasks/:number', async () => {
    vi.mocked(del).mockResolvedValue({ success: true });
    const output = captureOutput();
    await createProgram().parseAsync(['task', 'trash', '1'], { from: 'user' });
    const result = output.getJson();
    expect(del).toHaveBeenCalledWith(`/api/tasks/1?project=${encodeURIComponent(PROJECT)}`);
    expect(result.success).toBe(true);
  });
});
