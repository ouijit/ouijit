import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Terminal } from '@xterm/headless';

import { installCliAskListener } from '../../services/cliAskListener';
import { listenForDecisions } from '../../services/decisions';
import { ASK_TAB_AFTER_MS, askRunTerminal, STOP_GRACE_MS as STOP_GRACE } from '../../services/askRun';
import { AskRunStrip, SHOW_RUNNING_AFTER_MS, STRIP_SUCCESS_MS } from '../../components/waiting/AskView';
import { ChatView } from '../../components/chat/ChatView';
import { ChatTurns } from '../../components/chat/ChatTurns';
import { OuijitTerminal } from '../../components/terminal/terminalReact';
import { RUNNER_SUCCESS_MS } from '../../components/terminal/terminalActions';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { DEFAULT_DISPLAY_STATE, useTerminalStore } from '../../stores/terminalStore';
import { useChatStore } from '../../stores/chatStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useWaitingStore } from '../../stores/waitingStore';
import { NO_CAPABILITIES, type AskNode, type ChatNode, type ChatSessionInfo } from '../../chat/model';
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
  const { terminalInstances: registry, endRunner } = await import('../../components/terminal/terminalRegistry');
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
    activatePanel = vi.fn();
    pushDisplayState(patch: Record<string, unknown>) {
      store.getState().updateDisplay(this.ptyId, patch);
    }
    addRunnerPanel(script: { name: string; command: string } & Record<string, unknown>, activate: boolean) {
      const id = `panel-${this.panels.length}`;
      const { name, command, ...rest } = script;
      this.panels.push({
        id,
        kind: 'runner',
        scriptName: name,
        scriptCommand: command,
        ...rest,
        activate,
        status: 'idle',
      });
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
      const child = this.runnerChildren.get(id) as FakeTerminal | undefined;
      if (child) endRunner(child as never);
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

/** Each thing the first ask line in `root` has said, in order, as the window drew it. */
function phrasesOf(root: HTMLElement): () => string[] {
  const seen: string[] = [];
  const note = () => {
    const phrase = (root.matches('button') ? root : root.querySelector('button'))?.querySelector('span')?.textContent;
    if (phrase && phrase !== seen.at(-1)) seen.push(phrase);
  };
  note();
  const observer = new MutationObserver(note);
  observer.observe(root, { subtree: true, childList: true, characterData: true });
  return () => {
    observer.disconnect();
    note();
    return seen;
  };
}

let cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.mocked(window.api.pty.spawn).mockReset();
  vi.mocked(window.api.sessions.end).mockClear();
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
  test('is one line over the card: a quick run goes from asked to ran in one change, a failure opens itself, and only a success goes on its own', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const card = cardFor('pty-agent');
    vi.mocked(window.api.pty.spawn)
      .mockResolvedValueOnce({ success: true, ptyId: 'pty-sign' })
      .mockResolvedValueOnce({ success: true, ptyId: 'pty-token' })
      .mockResolvedValueOnce({ success: false, error: 'spawn refused' });
    const { run, ended, stop } = approvedAsks();
    cleanups.push(stop);
    const { container } = render(<AskRunStrip ptyId="pty-agent" />);
    const phrases = phrasesOf(container);

    expect(
      await run('pty-agent', 'ask-sign', {
        command: './scripts/sign.sh',
        scriptName: 'sign',
        runCommand: '/data/ask-runs/1/sign.sh',
      }),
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
    emit(sign, `signing Frameworks\r\nverified\r\n${done(0)}`);
    await waitFor(() =>
      expect(ended('ask-sign')).toEqual({ exitCode: 0, output: expect.stringContaining('verified') }),
    );
    expect(window.api.sessions.end).toHaveBeenCalledWith('pty-sign');
    const line = await screen.findByRole('button', { name: /^Ran sign/ });
    expect(phrases()).toEqual(['Asked to run sign', 'Ran sign']);
    expect(line.textContent).not.toMatch(/exit/);
    fireEvent.click(line);
    expect(screen.getByText(/verified/)).toBeTruthy();
    expect(screen.getByText('exit 0')).toBeTruthy();
    act(() => vi.advanceTimersByTime(STRIP_SUCCESS_MS));
    await waitFor(() => expect(screen.queryByText(/sign/)).toBeNull());

    // Run privately and failing, the agent gets nothing it printed; the user keeps it, open, until they close it.
    await run('pty-agent', 'ask-token', { command: 'gh auth token' }, true);
    emit(runnerOf('pty-agent', 'ask-token'), `token expired\r\n${done(1)}`);
    await waitFor(() => expect(ended('ask-token')).toEqual({ exitCode: 1, output: '' }));
    expect(window.api.sessions.end).toHaveBeenCalledWith('pty-token');
    const failed = await screen.findByRole('button', { name: /gh auth token failed/ });
    expect(failed.textContent).not.toMatch(/exit/);
    expect(screen.getByText(/token expired/)).toBeTruthy();
    expect(screen.getByText('exit 1 · Output stayed yours')).toBeTruthy();
    act(() => vi.advanceTimersByTime(STRIP_SUCCESS_MS * 2));
    fireEvent.click(failed);
    expect(screen.queryByText(/token expired/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/gh auth token/)).toBeNull();

    expect(await run('pty-agent', 'ask-gone', { command: 'make' })).toEqual({
      ok: false,
      error: 'The run did not start',
    });
  });

  test('a run that lasts reads Running, moves into a tab behind the card at 5 s, and stops from its line', async () => {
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
    const line = screen.getByRole('button', { name: /Asked to run npm run dev/ });
    act(() => vi.advanceTimersByTime(SHOW_RUNNING_AFTER_MS));
    expect(line.textContent).toContain('Running npm run dev');
    emit(dev, 'ready in 412 ms\r\n');
    fireEvent.click(line);
    await waitFor(() => expect(screen.getByText(/ready in 412 ms/)).toBeTruthy());

    act(() => vi.advanceTimersByTime(ASK_TAB_AFTER_MS));
    const [tab] = card.panels;
    expect(tab).toMatchObject({ kind: 'runner', scriptName: 'npm run dev', status: 'running', activate: false });
    expect(card.runnerChildren.get(tab.id)).toBe(dev);
    expect(window.api.pty.spawn).toHaveBeenCalledTimes(1);
    expect(line.isConnected).toBe(true);
    expect(line.textContent).toContain('Running npm run dev in a tab');
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(card.activatePanel).toHaveBeenCalledWith(tab.id);
    emit(dev, done(0));
    await waitFor(() => expect(ended('ask-dev')).toMatchObject({ exitCode: 0 }));
    expect(card.panels[0]).toMatchObject({ status: 'success', exitCode: 0 });
    expect(window.api.sessions.end).not.toHaveBeenCalledWith('pty-dev');
    await waitFor(() => expect(screen.queryByText(/npm run dev/)).toBeNull());
    // In a tab it ends as any runner there does: having gone well, the tab goes, and its shell with it.
    act(() => vi.advanceTimersByTime(RUNNER_SUCCESS_MS));
    expect(card.panels).toEqual([]);
    expect(window.api.sessions.end).toHaveBeenCalledWith('pty-dev');

    // Stopped, it is interrupted as Ctrl-C would, and its PTY ended only if that does not end it; it reads as stopped even when it then exits cleanly.
    await run('pty-agent', 'ask-watch', { command: 'npm run watch' });
    act(() => vi.advanceTimersByTime(SHOW_RUNNING_AFTER_MS));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(window.api.pty.write).toHaveBeenCalledWith('pty-watch', '\x03');
    emit(runnerOf('pty-agent', 'ask-watch'), `^C\r\n${done(0)}`);
    await waitFor(() => expect(ended('ask-watch')).toMatchObject({ exitCode: 0, stopped: true }));
    act(() => vi.advanceTimersByTime(STOP_GRACE));
    expect(vi.mocked(window.api.sessions.end).mock.calls.filter(([id]) => id === 'pty-watch')).toHaveLength(1);
    expect(await screen.findByRole('button', { name: /Stopped npm run watch/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    await run('pty-agent', 'ask-serve', { command: 'npm run serve' });
    act(() => vi.advanceTimersByTime(SHOW_RUNNING_AFTER_MS));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    act(() => vi.advanceTimersByTime(STOP_GRACE));
    expect(window.api.sessions.end).toHaveBeenCalledWith('pty-serve');
    act(() => runnerOf('pty-agent', 'ask-serve').exit(143));
    await waitFor(() => expect(ended('ask-serve')).toMatchObject({ exitCode: 143 }));
    expect(await screen.findByRole('button', { name: /Stopped npm run serve/ })).toBeTruthy();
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
    name: 'sign',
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
  test('waits as a card above the composer and is one line in its transcript from asked to ran, by one name, moving to a tab once it lasts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const card = cardFor('pty-chat', { surface: 'chat', taskId: 14 });
    vi.mocked(window.api.pty.spawn).mockResolvedValueOnce({ success: true, ptyId: 'pty-sign' });
    const asks = approvedAsks();
    const ask = { command: 'sh scripts/sign.sh', scriptName: 'sign', cwd: '/wt/T-14' };
    const held = heldAsks([
      { id: 'd-sign', from: 'pty-chat', at: 2, kind: 'ask', message: 'Signing needs the keychain', ask },
    ]);
    cleanups.push(asks.stop, held.stop);
    transcriptWith({});
    render(<ChatView cardId="pty-chat" />);

    const decision = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-waiting-area] [data-chat-decision]');
      if (!found) throw new Error('no card yet');
      return found;
    });
    expect(decision.textContent).toContain('Signing needs the keychain');
    const line = screen.getByRole('button', { name: /Asked to run sign.*Waiting on you/ });
    expect(document.querySelector('.chat-turns [data-chat-decision]')).toBeNull();
    const phrases = phrasesOf(line);

    // Answered, the card goes at once, before the main process has said so.
    fireEvent.click(within(decision).getByRole('button', { name: 'Run' }));
    expect(window.api.decisions.decide).toHaveBeenCalledWith('d-sign', { kind: 'run', privately: false });
    act(() => vi.advanceTimersByTime(150));
    expect(document.querySelector('[data-chat-decision]')).toBeNull();

    held.decided();
    transcriptWith({ state: 'running', startedAt: Date.now() });
    await asks.run('pty-chat', 'd-sign', ask);
    const sign = runnerOf('pty-chat', 'd-sign');
    emit(sign, 'Signing Helpers/Ouijit Helper (GPU).app\r\n');
    act(() => vi.advanceTimersByTime(SHOW_RUNNING_AFTER_MS));
    expect(line.textContent).toContain('Running sign');
    fireEvent.click(line);
    await waitFor(() => expect(screen.getByText(/Ouijit Helper \(GPU\)/)).toBeTruthy());

    act(() => vi.advanceTimersByTime(ASK_TAB_AFTER_MS));
    expect(card.panels).toMatchObject([{ kind: 'runner', scriptName: 'sign', activate: false }]);
    expect(line.textContent).toContain('Running sign in a tab');
    emit(sign, `out/Ouijit.app: accepted\r\n${done(0)}`);
    await waitFor(() => expect(asks.ended('d-sign')).toMatchObject({ exitCode: 0 }));
    expect(line.textContent).toContain('Running sign in a tab');
    transcriptWith({
      state: 'exited',
      exitCode: 0,
      startedAt: 1_000,
      endedAt: 15_000,
      output: 'out/Ouijit.app: accepted',
    });
    expect(line.isConnected).toBe(true);
    expect(line.textContent).toMatch(/Ran sign.*14s/);
    expect(line.textContent).not.toMatch(/exit/);
    expect(phrases()).toEqual(['Asked to run sign', 'Running sign', 'Running sign in a tab', 'Ran sign']);
    expect(screen.getByText('out/Ouijit.app: accepted')).toBeTruthy();
    expect(screen.getByText('exit 0')).toBeTruthy();

    // Reloaded, with no run or record behind it, the transcript reads the same, and one left running stopped when Ouijit closed.
    terminalInstances.delete('pty-chat');
    useTerminalStore.setState({ displayStates: {} });
    transcriptWith({ state: 'exited', exitCode: 0, startedAt: 1_000, endedAt: 15_000 });
    expect(screen.getByRole('button', { name: /Ran sign.*14s/ })).toBeTruthy();
    transcriptWith({ id: 'ask-d-other', askId: 'd-other', state: 'running', startedAt: 1_000 });
    expect(screen.getByRole('button', { name: /Stopped sign.*Ouijit closed/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  test('shows its line from the moment it is asked and keeps it where it was asked while a reply streams in', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'performance', 'Date'] });
    const nodes: ChatNode[] = [
      {
        kind: 'user_message',
        id: 'u1',
        parentId: null,
        createdAt: 1,
        text: 'Sign the build.',
        attachments: [],
        delivery: 'prompt',
      },
      {
        kind: 'ask',
        id: 'ask-d-sign',
        parentId: null,
        createdAt: 2,
        askId: 'd-sign',
        command: 'sh scripts/sign.sh',
        name: 'sign',
        state: 'declined',
      },
      // Saved before asks kept a name: it goes by its command.
      {
        kind: 'ask',
        id: 'ask-d-lint',
        parentId: null,
        createdAt: 2,
        askId: 'd-lint',
        command: 'npm run lint',
        state: 'exited',
        exitCode: 0,
      },
    ];
    const reply = (status: 'running' | 'completed') =>
      ({
        kind: 'assistant_message',
        id: 'a1',
        parentId: null,
        createdAt: 3,
        text: `Signing was declined. ${'Here is what I will do instead. '.repeat(12)}Done.`,
        status,
      }) as ChatNode;
    const context = { cardId: 'pty-chat', children: new Map(), canEdit: false, onEdit: () => {} };
    const { rerender } = render(<ChatTurns nodes={nodes} context={context} busy />);
    const line = screen.getByRole('button', { name: /Declined sign/ });
    screen.getByRole('button', { name: /Ran npm run lint/ });

    const later: ChatNode = {
      kind: 'ask',
      id: 'ask-d-deploy',
      parentId: null,
      createdAt: 4,
      askId: 'd-deploy',
      command: 'make deploy',
      name: 'make deploy',
      state: 'pending',
    };
    rerender(<ChatTurns nodes={[...nodes, reply('running')]} context={context} busy />);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.getByText(/^Signing was declined/)).toBeTruthy();
    expect(line.isConnected).toBe(true);
    // Asked while words before it are still being revealed, it shows at once.
    rerender(<ChatTurns nodes={[...nodes, reply('running'), later]} context={context} busy />);
    expect(screen.queryByText(/Done\.$/)).toBeNull();
    const asked = screen.getByRole('button', { name: /Asked to run make deploy/ });
    rerender(<ChatTurns nodes={[...nodes, reply('completed'), later]} context={context} busy={false} />);
    act(() => vi.advanceTimersByTime(100));
    expect(screen.queryByText(/Done\.$/)).toBeNull();
    expect(line.isConnected).toBe(true);
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText(/Done\.$/)).toBeTruthy();
    expect(line.isConnected).toBe(true);
    expect(line.compareDocumentPosition(screen.getByText(/Done\.$/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(asked.isConnected).toBe(true);
  });
});
