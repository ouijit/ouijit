import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { Profiler } from 'react';
import { render, screen } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { MainView } from '../../components/MainView';
import { reconnectOrphanedSessions } from '../../components/terminal/terminalActions';
import { reconnectChatSessions } from '../../components/chat/chatActions';
import { useChatStore } from '../../stores/chatStore';
import { NO_CAPABILITIES, type CardSession, type ChatSnapshot } from '../../chat/model';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { useAppStore } from '../../stores/appStore';
import { useCanvasStore } from '../../stores/canvasStore';
import { stackMembers, stackOf, useTerminalStore } from '../../stores/terminalStore';
import type { ActiveSession, CardState, Project, TaskWithWorkspace } from '../../types';

// xterm cannot construct under jsdom. The stand-in keeps what the cards and the sidebar read.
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
    worktreePath?: string;
    worktreeBranch?: string;
    status: string;
    surface: string;
    chatAgent?: string;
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
      this.ptyId = opts.ptyId as string;
      this.projectPath = opts.projectPath as string;
      this.label = opts.label as string;
      this.taskId = (opts.taskId as number | null) ?? null;
      this.worktreePath = opts.worktreePath as string | undefined;
      this.worktreeBranch = opts.worktreeBranch as string | undefined;
      this.status = (opts.initialStatus as string) ?? 'ready';
      this.surface = (opts.surface as string) ?? 'terminal';
      this.chatAgent = opts.chatAgent as string | undefined;
      if (this.ptyId === 'chat-broken') throw new Error('cannot draw it');
    }
    bindChat(id: string) {
      this.ptyId = id;
      terminalInstances.set(id, this);
    }
    setAgentStatus(status: string) {
      this.status = status;
    }
    openTerminal() {}
    replayBuffer() {}
    suppressResizeDuring() {}
    bind(id: string) {
      this.ptyId = id;
      terminalInstances.set(id, this);
    }
    displayState() {
      const { label, status, taskId, surface, tags, panels, activePanelId, panelFullWidth, diffPanelOpen } = this;
      return {
        label,
        status,
        taskId,
        surface,
        tags,
        panels,
        activePanelId,
        panelFullWidth,
        diffPanelOpen,
        worktreeBranch: this.worktreeBranch ?? null,
      };
    }
    getViewportElement = () => document.createElement('div');
    getActivePanel = () => null;
    focus() {}
    fit() {}
    reattach() {}
    detach() {}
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

