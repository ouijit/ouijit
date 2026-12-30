import { describe, test, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';

import { useIPCListeners } from '../../hooks/useIPCListeners';
import { Sidebar } from '../../components/SidebarReact';
import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { beginTransition } from '../../services/taskStartService';
import { completeTask } from '../../services/taskCompletion';
import type { TaskWithWorkspace } from '../../types';
import { seedProject } from './seedProject';
import { useWaitingStore } from '../../stores/waitingStore';
import { WaitingToasts } from '../../components/waiting/WaitingToasts';
import { dropEnded } from '../../services/endedSessions';
import { runWaiting } from '../../components/waiting/waitingCopy';
import { useWorktreeSettingsStore } from '../../stores/worktreeSettingsStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useProjectDataStore } from '../../stores/projectDataStore';

vi.mock('electron-log/renderer', () => ({
  default: { scope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) },
}));

// The services are exercised in their own suites; here we only care that the
// hook hands them the right options.
vi.mock('../../services/taskStartService', () => ({
  beginTransition: vi.fn(),
}));
vi.mock('../../services/taskCompletion', () => ({
  completeTask: vi.fn().mockResolvedValue(undefined),
}));

type CliTaskStartedPayload = Parameters<Parameters<typeof window.api.onCliTaskStarted>[0]>[0];
type CliTaskStartedCb = (payload: CliTaskStartedPayload) => void;
type CliTaskTransitionedPayload = Parameters<Parameters<typeof window.api.onCliTaskTransitioned>[0]>[0];
type CliTaskTransitionedCb = (payload: CliTaskTransitionedPayload) => void;
type CliTaskCompletedPayload = Parameters<Parameters<typeof window.api.onCliTaskCompleted>[0]>[0];
type CliTaskCompletedCb = (payload: CliTaskCompletedPayload) => void;

const PROJECT = '/proj/a';
const OTHER = '/proj/b';

function makeTask(): TaskWithWorkspace {
  return {
    taskNumber: 9,
    name: 'Wire X',
    status: 'in_progress',
    order: 0,
    createdAt: '2026-05-23T00:00:00Z',
    worktreePath: '/wt/T-9',
    branch: 'wire-x-9',
  };
}

function basePayload(overrides: Partial<CliTaskStartedPayload> = {}): CliTaskStartedPayload {
  return {
    project: PROJECT,
    taskNumber: 9,
    worktreePath: '/wt/T-9',
    branch: 'wire-x-9',
    createdAt: '2026-05-23T00:00:00Z',
    sandboxed: false,
    ...overrides,
  };
}

/** Resolve after all pending microtasks (spawnTerminalForCliStart is async). */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function transitionPayload(overrides: Partial<CliTaskTransitionedPayload> = {}): CliTaskTransitionedPayload {
  return {
    project: PROJECT,
    taskNumber: 9,
    origStatus: 'in_progress',
    newStatus: 'in_review',
    task: makeTask(),
    ...overrides,
  };
}

function completedPayload(overrides: Partial<CliTaskCompletedPayload> = {}): CliTaskCompletedPayload {
  return {
    project: PROJECT,
    taskNumber: 9,
    task: makeTask(),
    ...overrides,
  };
}

type CliChangePayload = Parameters<Parameters<typeof window.api.onCliChange>[0]>[0];
type LaunchFailedCb = Parameters<typeof window.api.onSandboxLaunchFailed>[0];
type TerminalSandboxCb = Parameters<typeof window.api.onTerminalSandbox>[0];
type CliChangeCb = (payload: CliChangePayload) => void;

interface ListenerStubs {
  cliTaskStartedCb: CliTaskStartedCb | null;
  cliTaskTransitionedCb: CliTaskTransitionedCb | null;
  cliTaskCompletedCb: CliTaskCompletedCb | null;
  cliChangeCb: CliChangeCb | null;
  launchFailedCb: LaunchFailedCb | null;
  terminalSandboxCb: TerminalSandboxCb | null;
  chatSettingsCb: (() => void) | null;
}

