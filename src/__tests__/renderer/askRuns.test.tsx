import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Terminal } from '@xterm/headless';

import { installCliAskListener } from '../../services/cliAskListener';
import { listenForDecisions } from '../../services/decisions';
import { askRunTerminal, STOP_GRACE_MS as STOP_GRACE } from '../../services/askRun';
import { AskRunStrip, STRIP_SUCCESS_MS } from '../../components/waiting/AskView';
import { WaitingCards } from '../../components/waiting/WaitingCards';
import { ChatView } from '../../components/chat/ChatView';
import { OuijitTerminal } from '../../components/terminal/terminalReact';
import { RUNNER_SUCCESS_MS } from '../../components/terminal/terminalActions';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { DEFAULT_DISPLAY_STATE, useTerminalStore } from '../../stores/terminalStore';
import { useChatStore } from '../../stores/chatStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useWaitingStore } from '../../stores/waitingStore';
import { NO_CAPABILITIES, type AskNode, type ChatSessionInfo } from '../../chat/model';
import type { AskRun, CliAskOp, Decision } from '../../types';

vi.mock('electron-log/renderer', () => ({
  default: { scope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) },
}));

// xterm cannot render under jsdom. The fake keeps a headless xterm for what a
// runner printed, and stands in for the PTY's IPC: `emit` is output arriving,
// `exit` the PTY ending, as `bind` would hear them, and disposing kills its PTY
// as the real one does.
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
      if (this.ptyId !== 'pending') window.api.pty.kill(this.ptyId);
    }
    activatePanel = vi.fn();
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
    closePanel(id: string) {
      this.panels = this.panels.filter((p) => p.id !== id);
      (this.runnerChildren.get(id) as FakeTerminal | undefined)?.dispose();
      this.runnerChildren.delete(id);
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

interface FakeCard {
  panels: Array<Record<string, unknown> & { id: string }>;
  runnerChildren: Map<string, unknown>;
  activatePanel: ReturnType<typeof vi.fn>;
}

const done = (exitCode: number) => `\x1b]133;D;${exitCode}\x07`;

/** A card for `ptyId`, registered and shown as the window would have it. */
function cardFor(ptyId: string, display: Partial<typeof DEFAULT_DISPLAY_STATE> = {}): FakeCard {
  const card = new OuijitTerminal({ projectPath: '/code/alpha', worktreePath: '/wt/T-14', label: 'Rate limit login' });
  card.ptyId = ptyId;
  terminalInstances.set(ptyId, card);
  useTerminalStore.setState((s) => ({
    displayStates: {
      ...s.displayStates,
      [ptyId]: {
        ...DEFAULT_DISPLAY_STATE,
        ptyId,
        projectPath: '/code/alpha',
        statusSince: 0,
        lastViewedAt: 0,
        ...display,
      },
    },
  }));
  return card as unknown as FakeCard;
}

/** The main process handing the window approved asks, and what the window answers and reports back. */
function approvedAsks() {
  let send: (op: CliAskOp) => void = () => {};
  vi.mocked(window.api.cliAsks.onOp).mockImplementation((cb) => {
    send = cb;
    return () => {};
  });
  const stop = installCliAskListener();
  let requestId = 0;
  const reply = (id: number) => vi.mocked(window.api.cliAsks.respond).mock.calls.find(([r]) => r === id)?.[1];
  const ended = (askId: string) => vi.mocked(window.api.cliAsks.ended).mock.calls.find(([a]) => a === askId)?.[1];
  const run = async (from: string, askId: string, ask: Partial<AskRun> & { command: string }, privately = false) => {
    const id = ++requestId;
    await act(async () => {
      send({ requestId: id, askId, fromPtyId: from, ask: { cwd: '/wt/T-14', wait: true, ...ask }, privately });
      await waitFor(() => expect(reply(id)).toBeDefined());
    });
    return reply(id);
  };
  return { run, ended, stop };
}

/** Asks as the main process holds them, until it says they are decided. */
function heldAsks(decisions: Decision[]) {
  let push: (decisions: Decision[]) => void = () => {};
  vi.mocked(window.api.decisions.onChange).mockImplementation((listener) => {
    push = listener;
    return () => {};
  });
  vi.mocked(window.api.decisions.list).mockResolvedValueOnce(decisions);
  const stop = listenForDecisions();
  return { decided: () => act(() => push([])), stop };
}

const runnerOf = (from: string, askId: string) => askRunTerminal(from, askId) as unknown as FakeRunner;
const emit = (runner: FakeRunner, data: string) => act(() => runner.emit(data));

let cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.mocked(window.api.pty.spawn).mockReset();
  vi.mocked(window.api.pty.kill).mockClear();
  vi.mocked(window.api.cliAsks.respond).mockClear();
  vi.mocked(window.api.cliAsks.ended).mockClear();
  vi.mocked(window.api.decisions.decide).mockClear();
  useTerminalStore.setState({ displayStates: {} });
  useWaitingStore.setState({ items: [], shownOn: {} });
  useHomeChatStore.setState({ following: {} });
});

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  vi.useRealTimers();
});

