import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { Profiler } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ResumeBanner } from '../../components/ResumeBanner';
import { Sidebar } from '../../components/SidebarReact';
import { MainView } from '../../components/MainView';
import { listRestorable, restoreSession, returnToLastAppView } from '../../components/terminal/sessionRestore';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { gatherSnapshot } from '../../components/terminal/sessionSnapshot';
import { NO_CAPABILITIES, type ChatSnapshot } from '../../chat/model';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useAppStore } from '../../stores/appStore';
import { useCanvasStore } from '../../stores/canvasStore';
import { stackFrom, stackMembers, useTerminalStore } from '../../stores/terminalStore';
import { SNAPSHOT_KEY } from '../../types';
import type { LastSessionSnapshot, Project, SnapshotTerminal, TaskWithWorkspace } from '../../types';

// xterm cannot construct under jsdom. The stand-in starts its shell through the API stub, so spawns are counted there.
vi.mock('../../components/terminal/terminalReact', async (importActual) => {
  const actual = await importActual<typeof import('../../components/terminal/terminalReact')>();
  const { terminalInstances } = await vi.importActual<typeof import('../../components/terminal/terminalRegistry')>(
    '../../components/terminal/terminalRegistry',
  );
  class FakeTerminal {
    ptyId: string;
    projectPath: string;
    label: string;
    taskId: number | null;
    surface = 'terminal';
    xterm = { cols: 80, rows: 24, focus() {} };
    panels = [];
    activePanelId = null;
    panelFullWidth = true;
    panelSplitRatio = 0.5;
    diffPanelOpen = false;
    gitFileStatus = null;
    runnerChildren = new Map();
    askRuns = new Map();
    isRunner = false;
    tags: string[] = [];
    constructor(opts: Record<string, unknown>) {
      Object.assign(this, opts);
      this.ptyId = opts.ptyId as string;
      this.projectPath = opts.projectPath as string;
      this.label = opts.label as string;
      this.taskId = (opts.taskId as number | null) ?? null;
    }
    async spawnPty(options: { ptyId: string }) {
      const result = await window.api.pty.spawn(options as never);
      return result.success ? options.ptyId : null;
    }
    openTerminal() {}
    getViewportElement = () => document.createElement('div');
    getActivePanel = () => null;
    focus() {}
    fit() {}
    reattach() {}
    detach() {}
    refreshGitStatus() {}
    bindChat(id: string) {
      this.ptyId = id;
      terminalInstances.set(id, this);
    }
    setAgentStatus() {}
    setProjectNameGetter() {}
    setTags(tags: string[]) {
      this.tags = tags;
    }
    syncPanels() {}
    pushDisplayState(patch: Record<string, unknown>) {
      useTerminalStore.getState().updateDisplay(this.ptyId, patch);
    }
    dispose() {
      terminalInstances.delete(this.ptyId);
    }
  }
  return { ...actual, OuijitTerminal: FakeTerminal };
});

const PROJECT = '/project';
const OTHER = '/other';
const projects = [
  { path: PROJECT, name: 'Project' },
  { path: OTHER, name: 'Other' },
] as Project[];

function snapTerminal(over: Partial<SnapshotTerminal>): SnapshotTerminal {
  return {
    ptyId: 'p',
    projectPath: PROJECT,
    taskNumber: null,
    worktreePath: null,
    worktreeBranch: null,
    label: null,
    ordinalInProject: 0,
    isActiveInProject: false,
    ui: { panels: [] },
    ...over,
  };
}

function task(taskNumber: number, over: Partial<TaskWithWorkspace> = {}): TaskWithWorkspace {
  return {
    taskNumber,
    name: `Task ${taskNumber}`,
    status: 'in_progress',
    createdAt: '2026-12-01T00:00:00Z',
    ...over,
  } as TaskWithWorkspace;
}

function serveTasks(byProject: Record<string, TaskWithWorkspace[]>) {
  vi.mocked(window.api.task.getAll).mockImplementation(async (path) => byProject[path] ?? []);
}