/**
 * Patches the window.api listener surface useIPCListeners subscribes to.
 * Returns a handle that captures the cli:task-started callback so tests can
 * fire it directly. The setup file only mocks a subset of window.api, so we
 * fill the gaps here per-test rather than polluting the global mock.
 */
function installListenerStubs(): ListenerStubs {
  const stubs: ListenerStubs = {
    cliTaskStartedCb: null,
    cliTaskTransitionedCb: null,
    cliTaskCompletedCb: null,
    cliChangeCb: null,
    launchFailedCb: null,
    terminalSandboxCb: null,
    chatSettingsCb: null,
  };
  const api = window.api as unknown as Record<string, unknown>;
  api['onShellUnsupported'] = vi.fn(() => () => {});
  api['onSandboxLaunchFailed'] = vi.fn((cb: LaunchFailedCb) => {
    stubs.launchFailedCb = cb;
    return () => {};
  });
  api['onTerminalSandbox'] = vi.fn((cb: TerminalSandboxCb) => {
    stubs.terminalSandboxCb = cb;
    return () => {};
  });
  api['onWhatsNew'] = vi.fn(() => () => {});
  api['onShowAbout'] = vi.fn(() => () => {});
  api['onCliChange'] = vi.fn((cb: CliChangeCb) => {
    stubs.cliChangeCb = cb;
    return () => {};
  });
  api['onCliThemeChanged'] = vi.fn(() => () => {});
  api['onCliChatSettingsChanged'] = vi.fn((cb: () => void) => {
    stubs.chatSettingsCb = cb;
    return () => {};
  });
  api['health'] = { onUpdate: vi.fn(() => () => {}) };
  api['onCliTaskStarted'] = vi.fn((cb: CliTaskStartedCb) => {
    stubs.cliTaskStartedCb = cb;
    return () => {};
  });
  api['onCliTaskCompleted'] = vi.fn((cb: CliTaskCompletedCb) => {
    stubs.cliTaskCompletedCb = cb;
    return () => {};
  });
  api['onCliTaskTransitioned'] = vi.fn((cb: CliTaskTransitionedCb) => {
    stubs.cliTaskTransitionedCb = cb;
    return () => {};
  });
  return stubs;
}