function task(taskNumber: number): TaskWithWorkspace {
  return {
    taskNumber,
    name: `Task ${taskNumber}`,
    status: 'in_progress',
    branch: `task-${taskNumber}`,
    createdAt: '2026-12-01T00:00:00Z',
  } as TaskWithWorkspace;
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

const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = scope.IS_REACT_ACT_ENVIRONMENT;
// React's own scheduler, so each store update renders when it would in the app rather than all at once at the end of an act().
beforeEach(() => void (scope.IS_REACT_ACT_ENVIRONMENT = false));
afterEach(() => void (scope.IS_REACT_ACT_ENVIRONMENT = actEnvironment));

beforeEach(() => {
  vi.clearAllMocks();
  useCanvasStore.setState(useCanvasStore.getInitialState(), true);
  useAppStore.setState({ projects, viewByProject: {} });
});

async function reconnect(n: number) {
  terminalInstances.clear();
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useAppStore.getState().select({ kind: 'none' });
  const tasks: Record<string, TaskWithWorkspace[]> = { [PROJECT]: [], [OTHER]: [] };
  const cards: Record<string, CardState> = {};
  const sessions: ActiveSession[] = Array.from({ length: n }, (_, i) => {
    const projectPath = i % 2 ? OTHER : PROJECT;
    tasks[projectPath].push(task(i + 1));
    cards[`pty-${i}`] = { focusedAt: n - i } as CardState;
    return {
      ptyId: `pty-${i}`,
      projectPath,
      command: '',
      label: `Task ${i + 1}`,
      taskId: i + 1,
      worktreePath: `/wt/${i}`,
    };
  });
  const broken = { ptyId: 'pty-broken', projectPath: PROJECT, command: '', label: 'Broken', taskId: 1 };
  vi.mocked(window.api.pty.getActiveSessions).mockResolvedValue([...sessions, broken]);
  vi.mocked(window.api.pty.reconnect).mockImplementation(async (ptyId) => {
    if (ptyId === broken.ptyId) throw new Error('gone');
    return { success: true };
  });
  vi.mocked(window.api.cards.states).mockResolvedValue(cards);
  vi.mocked(window.api.task.getAll).mockImplementation(async (path) => tasks[path] ?? []);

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
  await reconnectOrphanedSessions();
  await settle();
  const reconnectCommits = commits - before;

  let state = useTerminalStore.getState();
  const reconnectedInOrder = state.order;
  const front = state.displayStates[state.order[0]];
  useAppStore.getState().select({ kind: 'terminal', stack: stackOf(front), projectPath: front.projectPath });
  await settle();
  state = useTerminalStore.getState();
  const selection = useAppStore.getState().selection;
  const shown = new Set(selection.kind === 'terminal' ? stackMembers(state, selection.stack) : []);

  // Git status is drawn only on a card, so a terminal off screen getting its status renders nothing.
  const settled = commits;
  for (const id of state.order.filter((id) => !shown.has(id))) {
    useTerminalStore.getState().updateDisplay(id, { gitFileStatus: { files: [] } as never });
  }
  await settle();
  const unseenCommits = commits - settled;
  view.unmount();
  return { api: new Map(api), reconnectCommits, unseenCommits, onScreen: shown.size, reconnectedInOrder };
}

describe('reconnecting to the sessions ouid kept', () => {
  test('one task lookup per project, git status only for what is on screen, last focused first, one that fails left out, and renders that do not grow with it', async () => {
    const small = await reconnect(10);
    const large = await reconnect(50);

    for (const [run, n] of [
      [small, 10],
      [large, 50],
    ] as const) {
      expect(run.reconnectedInOrder).toEqual(Array.from({ length: n }, (_, i) => `pty-${i}`));
      expect(run.api.get('task.getAll')).toBe(2);
      expect(run.api.get('task.getByNumber')).toBeUndefined();
      expect(run.api.get('pty.reconnect')).toBe(n + 1);
      expect(run.api.get('getGitFileStatus') ?? 0).toBeLessThanOrEqual(run.onScreen);
      expect(run.unseenCommits).toBe(0);
    }
    expect(large.reconnectCommits).toBeLessThanOrEqual(small.reconnectCommits);
  });

  test('chats: two calls whatever their number, no agent started or waited on, only the shown transcript read, last focused first, one that fails left out, and renders that do not grow with it', async () => {
    const reconnectChats = async (n: number) => {
      terminalInstances.clear();
      useTerminalStore.setState(useTerminalStore.getInitialState(), true);
      useChatStore.setState({ sessions: {}, cardChats: {} });
      useAppStore.getState().select({ kind: 'none' });
      const cards: Record<string, CardState> = {};
      const chats: CardSession[] = [...Array.from({ length: n }, (_, i) => `chat-${i}`), 'chat-broken'].map((id, i) => {
        cards[id] = { chat: true, focusedAt: n - i } as CardState;
        return {
          live: i % 2 === 0,
          info: {
            id,
            role: 'card',
            label: `Chat ${i}`,
            agent: 'claude',
            agentSessionId: null,
            projectPath: i % 2 ? OTHER : PROJECT,
            cwd: PROJECT,
            worktreePath: null,
            sandbox: null,
            taskId: null,
            status: i % 2 === 0 ? 'idle' : 'exited',
            capabilities: NO_CAPABILITIES,
            models: [],
            efforts: [],
            modes: [],
            commands: [],
          },
        };
      });
      vi.mocked(window.api.chat.listCards).mockResolvedValue(chats);
      vi.mocked(window.api.cards.states).mockResolvedValue(cards);
      // An agent that never comes up.
      vi.mocked(window.api.chat.start).mockReturnValue(new Promise(() => {}));
      vi.mocked(window.api.chat.snapshot).mockImplementation(async (id) => {
        const info = chats.find((chat) => chat.info.id === id)!.info;
        const said = { id: 'said', parentId: null, createdAt: 1, kind: 'assistant_message', status: 'completed' };
        return { info, nodes: [{ ...said, text: `Said in ${id}` }], seq: 1 } as ChatSnapshot;
      });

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
      await reconnectChatSessions();
      await settle();
      const reconnectCommits = commits - before;
      const reconnectedInOrder = useTerminalStore.getState().order;
      const readBeforeShown = api.get('chat.snapshot') ?? 0;

      const front = useTerminalStore.getState().displayStates[reconnectedInOrder[0]];
      useAppStore.getState().select({ kind: 'terminal', stack: stackOf(front), projectPath: front.projectPath });
      await screen.findByText('Said in chat-0');
      const read = vi.mocked(window.api.chat.snapshot).mock.calls.map(([id]) => id);
      view.unmount();
      return { api: new Map(api), reconnectCommits, reconnectedInOrder, readBeforeShown, read };
    };

    const small = await reconnectChats(10);
    const large = await reconnectChats(50);
    for (const [run, n] of [
      [small, 10],
      [large, 50],
    ] as const) {
      expect(run.reconnectedInOrder).toEqual(Array.from({ length: n }, (_, i) => `chat-${i}`));
      expect(run.api.get('chat.listCards')).toBe(1);
      expect(run.api.get('cards.states')).toBe(1);
      expect(run.api.get('chat.start')).toBeUndefined();
      expect(run.readBeforeShown).toBe(0);
      expect(new Set(run.read)).toEqual(new Set(['chat-0']));
    }
    expect(large.reconnectCommits).toBeLessThanOrEqual(small.reconnectCommits);
  });
});