function countApiCalls(): Map<string, number> {
  const counts = new Map<string, number>();
  const walk = (node: Record<string, unknown>, prefix: string) => {
    for (const [key, value] of Object.entries(node)) {
      const name = prefix ? `${prefix}.${key}` : key;
      if (vi.isMockFunction(value)) {
        const real = value.getMockImplementation();
        value.mockImplementation((...args: unknown[]) => {
          counts.set(name, (counts.get(name) ?? 0) + 1);
          return real?.(...args);
        });
      } else if (value && typeof value === 'object') walk(value as Record<string, unknown>, name);
    }
  };
  walk(window.api as unknown as Record<string, unknown>, '');
  return counts;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(() => {
  vi.clearAllMocks();
  terminalInstances.clear();
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useCanvasStore.setState(useCanvasStore.getInitialState(), true);
  useAppStore.setState({ projects, viewByProject: {} });
  useAppStore.getState().select({ kind: 'none' });
  useHomeChatStore.setState({ enabled: false });
  vi.mocked(window.api.pty.spawn).mockImplementation(async (options) => ({ success: true, ptyId: options.ptyId }));
});

describe('restoring a session', () => {
  test('brings back what is left in its order and its listing, under new ids its views follow, as plain shells, then Chat if it was on screen', async () => {
    serveTasks({ [PROJECT]: [task(7), task(8, { status: 'done' })] });
    const shell = snapTerminal({ ptyId: 'a', label: 'Build', ordinalInProject: 2, recencyRank: 1 });
    const renamedTask = snapTerminal({
      ptyId: 'b',
      label: 'My Renamed Tab',
      taskNumber: 7,
      worktreePath: '/wt/7',
      worktreeBranch: 't-7',
      ordinalInProject: 0,
      recencyRank: 0,
    });
    const taskChat = snapTerminal({
      ptyId: 'chat-7',
      label: 'Plan',
      taskNumber: 7,
      surface: 'chat',
      chatAgent: 'claude',
      ordinalInProject: 1,
      recencyRank: 3,
    });
    const stored = {
      info: { id: 'chat-7', role: 'card', label: 'Plan', agent: 'claude', projectPath: PROJECT, taskId: 7 },
      nodes: [],
      seq: 0,
    } as unknown as ChatSnapshot;
    stored.info.capabilities = NO_CAPABILITIES;
    vi.mocked(window.api.chat.snapshot).mockImplementation(async (id) => (id === 'chat-7' ? stored : null));
    const other = snapTerminal({ ptyId: 'c', projectPath: OTHER, recencyRank: 2 });
    const done = snapTerminal({ ptyId: 'd', taskNumber: 8, recencyRank: 4 });
    const missing = snapTerminal({ ptyId: 'e', taskNumber: 9, recencyRank: 5 });
    const gone = snapTerminal({ ptyId: 'f', projectPath: '/gone', recencyRank: 6 });
    const snapshot: LastSessionSnapshot = {
      version: 1,
      capturedAt: new Date().toISOString(),
      activeProjectPath: PROJECT,
      terminals: [shell, renamedTask, taskChat, other, done, missing, gone],
      views: {
        [PROJECT]: { stack: stackFrom(['shell:a', `task:7:${PROJECT}`]) },
        [OTHER]: { page: 'board' },
        '/gone': { stack: 'shell:f' },
      },
    };

    const entries = await listRestorable(snapshot);
    expect(entries.map((e) => e.source.ptyId)).toEqual(['a', 'b', 'chat-7', 'c']);
    expect(entries[1].task?.name).toBe('Task 7');
    await (
      await restoreSession(snapshot, entries)
    ).shellsStarted;

    const { order, displayStates, terminalsByProject } = useTerminalStore.getState();
    const labels = (ids: string[]) => ids.map((id) => displayStates[id].label);
    expect(labels(order)).toEqual(['My Renamed Tab', 'Build', 'Shell', 'Plan']);
    expect(labels(terminalsByProject[PROJECT])).toEqual(['My Renamed Tab', 'Plan', 'Build']);
    expect(
      gatherSnapshot()
        .terminals.filter((t) => t.projectPath === PROJECT)
        .map((t) => [t.label, t.ordinalInProject]),
    ).toEqual([
      ['My Renamed Tab', 0],
      ['Build', 2],
      ['Plan', 1],
    ]);
    expect(order.some((id) => ['a', 'b', 'c'].includes(id))).toBe(false);
    expect(displayStates[order[0]].taskId).toBe(7);
    expect(window.api.chat.start).not.toHaveBeenCalled();
    const spawns = vi.mocked(window.api.pty.spawn).mock.calls.map(([options]) => options);
    const taskSpawn = spawns.find((s) => s.taskId === 7);
    expect(taskSpawn).toMatchObject({ cwd: '/wt/7', worktreePath: '/wt/7' });
    expect(taskSpawn?.command).toBeUndefined();
    expect(useAppStore.getState().selection).toEqual({
      kind: 'terminal',
      projectPath: PROJECT,
      stack: stackFrom([`shell:${order[1]}`, `task:7:${PROJECT}`]),
    });
    expect(useAppStore.getState().projectView(OTHER)).toEqual({ kind: 'page', projectPath: OTHER, page: 'board' });
    expect(useAppStore.getState().projectView('/gone')).toBeNull();

    // Quit on Chat, it comes back to Chat, with the projects' views put back behind it; dismissing goes back to it too.
    vi.mocked(window.api.globalSettings.get).mockImplementation(async (key: string) =>
      key === 'lastActiveView' ? JSON.stringify({ type: 'chat' }) : undefined,
    );
    useHomeChatStore.getState().setEnabled(true);
    useAppStore.getState().select({ kind: 'none' });
    await restoreSession(snapshot, entries);
    expect(useAppStore.getState().selection).toEqual({ kind: 'chat' });
    expect(useAppStore.getState().projectView(PROJECT)).toMatchObject({ kind: 'terminal' });
    useAppStore.getState().select({ kind: 'none' });
    await returnToLastAppView();
    expect(useAppStore.getState().selection).toEqual({ kind: 'chat' });
  });

  describe('at any size', () => {
    const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const actEnvironment = scope.IS_REACT_ACT_ENVIRONMENT;
    // React's own scheduler, so each store update renders when it would in the app rather than all at once at the end of an act().
    beforeEach(() => void (scope.IS_REACT_ACT_ENVIRONMENT = false));
    afterEach(() => void (scope.IS_REACT_ACT_ENVIRONMENT = actEnvironment));

    async function restoreTasks(n: number) {
      terminalInstances.clear();
      useTerminalStore.setState(useTerminalStore.getInitialState(), true);
      useAppStore.setState({ viewByProject: {} });
      useAppStore.getState().select({ kind: 'none' });
      const tasks: Record<string, TaskWithWorkspace[]> = { [PROJECT]: [], [OTHER]: [] };
      const terminals = Array.from({ length: n }, (_, i) => {
        const projectPath = i % 2 ? OTHER : PROJECT;
        tasks[projectPath].push(task(i + 1));
        return snapTerminal({
          ptyId: `old-${i}`,
          projectPath,
          taskNumber: i + 1,
          worktreePath: `/wt/${i}`,
          recencyRank: i,
        });
      });
      serveTasks(tasks);
      const snapshot: LastSessionSnapshot = {
        version: 1,
        capturedAt: new Date().toISOString(),
        activeProjectPath: PROJECT,
        terminals,
      };

      let commits = 0;
      const view = render(
        <Profiler id="app" onRender={() => commits++}>
          <Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />
          <MainView />
        </Profiler>,
      );
      await settle();
      const api = countApiCalls();
      const before = commits;
      await (
        await restoreSession(snapshot, await listRestorable(snapshot))
      ).shellsStarted;
      await settle();
      const restoreCommits = commits - before;

      const state = useTerminalStore.getState();
      const selection = useAppStore.getState().selection;
      const shown = new Set(selection.kind === 'terminal' ? stackMembers(state, selection.stack) : []);

      // Git status is drawn only on a card, so a terminal off screen getting its status renders nothing.
      const settled = commits;
      for (const id of state.order.filter((id) => !shown.has(id))) {
        useTerminalStore.getState().updateDisplay(id, { gitFileStatus: { files: [] } as never });
      }
      await settle();
      const unseenCommits = commits - settled;
      const onScreen = shown.size;
      view.unmount();
      return { api: new Map(api), restoreCommits, unseenCommits, onScreen, restored: state.order.length };
    }

    test('one task lookup and PR sweep per project, a shell per terminal, git status only for what is on screen, and renders that do not grow with it', async () => {
      const small = await restoreTasks(10);
      const large = await restoreTasks(50);

      for (const [run, n] of [
        [small, 10],
        [large, 50],
      ] as const) {
        expect(run.restored).toBe(n);
        expect(run.api.get('task.getAll')).toBe(small.api.get('task.getAll'));
        expect(run.api.get('task.getByNumber')).toBeUndefined();
        expect(run.api.get('github.detectProjectPrs')).toBe(2);
        expect(run.api.get('github.detectTaskPr')).toBeUndefined();
        expect(run.api.get('pty.spawn')).toBe(n);
        expect(run.api.get('getGitFileStatus') ?? 0).toBeLessThanOrEqual(run.onScreen);
        expect(run.unseenCommits).toBe(0);
      }
      expect(large.restoreCommits).toBeLessThanOrEqual(small.restoreCommits);
    });
  });
});

describe('the resume banner', () => {
  test('lists Chat with the terminals that come back, and returns to it when it was on screen', async () => {
    const snapshot: LastSessionSnapshot = {
      version: 1,
      capturedAt: new Date().toISOString(),
      activeProjectPath: PROJECT,
      terminals: [snapTerminal({ ptyId: 'a', label: 'Build', recencyRank: 0 })],
    };
    vi.mocked(window.api.globalSettings.get).mockImplementation(async (key: string) =>
      key === SNAPSHOT_KEY
        ? JSON.stringify(snapshot)
        : key === 'lastActiveView'
          ? JSON.stringify({ type: 'chat' })
          : undefined,
    );
    useHomeChatStore.setState({
      enabled: true,
      currentId: 'home-1',
      chats: [{ id: 'home-1', title: 'Plan the release', createdAt: '2026-11-15T00:00:00Z' }],
    });
    render(<ResumeBanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show session details' }));
    expect(screen.getByRole('button', { name: 'Hide session details' }).textContent).toBe(
      'Chat and 1 terminal across 1 project',
    );
    expect(screen.getByText('Plan the release')).toBeTruthy();
    expect(screen.getByText('Build')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(useAppStore.getState().selection).toEqual({ kind: 'chat' }));
    await waitFor(() => expect(window.api.pty.spawn).toHaveBeenCalledTimes(1));
  });
});