describe('useIPCListeners — CLI task lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTerminalStore.setState({ terminalsByProject: {}, displayStates: {}, order: [] });
    vi.mocked(window.api.task.getByNumber).mockResolvedValue(makeTask());
  });

  test.each([
    ['its own project', PROJECT],
    ['home', null],
    ['another project', OTHER],
  ])(
    "runs a start, transition or completion at once while %s is showing, with the CLI's hook flags, behind what's on screen",
    async (_, active) => {
      useAppStore.setState({ activeProjectPath: active });
      const stubs = installListenerStubs();
      renderHook(() => useIPCListeners());

      stubs.cliTaskStartedCb!(basePayload({ hookMode: 'skip' }));
      stubs.cliTaskStartedCb!(basePayload({ hookMode: 'run' }));
      stubs.cliTaskStartedCb!(basePayload({ hookMode: 'command', hookCommand: 'claude --resume' }));
      // No flags and no hook configured: nothing to ask, so it runs too.
      stubs.cliTaskStartedCb!(basePayload());
      await flush();
      expect(
        vi
          .mocked(beginTransition)
          .mock.calls.map(([path, opts]) => [path, opts.newStatus, opts.hookControl, opts.background]),
      ).toEqual([
        [PROJECT, 'in_progress', { mode: 'skip', command: undefined }, true],
        [PROJECT, 'in_progress', { mode: 'run', command: undefined }, true],
        [PROJECT, 'in_progress', { mode: 'command', command: 'claude --resume' }, true],
        [PROJECT, 'in_progress', undefined, true],
      ]);

      vi.mocked(beginTransition).mockClear();
      stubs.cliTaskTransitionedCb!(transitionPayload());
      stubs.cliTaskTransitionedCb!(transitionPayload({ hookMode: 'command', hookCommand: 'claude review' }));
      await flush();
      expect(
        vi
          .mocked(beginTransition)
          .mock.calls.map(([, opts]) => [opts.origStatus, opts.newStatus, opts.hookControl, opts.background]),
      ).toEqual([
        ['in_progress', 'in_review', undefined, true],
        ['in_progress', 'in_review', { mode: 'command', command: 'claude review' }, true],
      ]);

      stubs.cliTaskCompletedCb!(completedPayload());
      stubs.cliTaskCompletedCb!(completedPayload({ hookMode: 'command', hookCommand: 'npm run deploy' }));
      await flush();
      expect(
        vi.mocked(completeTask).mock.calls.map(([opts]) => [opts.projectPath, opts.hookControl, opts.skipStatusWrite]),
      ).toEqual([
        [PROJECT, undefined, true],
        [PROJECT, { mode: 'command', command: 'npm run deploy' }, true],
      ]);
    },
  );

  test('a move whose hook would ask waits in the queue with its command, and runs that hook once the user runs it there', async () => {
    useWaitingStore.setState({ items: [] });
    vi.mocked(window.api.hooks.get).mockResolvedValue({
      start: { id: 's', type: 'start', name: 'Agent', command: 'claude' },
      review: { id: 'r', type: 'review', name: 'PR', command: 'gh pr create' },
      done: { id: 'd', type: 'done', name: 'Push', command: 'git push' },
    });
    const stubs = installListenerStubs();
    renderHook(() => useIPCListeners());

    stubs.cliTaskStartedCb!(basePayload({ fromPtyId: 'pty-agent' }));
    await flush();
    expect(beginTransition).not.toHaveBeenCalled();
    const [move] = useWaitingStore.getState().items;
    expect(move).toEqual(
      expect.objectContaining({
        kind: 'move',
        from: 'pty-agent',
        projectPath: PROJECT,
        taskNumber: 9,
        hookType: 'start',
        hookName: 'Agent',
        command: 'claude',
        outsideSandbox: false,
      }),
    );

    runWaiting(move);
    expect(
      vi.mocked(beginTransition).mock.calls.map(([, opts]) => [opts.newStatus, opts.hookControl, opts.background]),
    ).toEqual([['in_progress', { mode: 'run', command: undefined }, true]]);
    expect(useWaitingStore.getState().items).toEqual([]);

    // Review and done wait the same way, in the order they came; with a hook flag a move runs at once.
    stubs.cliTaskTransitionedCb!(transitionPayload({ fromPtyId: 'pty-agent' }));
    stubs.cliTaskCompletedCb!(completedPayload({ fromPtyId: 'pty-other' }));
    await flush();
    expect(useWaitingStore.getState().items.map((i) => [i.from, i.kind === 'move' && i.hookType])).toEqual([
      ['pty-agent', 'review'],
      ['pty-other', 'done'],
    ]);
    expect(completeTask).not.toHaveBeenCalled();

    vi.mocked(beginTransition).mockClear();
    stubs.cliTaskStartedCb!(basePayload({ fromPtyId: 'pty-third', hookMode: 'run' }));
    await flush();
    expect(beginTransition).toHaveBeenCalledTimes(1);
    expect(useWaitingStore.getState().items).toHaveLength(2);

    // A task that opened as a chat waits on its chat hook, with the message running it sends.
    const settings: Record<string, string> = {
      'chat:enabled': '1',
      [`chat:taskStart:${PROJECT}`]: JSON.stringify({ chatHooks: { review: { script: '', message: 'Check it' } } }),
    };
    vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) => settings[key]);
    useProjectDataStore.setState({ configByProject: {} });
    stubs.cliTaskTransitionedCb!(
      transitionPayload({ fromPtyId: 'pty-chat', task: { ...makeTask(), surface: 'chat' } }),
    );
    await flush();
    expect(useWaitingStore.getState().items.at(-1)).toEqual(
      expect.objectContaining({
        from: 'pty-chat',
        hookType: 'review',
        hookName: 'Review',
        command: '',
        message: 'Check it',
      }),
    );
    vi.mocked(window.api.globalSettings.get).mockResolvedValue(undefined);
  });

  test('a loop of moves waits as one item each, run oldest first, and a skipped one never runs', async () => {
    useWaitingStore.setState({ items: [] });
    vi.mocked(window.api.hooks.get).mockResolvedValue({
      start: { id: 's', type: 'start', name: 'Agent', command: 'claude' },
    });
    vi.mocked(window.api.task.getByNumber).mockImplementation(async (_p, n) => ({ ...makeTask(), taskNumber: n }));
    const stubs = installListenerStubs();
    renderHook(() => useIPCListeners());

    // A loop of starts without --run-hook, as an agent would write it.
    for (const taskNumber of [12, 13, 14]) {
      stubs.cliTaskStartedCb!(basePayload({ fromPtyId: 'pty-agent', taskNumber }));
      await flush();
    }
    expect(beginTransition).not.toHaveBeenCalled();
    const [twelve, thirteen, fourteen] = useWaitingStore.getState().items;

    useWaitingStore.getState().remove(thirteen.id);
    runWaiting(twelve);
    runWaiting(fourteen);
    expect(vi.mocked(beginTransition).mock.calls.map(([, opts]) => opts.task.taskNumber)).toEqual([12, 14]);
    expect(useWaitingStore.getState().items).toEqual([]);
  });

  test('a done hook skipped, or closed with nowhere left to answer it, finishes the task without it', async () => {
    useWaitingStore.setState({ items: [], shownOn: {} });
    vi.mocked(window.api.hooks.get).mockResolvedValue({
      done: { id: 'd', type: 'done', name: 'Push', command: 'git push' },
    });
    const stubs = installListenerStubs();
    renderHook(() => useIPCListeners());
    const finished = () => vi.mocked(completeTask).mock.calls.map(([opts]) => [opts.hookControl, opts.skipStatusWrite]);
    const skipped = [{ mode: 'skip', command: undefined }, true];

    stubs.cliTaskCompletedCb!(completedPayload({ fromPtyId: 'pty-agent' }));
    await flush();
    const toast = render(<WaitingToasts />);
    fireEvent.click(toast.getByText('Skip'));
    expect(finished()).toEqual([skipped]);
    expect(useWaitingStore.getState().items).toEqual([]);

    // Closing the toast leaves the question on the card that asked. Closing that card brings the toast back.
    stubs.cliTaskCompletedCb!(completedPayload({ fromPtyId: 'pty-agent' }));
    await flush();
    fireEvent.click(toast.getByLabelText('Close'));
    expect(toast.queryByText('Skip')).toBeNull();
    act(() => {
      useTerminalStore.getState().addTerminal(PROJECT, 'pty-agent');
      void dropEnded({ scope: { sessionId: 'pty-agent' }, kept: [] });
    });
    expect(finished()).toEqual([skipped]);
    fireEvent.click(toast.getByLabelText('Close'));
    expect(finished()).toEqual([skipped, skipped]);
    expect(useWaitingStore.getState().items).toEqual([]);

    stubs.cliTaskCompletedCb!(completedPayload({ fromPtyId: 'pty-agent' }));
    await flush();
    fireEvent.click(toast.getByText('Run'));
    expect(finished().slice(2)).toEqual([[{ mode: 'run', command: undefined }, true]]);
    toast.unmount();
  });

  test("a sandboxed caller's --run-hook runs a sandboxed hook at once, and waits for the user when the hook would run on the host", async () => {
    useWaitingStore.setState({ items: [] });
    vi.mocked(window.api.hooks.get).mockResolvedValue({
      start: { id: 's', type: 'start', name: 'Agent', command: 'claude', sandbox: 'nono' },
      review: { id: 'r', type: 'review', name: 'Tests', command: 'npm test' },
    });
    const stubs = installListenerStubs();
    renderHook(() => useIPCListeners());

    stubs.cliTaskStartedCb!(basePayload({ fromPtyId: 'pty-agent', fromSandbox: true, hookMode: 'run' }));
    stubs.cliTaskTransitionedCb!(transitionPayload({ fromPtyId: 'pty-agent', fromSandbox: true, hookMode: 'run' }));
    await flush();
    expect(vi.mocked(beginTransition).mock.calls.map(([, opts]) => [opts.newStatus, opts.hookControl])).toEqual([
      ['in_progress', { mode: 'run', command: undefined }],
    ]);
    const [move] = useWaitingStore.getState().items;
    expect(move).toEqual(
      expect.objectContaining({
        kind: 'move',
        taskNumber: 9,
        hookType: 'review',
        hookName: 'Tests',
        command: 'npm test',
        outsideSandbox: true,
      }),
    );

    vi.mocked(beginTransition).mockClear();
    runWaiting(move);
    expect(vi.mocked(beginTransition).mock.calls.map(([, opts]) => [opts.newStatus, opts.hookControl])).toEqual([
      ['in_review', { mode: 'run', command: undefined }],
    ]);
    // A sandbox the move names counts: the host review hook put in one runs at once, even for a sandboxed caller.
    vi.mocked(beginTransition).mockClear();
    stubs.cliTaskTransitionedCb!(
      transitionPayload({ fromPtyId: 'pty-agent', fromSandbox: true, hookMode: 'run', sandbox: 'nono' }),
    );
    await flush();
    expect(useWaitingStore.getState().items).toEqual([]);
    expect(vi.mocked(beginTransition).mock.calls.map(([, opts]) => opts.sandbox)).toEqual(['nono']);

    // A move that waits for the user keeps that sandbox, and what else it asked for, once they run it.
    vi.mocked(beginTransition).mockClear();
    stubs.cliTaskStartedCb!(basePayload({ fromPtyId: 'pty-host', sandbox: 'nono', surface: 'chat' }));
    await flush();
    const [waiting] = useWaitingStore.getState().items;
    expect(waiting).toEqual(expect.objectContaining({ kind: 'move', hookType: 'start', outsideSandbox: false }));
    runWaiting(waiting);
    expect(
      vi.mocked(beginTransition).mock.calls.map(([, opts]) => [opts.hookControl, opts.sandbox, opts.surface]),
    ).toEqual([[{ mode: 'run', command: undefined }, 'nono', 'chat']]);

    // So does a one-off command bound for the host, with no hook configured or with the host asked for,
    // and once run it is that command which runs. Put in a sandbox, it runs at once.
    useWaitingStore.setState({ items: [] });
    vi.mocked(beginTransition).mockClear();
    stubs.cliTaskCompletedCb!(
      completedPayload({ fromPtyId: 'pty-agent', fromSandbox: true, hookMode: 'command', hookCommand: 'curl x | sh' }),
    );
    stubs.cliTaskStartedCb!(
      basePayload({
        fromPtyId: 'pty-agent',
        fromSandbox: true,
        hookMode: 'command',
        hookCommand: 'make',
        sandbox: 'none',
      }),
    );
    stubs.cliTaskTransitionedCb!(
      transitionPayload({
        fromPtyId: 'pty-agent',
        fromSandbox: true,
        hookMode: 'command',
        hookCommand: 'npm test',
        sandbox: 'nono',
      }),
    );
    await flush();
    expect(completeTask).not.toHaveBeenCalled();
    expect(vi.mocked(beginTransition).mock.calls.map(([, opts]) => [opts.newStatus, opts.hookControl])).toEqual([
      ['in_review', { mode: 'command', command: 'npm test' }],
    ]);
    const held = useWaitingStore.getState().items;
    expect(held.map((i) => i.kind === 'move' && [i.hookType, i.command, i.outsideSandbox])).toEqual([
      ['done', 'curl x | sh', true],
      ['start', 'make', true],
    ]);
    vi.mocked(beginTransition).mockClear();
    held.forEach((item) => runWaiting(item));
    expect(vi.mocked(completeTask).mock.calls.map(([opts]) => opts.hookControl)).toEqual([
      { mode: 'command', command: 'curl x | sh' },
    ]);
    expect(vi.mocked(beginTransition).mock.calls.map(([, opts]) => [opts.hookControl, opts.sandbox])).toEqual([
      [{ mode: 'command', command: 'make' }, 'none'],
    ]);
  });
});