describe('an approved ask on a terminal', () => {
  test('runs in a strip over the card with no tab, goes on its own once it went well, and stays until closed when it failed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const card = cardFor('pty-agent');
    vi.mocked(window.api.pty.spawn)
      .mockResolvedValueOnce({ success: true, ptyId: 'pty-sign' })
      .mockResolvedValueOnce({ success: true, ptyId: 'pty-token' })
      .mockResolvedValueOnce({ success: false, error: 'spawn refused' });
    const { run, ended, stop } = approvedAsks();
    cleanups.push(stop);
    render(<AskRunStrip ptyId="pty-agent" />);

    expect(
      await run('pty-agent', 'ask-sign', { command: './scripts/sign.sh', runCommand: '/data/ask-runs/1/sign.sh' }),
    ).toEqual({ ok: true, started: 'running' });
    expect(window.api.pty.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        command: '/data/ask-runs/1/sign.sh',
        cwd: '/wt/T-14',
        isRunner: true,
        parentPtyId: 'pty-agent',
        askId: 'ask-sign',
        env: expect.objectContaining({ PAGER: 'cat', GH_PAGER: 'cat', GIT_PAGER: 'cat' }),
      }),
    );
    expect(card.panels).toEqual([]);
    const sign = runnerOf('pty-agent', 'ask-sign');
    emit(sign, 'signing Frameworks\r\nsigning Helpers\r\n');
    await screen.findByText(/Running \.\/scripts\/sign\.sh/);
    await waitFor(() => expect(screen.getByText(/signing Helpers/)).toBeTruthy());

    // It ends with its first command: the record hears, its shell goes, and the strip says so, then goes itself.
    emit(sign, `verified\r\n${done(0)}`);
    await waitFor(() =>
      expect(ended('ask-sign')).toEqual({ exitCode: 0, output: expect.stringContaining('verified') }),
    );
    expect(window.api.pty.kill).toHaveBeenCalledWith('pty-sign');
    expect(await screen.findByText(/exit 0/)).toBeTruthy();
    act(() => vi.advanceTimersByTime(STRIP_SUCCESS_MS));
    await waitFor(() => expect(screen.queryByText(/sign\.sh/)).toBeNull());

    // Run privately and failing, the agent gets nothing it printed; the user keeps it open until they close it.
    await run('pty-agent', 'ask-token', { command: 'gh auth token' }, true);
    emit(runnerOf('pty-agent', 'ask-token'), `token expired\r\n${done(1)}`);
    await waitFor(() => expect(ended('ask-token')).toEqual({ exitCode: 1, output: '' }));
    expect(window.api.pty.kill).toHaveBeenCalledWith('pty-token');
    await screen.findByText(/Failed · exit 1/);
    act(() => vi.advanceTimersByTime(STRIP_SUCCESS_MS * 2));
    expect(screen.getByText(/token expired/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide output' }));
    expect(screen.queryByText(/token expired/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show output' }));
    expect(screen.getByText(/token expired/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/gh auth token/)).toBeNull();

    expect(await run('pty-agent', 'ask-gone', { command: 'make' })).toEqual({
      ok: false,
      error: 'The run did not start',
    });
  });

  test('moves into a tab on the same run, or stops, from its strip, and either way its end reaches the record', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const card = cardFor('pty-agent');
    vi.mocked(window.api.pty.spawn)
      .mockResolvedValueOnce({ success: true, ptyId: 'pty-dev' })
      .mockResolvedValueOnce({ success: true, ptyId: 'pty-watch' })
      .mockResolvedValueOnce({ success: true, ptyId: 'pty-serve' });
    const { run, ended, stop } = approvedAsks();
    cleanups.push(stop);
    render(<AskRunStrip ptyId="pty-agent" />);

    await run('pty-agent', 'ask-dev', { command: 'npm run dev' });
    const dev = runnerOf('pty-agent', 'ask-dev');
    emit(dev, 'ready in 412 ms\r\n');
    fireEvent.click(await screen.findByRole('button', { name: 'Open in tab' }));
    const [tab] = card.panels;
    expect(tab).toMatchObject({ kind: 'runner', scriptName: 'npm run dev', status: 'running' });
    expect(card.runnerChildren.get(tab.id)).toBe(dev);
    expect(window.api.pty.spawn).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('npm run dev is still running, in a tab')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(card.activatePanel).toHaveBeenCalledWith(tab.id);
    emit(dev, done(0));
    await waitFor(() => expect(ended('ask-dev')).toMatchObject({ exitCode: 0 }));
    expect(card.panels[0]).toMatchObject({ status: 'success', exitCode: 0 });
    expect(window.api.pty.kill).not.toHaveBeenCalledWith('pty-dev');
    await waitFor(() => expect(screen.queryByText(/npm run dev/)).toBeNull());
    // In a tab it ends as any runner there does: having gone well, the tab goes, and its shell with it.
    act(() => vi.advanceTimersByTime(RUNNER_SUCCESS_MS));
    expect(card.panels).toEqual([]);
    expect(window.api.pty.kill).toHaveBeenCalledWith('pty-dev');

    // Stopped, it is interrupted as Ctrl-C would, and its PTY ended only if that does not end it.
    await run('pty-agent', 'ask-watch', { command: 'npm run watch' });
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(window.api.pty.write).toHaveBeenCalledWith('pty-watch', '\x03');
    emit(runnerOf('pty-agent', 'ask-watch'), `^C\r\n${done(130)}`);
    await waitFor(() => expect(ended('ask-watch')).toMatchObject({ exitCode: 130 }));
    act(() => vi.advanceTimersByTime(STOP_GRACE));
    expect(vi.mocked(window.api.pty.kill).mock.calls.filter(([id]) => id === 'pty-watch')).toHaveLength(1);
    expect(await screen.findByText(/Stopped · exit 130/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    await run('pty-agent', 'ask-serve', { command: 'npm run serve' });
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    act(() => vi.advanceTimersByTime(STOP_GRACE));
    expect(window.api.pty.kill).toHaveBeenCalledWith('pty-serve');
    act(() => runnerOf('pty-agent', 'ask-serve').exit(143));
    await waitFor(() => expect(ended('ask-serve')).toMatchObject({ exitCode: 143 }));
    expect(await screen.findByText(/Stopped · exit 143/)).toBeTruthy();
  });
});

const CHAT: ChatSessionInfo = {
  id: 'pty-chat',
  role: 'card',
  label: 'Rate limit login',
  agent: 'claude',
  agentSessionId: 'abc',
  projectPath: '/code/alpha',
  cwd: '/wt/T-14',
  worktreePath: '/wt/T-14',
  sandbox: { provider: 'nono', settings: '/code/alpha' },
  taskId: 14,
  status: 'idle',
  capabilities: NO_CAPABILITIES,
  models: [],
  modes: [],
  efforts: [],
} as unknown as ChatSessionInfo;

/** The chat's transcript with its ask as the main process last put it there. */
function transcriptWith(ask: Partial<AskNode>) {
  const node: AskNode = {
    kind: 'ask',
    id: 'ask-d-sign',
    parentId: null,
    createdAt: 2,
    askId: 'd-sign',
    command: 'sh scripts/sign.sh',
    message: 'Signing needs the keychain',
    state: 'pending',
    ...ask,
  };
  act(() =>
    useChatStore.getState().adopt({
      info: CHAT,
      nodes: [
        {
          kind: 'user_message',
          id: 'u1',
          parentId: null,
          createdAt: 1,
          text: 'Sign the build.',
          attachments: [],
          delivery: 'prompt',
        },
        node,
      ],
      seq: 2,
    }),
  );
}

describe("a chat's own ask", () => {
  test('is a card in its transcript while it waits, runs there with its last lines, and settles to a line that outlives the run', async () => {
    cardFor('pty-chat', { surface: 'chat', taskId: 14 });
    vi.mocked(window.api.pty.spawn).mockResolvedValueOnce({ success: true, ptyId: 'pty-sign' });
    const asks = approvedAsks();
    const held = heldAsks([
      {
        id: 'd-sign',
        from: 'pty-chat',
        at: 2,
        kind: 'ask',
        message: 'Signing needs the keychain',
        ask: { command: 'sh scripts/sign.sh', cwd: '/wt/T-14' },
      },
    ]);
    cleanups.push(asks.stop, held.stop);
    transcriptWith({});
    render(<ChatView cardId="pty-chat" />);

    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-chat-decision]');
      if (!found) throw new Error('no card yet');
      return found;
    });
    expect(card.textContent).toContain('Signing needs the keychain');
    fireEvent.click(within(card).getByRole('button', { name: 'Run' }));
    expect(window.api.decisions.decide).toHaveBeenCalledWith('d-sign', { kind: 'run', privately: false });

    held.decided();
    transcriptWith({ state: 'running', startedAt: Date.now() });
    await asks.run('pty-chat', 'd-sign', { command: 'sh scripts/sign.sh' });
    const sign = runnerOf('pty-chat', 'd-sign');
    emit(sign, 'Signing Helpers/Ouijit Helper (GPU).app\r\n');
    expect(await screen.findByText(/Running sh scripts\/sign\.sh/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Ouijit Helper \(GPU\)/)).toBeTruthy());
    expect(document.querySelector('[data-chat-decision]')).toBeNull();

    emit(sign, `out/Ouijit.app: accepted\r\n${done(0)}`);
    await waitFor(() => expect(asks.ended('d-sign')).toMatchObject({ exitCode: 0 }));
    expect(window.api.pty.kill).toHaveBeenCalledWith('pty-sign');
    transcriptWith({
      state: 'exited',
      exitCode: 0,
      startedAt: 1_000,
      endedAt: 15_000,
      output: 'out/Ouijit.app: accepted',
    });
    const line = await screen.findByRole('button', { name: /Ran sh scripts\/sign\.sh.*exit 0 · 14s/ });
    fireEvent.click(line);
    expect(screen.getByText('out/Ouijit.app: accepted')).toBeTruthy();

    // Reloaded, with no run or record behind it, the transcript reads the same.
    terminalInstances.delete('pty-chat');
    useTerminalStore.setState({ displayStates: {} });
    transcriptWith({
      state: 'exited',
      exitCode: 0,
      startedAt: 1_000,
      endedAt: 15_000,
      output: 'out/Ouijit.app: accepted',
    });
    expect(screen.getByRole('button', { name: /Ran sh scripts\/sign\.sh.*exit 0 · 14s/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });
});

describe('an ask from work a chat follows', () => {
  test("waits and runs in the follower's footer, and leaves it once settled", async () => {
    cardFor('pty-agent', { taskId: 14 });
    useHomeChatStore.setState({ following: { 'home-1': [{ projectPath: '/code/alpha', taskNumber: 14 }] } });
    vi.mocked(window.api.pty.spawn).mockResolvedValueOnce({ success: true, ptyId: 'pty-push' });
    const asks = approvedAsks();
    const held = heldAsks([
      { id: 'd-push', from: 'pty-agent', at: 1, kind: 'ask', ask: { command: 'git push', cwd: '/wt/T-14' } },
    ]);
    cleanups.push(asks.stop, held.stop);
    render(<WaitingCards at="home-1" />);

    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-chat-decision]');
      if (!found) throw new Error('no card yet');
      return found;
    });
    expect(card.textContent).toContain('git push');
    fireEvent.click(within(card).getByRole('button', { name: 'Run' }));
    held.decided();
    await asks.run('pty-agent', 'd-push', { command: 'git push' });
    const push = runnerOf('pty-agent', 'd-push');
    emit(push, 'Writing objects: 100%\r\n');
    expect(await screen.findByText(/Running git push/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Writing objects/)).toBeTruthy());

    emit(push, done(0));
    await waitFor(() => expect(asks.ended('d-push')).toMatchObject({ exitCode: 0 }));
    await waitFor(() => expect(screen.queryByText(/git push/)).toBeNull());
  });
});
