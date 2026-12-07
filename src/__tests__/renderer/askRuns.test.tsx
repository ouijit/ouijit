import { describe, test, expect, beforeEach, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { Terminal } from '@xterm/headless';

import { installCliAskListener } from '../../services/cliAskListener';
import { askRunTerminal, openAskRunInTab, stopAskRun } from '../../services/askRun';
import { OuijitTerminal } from '../../components/terminal/terminalReact';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { DEFAULT_DISPLAY_STATE, useTerminalStore } from '../../stores/terminalStore';
import type { AskRun, CliAskOp } from '../../types';

vi.mock('electron-log/renderer', () => ({
  default: { scope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) },
}));

// xterm cannot render under jsdom. The fake keeps a headless xterm for what a
// runner printed, and stands in for the PTY's IPC: `emit` is output arriving,
// `exit` the PTY ending, as `bind` would hear them.
vi.mock('../../components/terminal/terminalReact', async () => {
  const { Terminal: Headless } = await import('@xterm/headless');
  const { terminalInstances: registry } = await import('../../components/terminal/terminalRegistry');
  const { useTerminalStore: store } = await import('../../stores/terminalStore');
  class FakeTerminal {
    ptyId = 'pending';
    projectPath: string;
    worktreePath?: string;
    panels: Array<Record<string, unknown> & { id: string }> = [];
    runnerChildren = new Map<string, unknown>();
    runnerSpawning = new Set<string>();
    askRuns = new Map<string, unknown>();
    xterm = new Headless({ cols: 60, rows: 10, allowProposedApi: true });
    private handlers: { onData?: (data: string) => void; onExit?: (code: number) => void } = {};
    private readonly onDispose?: () => void;
    constructor(opts: { projectPath: string; worktreePath?: string; onDispose?: () => void }) {
      this.projectPath = opts.projectPath;
      this.worktreePath = opts.worktreePath;
      this.onDispose = opts.onDispose;
    }
    openTerminal() {}
    bind(ptyId: string, handlers: FakeTerminal['handlers']) {
      this.ptyId = ptyId;
      this.handlers = handlers;
      registry.set(ptyId, this as never);
    }
    emit(data: string) {
      this.xterm.write(data);
      this.handlers.onData?.(data);
    }
    exit(code: number) {
      this.handlers.onExit?.(code);
    }
    dispose() {
      this.onDispose?.();
    }
    pushDisplayState(patch: Record<string, unknown>) {
      store.getState().updateDisplay(this.ptyId, patch);
    }
    addRunnerPanel(script: { name: string; command: string } & Record<string, unknown>) {
      const id = `panel-${this.panels.length}`;
      const { name, command, ...rest } = script;
      this.panels.push({ id, kind: 'runner', scriptName: name, scriptCommand: command, ...rest, status: 'idle' });
      return id;
    }
    updatePanel(id: string, patch: Record<string, unknown>) {
      Object.assign(this.panels.find((p) => p.id === id) ?? {}, patch);
    }
    setRunnerChild(id: string, child: unknown) {
      this.runnerChildren.set(id, child);
    }
  }
  return { OuijitTerminal: FakeTerminal, resolveTerminalLabel: () => 'Shell' };
});

interface FakeRunner {
  ptyId: string;
  xterm: Terminal;
  emit(data: string): void;
  exit(code: number): void;
}

const done = (exitCode: number) => `\x1b]133;D;${exitCode}\x07`;

let card: OuijitTerminal;

/** The main process handing the window an approved ask, and what the window answers and reports back. */
function approvedAsks() {
  let send: (op: CliAskOp) => void = () => {};
  vi.mocked(window.api.cliAsks.onOp).mockImplementation((cb) => {
    send = cb;
    return () => {};
  });
  installCliAskListener();
  let requestId = 0;
  const reply = (id: number) => vi.mocked(window.api.cliAsks.respond).mock.calls.find(([r]) => r === id)?.[1];
  const ended = (askId: string) => vi.mocked(window.api.cliAsks.ended).mock.calls.find(([a]) => a === askId)?.[1];
  const run = async (askId: string, ask: Partial<AskRun> & { command: string }, privately = false) => {
    const id = ++requestId;
    send({ requestId: id, askId, fromPtyId: 'pty-agent', ask: { cwd: '/wt/T-14', wait: true, ...ask }, privately });
    await waitFor(() => expect(reply(id)).toBeDefined());
    return reply(id);
  };
  return { run, ended };
}