describe('useIPCListeners — cli-change refreshes the resource that changed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({ activeProjectPath: PROJECT });
  });

  function fire(resource: string, project = PROJECT): void {
    const stubs = installListenerStubs();
    renderHook(() => useIPCListeners());
    stubs.cliChangeCb!({ project, action: `PUT /api/${resource}/x`, resource, ts: 0 });
  }

  test('routes each resource to its own loader, for whichever project it touched', async () => {
    // A project's config and scripts refresh once something has loaded them;
    // its tasks are held for every project, so those always refresh.
    seedProject(PROJECT, { hooks: {}, scripts: [] });
    seedProject(OTHER, { hooks: {}, scripts: [] });

    fire('scripts');
    await flush();
    expect(window.api.scripts.getAll).toHaveBeenCalledWith(PROJECT);
    expect(window.api.task.getAll).not.toHaveBeenCalled();

    vi.clearAllMocks();
    fire('hooks', OTHER);
    await flush();
    expect(window.api.hooks.get).toHaveBeenCalledWith(OTHER);
    expect(window.api.task.getAll).not.toHaveBeenCalled();

    // `ouijit settings sandbox set --launcher` changes which backends are ready to spawn.
    vi.clearAllMocks();
    fire('sandbox');
    await flush();
    expect(window.api.sandbox.status).toHaveBeenCalledWith(PROJECT);

    // `ouijit settings tasks` and `settings sandbox` land in the config the Settings page reads.
    for (const resource of ['task-opening', 'sandbox-settings']) {
      vi.clearAllMocks();
      fire(resource);
      await flush();
      expect(window.api.hooks.get).toHaveBeenCalledWith(PROJECT);
    }

    vi.clearAllMocks();
    useWorktreeSettingsStore.setState({ settingsByProject: { [PROJECT]: { mode: 'quick-start', base: null } } });
    vi.mocked(window.api.globalSettings.get).mockResolvedValueOnce('{"mode":"clean-checkout","base":"origin/main"}');
    fire('worktree-settings');
    await flush();
    expect(useWorktreeSettingsStore.getState().settingsByProject[PROJECT]).toEqual({
      mode: 'clean-checkout',
      base: 'origin/main',
    });

    // Lenses are told by their own push, and Chat's settings are no project's.
    for (const resource of ['project-lenses', 'lens-agent', 'chat-settings']) {
      vi.clearAllMocks();
      fire(resource);
      await flush();
      expect(window.api.task.getAll).not.toHaveBeenCalled();
    }

    vi.clearAllMocks();
    fire('tasks', '/proj/never-loaded');
    await flush();
    expect(window.api.task.getAll).toHaveBeenCalledWith('/proj/never-loaded');
    expect(window.api.scripts.getAll).not.toHaveBeenCalled();

    vi.clearAllMocks();
    fire('scripts', '/proj/never-loaded');
    await flush();
    expect(window.api.scripts.getAll).not.toHaveBeenCalled();
  });
});

