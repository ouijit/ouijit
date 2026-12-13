import { describe, test, expect, vi, beforeEach } from 'vitest';
import { Readable } from 'node:stream';
import { Command } from 'commander';
import { registerHookCommands } from '../../../cli/commands/hook';

import { get, put, del } from '../../../cli/api';

vi.mock('../../../cli/api', () => ({
  get: vi.fn(),
  put: vi.fn(),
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
  registerHookCommands(program, async () => PROJECT);
  return program;
}

describe('hook commands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('list calls GET /api/hooks', async () => {
    vi.mocked(get).mockResolvedValue({});
    const output = captureOutput();
    await createProgram().parseAsync(['hook', 'list'], { from: 'user' });
    const result = output.getJson();
    expect(get).toHaveBeenCalledWith(`/api/hooks?project=${encodeURIComponent(PROJECT)}`);
    expect(result).toEqual({});
  });

  test('set calls PUT /api/hooks/:type', async () => {
    vi.mocked(put).mockResolvedValue({ success: true });
    const output = captureOutput();
    await createProgram().parseAsync(['hook', 'set', 'review', '--name', 'Review', '--command', 'echo reviewed'], {
      from: 'user',
    });
    const result = output.getJson();
    expect(put).toHaveBeenCalledWith(`/api/hooks/review?project=${encodeURIComponent(PROJECT)}`, {
      name: 'Review',
      command: 'echo reviewed',
    });
    expect(result.success).toBe(true);
  });

  test('set accepts --restart-if-running for the run hook', async () => {
    vi.mocked(put).mockResolvedValue({ success: true });
    const output = captureOutput();
    await createProgram().parseAsync(
      ['hook', 'set', 'run', '--name', 'Dev', '--command', 'npm run dev', '--restart-if-running'],
      { from: 'user' },
    );
    output.getJson();
    expect(put).toHaveBeenCalledWith(`/api/hooks/run?project=${encodeURIComponent(PROJECT)}`, {
      name: 'Dev',
      command: 'npm run dev',
      restartIfRunning: true,
    });
  });

  test('set rejects --restart-if-running for non-run hooks', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await expect(
      createProgram().parseAsync(
        ['hook', 'set', 'start', '--name', 'Setup', '--command', 'npm install', '--restart-if-running'],
        { from: 'user' },
      ),
    ).rejects.toThrow('exit');
    expect(put).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('only valid for the run hook'));
    exit.mockRestore();
    stderr.mockRestore();
  });

  test('set --sandbox names where a lifecycle hook runs, and is refused for a run hook or an unknown backend', async () => {
    vi.mocked(put).mockResolvedValue({ success: true });
    const set = async (...args: string[]) => {
      const output = captureOutput();
      await createProgram().parseAsync(['hook', 'set', ...args, '--name', 'Agent', '--command', 'claude'], {
        from: 'user',
      });
      output.getJson();
      return vi.mocked(put).mock.lastCall?.[1];
    };

    expect(await set('continue', '--sandbox', 'custom')).toEqual({
      name: 'Agent',
      command: 'claude',
      sandbox: 'custom',
    });
    expect(await set('continue', '--sandbox', 'host')).toEqual({ name: 'Agent', command: 'claude', sandbox: 'none' });
    expect(await set('run', '--sandbox', 'host')).toEqual({ name: 'Agent', command: 'claude', sandbox: 'none' });

    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.mocked(put).mockClear();
    await expect(set('run', '--sandbox', 'nono')).rejects.toThrow('exit');
    expect(stderr).toHaveBeenLastCalledWith(
      expect.stringContaining('only valid for the start, continue, review, done'),
    );
    await expect(set('start', '--sandbox', 'vm')).rejects.toThrow('exit');
    expect(stderr).toHaveBeenLastCalledWith(expect.stringContaining('host|nono|custom'));
    expect(put).not.toHaveBeenCalled();
    exit.mockRestore();
    stderr.mockRestore();
  });

  test('--chat addresses the chat hooks: a script, a message from stdin and a sandbox, and neither --name nor a chat-only flag on a terminal hook', async () => {
    vi.mocked(put).mockResolvedValue({ script: 'npm test', message: 'Check the diff' });
    vi.mocked(get).mockResolvedValue({ review: { script: 'npm test', message: 'Check the diff' } });
    vi.mocked(del).mockResolvedValue({ success: true });
    const q = `?project=${encodeURIComponent(PROJECT)}`;
    const run = async (...args: string[]) => {
      const output = captureOutput();
      await createProgram().parseAsync(['hook', ...args], { from: 'user' });
      return output.getJson();
    };

    const piped = vi
      .spyOn(process, 'stdin', 'get')
      .mockReturnValue(Readable.from(['Check the diff']) as unknown as typeof process.stdin);
    await run('set', 'review', '--chat', '--script', 'npm test', '--message', '-');
    piped.mockRestore();
    expect(put).toHaveBeenLastCalledWith(`/api/chat-hooks/review${q}`, {
      script: 'npm test',
      message: 'Check the diff',
    });
    expect(await run('get', 'review', '--chat')).toEqual({ script: 'npm test', message: 'Check the diff' });
    expect(get).toHaveBeenLastCalledWith(`/api/chat-hooks${q}`);
    await run('set', 'start', '--chat', '--sandbox', 'nono');
    expect(put).toHaveBeenLastCalledWith(`/api/chat-hooks/start${q}`, { sandbox: 'nono' });
    await run('set', 'start', '--chat', '--sandbox', 'default');
    expect(put).toHaveBeenLastCalledWith(`/api/chat-hooks/start${q}`, { sandbox: 'default' });
    await run('delete', 'review', '--chat');
    expect(del).toHaveBeenLastCalledWith(`/api/chat-hooks/review${q}`);

    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.mocked(put).mockClear();
    for (const [args, said] of [
      [['set', 'run', '--chat', '--script', 'x'], 'start, continue, review, done'],
      [['set', 'review', '--chat'], 'Give --script, --message, --sandbox, or any of them'],
      [['set', 'review', '--chat', '--sandbox', 'docker'], 'Invalid --sandbox'],
      [
        ['set', 'review', '--chat', '--name', 'R', '--script', 'x'],
        'A chat hook takes --script, --message and --sandbox',
      ],
      [['set', 'review', '--name', 'R', '--command', 'x', '--message', 'y'], 'add --chat'],
      [['set', 'review', '--name', 'R'], 'Give --name and --command'],
    ] as const) {
      await expect(createProgram().parseAsync(['hook', ...args], { from: 'user' })).rejects.toThrow('exit');
      expect(stderr).toHaveBeenLastCalledWith(expect.stringContaining(said));
    }
    expect(put).not.toHaveBeenCalled();
    exit.mockRestore();
    stderr.mockRestore();
  });

  test('get retrieves a hook by type from hooks object', async () => {
    vi.mocked(get).mockResolvedValue({ start: { name: 'Start', command: 'echo start' } });
    const output = captureOutput();
    await createProgram().parseAsync(['hook', 'get', 'start'], { from: 'user' });
    const result = output.getJson();
    expect(result.name).toBe('Start');
  });

  test('delete calls DELETE /api/hooks/:type', async () => {
    vi.mocked(del).mockResolvedValue({ success: true });
    const output = captureOutput();
    await createProgram().parseAsync(['hook', 'delete', 'done'], { from: 'user' });
    const result = output.getJson();
    expect(del).toHaveBeenCalledWith(`/api/hooks/done?project=${encodeURIComponent(PROJECT)}`);
    expect(result.success).toBe(true);
  });
});