const askRuns = () => useTerminalStore.getState().displayStates['pty-agent'].askRuns;
const runnerOf = (askId: string) => askRunTerminal('pty-agent', askId) as unknown as FakeRunner;

beforeEach(() => {
  vi.mocked(window.api.pty.spawn).mockReset();
  vi.mocked(window.api.pty.kill).mockClear();
  vi.mocked(window.api.cliAsks.respond).mockClear();
  vi.mocked(window.api.cliAsks.ended).mockClear();
  card = new OuijitTerminal({ projectPath: '/code/alpha', worktreePath: '/wt/T-14', label: 'Rate limit login' });
  card.ptyId = 'pty-agent';
  terminalInstances.set('pty-agent', card);
  useTerminalStore.setState({
    displayStates: {
      'pty-agent': {
        ...DEFAULT_DISPLAY_STATE,
        ptyId: 'pty-agent',
        projectPath: '/code/alpha',
        statusSince: 0,
        lastViewedAt: 0,
      },
    },
  });
});

describe('an approved ask', () => {
  test('runs beside its card with no tab, moves into a tab on the same run, and its end reaches the record either way', async () => {
    vi.mocked(window.api.pty.spawn)
      .mockResolvedValueOnce({ success: true, ptyId: 'pty-sign' })
      .mockResolvedValueOnce({ success: true, ptyId: 'pty-lint' })
      .mockResolvedValueOnce({ success: false, error: 'spawn refused' });
    const { run, ended } = approvedAsks();

    expect(
      await run('ask-sign', { command: './scripts/sign.sh --all', runCommand: '/data/ask-runs/1/sign.sh --all' }),
    ).toEqual({ ok: true, started: 'running' });
    expect(window.api.pty.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        command: '/data/ask-runs/1/sign.sh --all',
        cwd: '/wt/T-14',
        isRunner: true,
        parentPtyId: 'pty-agent',
        askId: 'ask-sign',
        sandbox: 'none',
        env: expect.objectContaining({ PAGER: 'cat', GH_PAGER: 'cat', GIT_PAGER: 'cat' }),
      }),
    );
    expect(card.panels).toEqual([]);
    expect(askRuns()).toEqual([
      expect.objectContaining({
        askId: 'ask-sign',
        name: './scripts/sign.sh --all',
        status: 'running',
        private: false,
      }),
    ]);

    // Opened in a tab mid-run, the tab holds the same runner: nothing respawns, and the strip lets it go.
    const sign = runnerOf('ask-sign');
    sign.emit('signing 3 binaries\r\n');
    const tab = openAskRunInTab('pty-agent', 'ask-sign')!;
    expect(card.panels).toEqual([expect.objectContaining({ id: tab, kind: 'runner', status: 'running' })]);
    expect(card.runnerChildren.get(tab)).toBe(sign);
    expect(window.api.pty.spawn).toHaveBeenCalledTimes(1);
    expect(askRuns()).toEqual([]);
    sign.emit(`signed\r\n${done(0)}`);
    await waitFor(() =>
      expect(ended('ask-sign')).toEqual({ exitCode: 0, output: expect.stringContaining('signing 3 binaries') }),
    );
    expect(card.panels[0]).toMatchObject({ status: 'success', exitCode: 0 });

    // Stopped, it ends however its PTY exits, and a private run reports nothing it printed.
    expect(await run('ask-lint', { command: 'npm run lint' }, true)).toEqual({ ok: true, started: 'running' });
    const lint = runnerOf('ask-lint');
    lint.emit('token: s3cret\r\n');
    stopAskRun('pty-agent', 'ask-lint');
    expect(window.api.pty.kill).toHaveBeenCalledWith('pty-lint');
    lint.exit(143);
    await waitFor(() => expect(ended('ask-lint')).toEqual({ exitCode: 143, output: '' }));
    expect(askRuns()).toEqual([expect.objectContaining({ askId: 'ask-lint', status: 'error', exitCode: 143 })]);

    expect(await run('ask-gone', { command: 'make' })).toEqual({ ok: false, error: 'The run did not start' });
    expect(card.panels).toHaveLength(1);
  });
});