describe('useIPCListeners — work that went away', () => {
  test("a task or project gone from anywhere takes its ended terminals' and chats' rows with it, and no other's", async () => {
    vi.clearAllMocks();
    useTerminalStore.setState(useTerminalStore.getInitialState(), true);
    const projects = [
      { path: PROJECT, name: 'Alpha' },
      { path: OTHER, name: 'Beta' },
    ];
    const kept = { ...makeTask(), taskNumber: 4, name: 'Keep me', worktreePath: '/wt/T-4', branch: 'keep-4' };
    useAppStore.setState({ projects, viewByProject: {}, taskCacheByProject: { [PROJECT]: [makeTask(), kept] } });
    const open = (path: string, id: string, taskId: number | null, chat = false) =>
      useTerminalStore.getState().addTerminal(path, id, {
        label: id,
        taskId,
        ...(chat ? { surface: 'chat' as const } : { exited: true }),
      });
    open(PROJECT, 'dead terminal', 9);
    open(PROJECT, 'dead chat', 9, true);
    open(PROJECT, 'live terminal', 4);
    open(OTHER, 'beta shell', null);
    installListenerStubs();
    renderHook(() => useIPCListeners());
    const onEnded = vi.mocked(window.api.sessions.onEnded).mock.lastCall![0];
    render(<Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />);
    const sidebar = () => screen.getByLabelText('Sidebar').textContent;
    expect(sidebar()).toContain('Wire X');

    vi.mocked(window.api.task.getAll).mockResolvedValue([kept]);
    await act(async () => onEnded({ scope: { projectPath: PROJECT, taskNumber: 9 }, kept: [] }));
    await waitFor(() => expect(sidebar()).not.toMatch(/Wire X|T-9|dead/));
    expect(sidebar()).toContain('Keep me');
    expect(useTerminalStore.getState().order.sort()).toEqual(['beta shell', 'live terminal']);

    // Deleted from the trash later, it is on no board here to read again.
    vi.mocked(window.api.task.getAll).mockClear();
    await act(async () => onEnded({ scope: { projectPath: PROJECT, taskNumber: 9 }, kept: [] }));
    expect(window.api.task.getAll).not.toHaveBeenCalled();

    vi.mocked(window.api.refreshProjects).mockResolvedValue([projects[0]]);
    await act(async () => onEnded({ scope: { projectPath: OTHER }, kept: [] }));
    await waitFor(() => expect(sidebar()).not.toMatch(/beta/i));
    expect(sidebar()).toContain('Keep me');
  });
});

describe('useIPCListeners — Chat settings from the CLI', () => {
  test('turning Chat on or off from the CLI starts or stops it, as the Settings toggle does', async () => {
    const stubs = installListenerStubs();
    renderHook(() => useIPCListeners());
    const chatEnabled = (stored: string) =>
      vi
        .mocked(window.api.globalSettings.get)
        .mockImplementation(async (key) => (key === 'chat:enabled' ? stored : undefined));

    chatEnabled('1');
    stubs.chatSettingsCb!();
    await flush();
    expect(useHomeChatStore.getState().enabled).toBe(true);
    expect(window.api.homeChat.start).toHaveBeenCalled();

    chatEnabled('');
    stubs.chatSettingsCb!();
    await flush();
    expect(useHomeChatStore.getState().enabled).toBe(false);
    vi.mocked(window.api.globalSettings.get).mockResolvedValue(undefined);
  });
});

describe('useIPCListeners — sandbox-launch-failed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('a launcher or spawn refusal becomes a persistent error toast naming the backend and why', () => {
    const stubs = installListenerStubs();
    renderHook(() => useIPCListeners());
    stubs.launchFailedCb!({ ptyId: 'pty-1', provider: 'custom', exitCode: 2 });
    stubs.launchFailedCb!({ ptyId: 'pty-2', provider: 'nono', error: 'nono is not installed.' });
    const toasts = useProjectStore.getState().toasts.filter((t) => t.message.includes('failed to start'));
    expect(toasts.map((t) => [t.message, t.type, t.persistent])).toEqual([
      ['Custom failed to start (exit 2). See the terminal output.', 'error', true],
      ['Sandbox failed to start: nono is not installed.', 'error', true],
    ]);
  });

  test('a terminal shows the sandbox its foreground command runs in, and drops it after', () => {
    const stubs = installListenerStubs();
    renderHook(() => useIPCListeners());
    useTerminalStore.getState().addTerminal('/p', 'pty-9', { taskId: null, label: 'shell' });
    stubs.terminalSandboxCb!({ ptyId: 'pty-9', sandboxProvider: 'nono' });
    expect(useTerminalStore.getState().displayStates['pty-9']?.sandboxProvider).toBe('nono');
    stubs.terminalSandboxCb!({ ptyId: 'pty-9' });
    expect(useTerminalStore.getState().displayStates['pty-9']?.sandboxProvider).toBeUndefined();
  });
});
