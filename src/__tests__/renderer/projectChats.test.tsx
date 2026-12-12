import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { MainView } from '../../components/MainView';
import { ConfirmPrompts } from '../../components/dialogs/ConfirmDialog';
import { listRestorable, restoreProjectChats } from '../../components/terminal/sessionRestore';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { useAppStore } from '../../stores/appStore';
import { useChatStore } from '../../stores/chatStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useProjectStore } from '../../stores/projectStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { useUIStore } from '../../stores/uiStore';
import { listenForWantedChats } from '../../components/chat/chatActions';
import {
  NO_CAPABILITIES,
  type CardChatSummary,
  type ChatNode,
  type ChatSessionInfo,
  type ChatSnapshot,
} from '../../chat/model';
import type { ChatStartOptions } from '../../chat/startOptions';
import type { LastSessionSnapshot, SnapshotTerminal } from '../../types';

// xterm cannot construct under jsdom. The stand-in keeps what the cards and the sidebar read.
vi.mock('../../components/terminal/terminalReact', async () => {
  const { terminalInstances } = await vi.importActual<typeof import('../../components/terminal/terminalRegistry')>(
    '../../components/terminal/terminalRegistry',
  );
  class FakeTerminal {
    ptyId: string;
    projectPath: string;
    label: string;
    taskId: number | null;
    surface: string;
    panels = [];
    activePanelId = null;
    panelFullWidth = true;
    panelSplitRatio = 0.5;
    diffPanelOpen = false;
    runnerChildren = new Map();
    isRunner = false;
    tags: string[] = [];
    constructor(opts: Record<string, unknown>) {
      this.ptyId = opts.ptyId as string;
      this.projectPath = opts.projectPath as string;
      this.label = opts.label as string;
      this.taskId = (opts.taskId as number | null) ?? null;
      this.surface = (opts.surface as string) ?? 'terminal';
    }
    getViewportElement = () => document.createElement('div');
    getActivePanel = () => null;
    focus() {}
    fit() {}
    refreshGitStatus() {}
    bindChat() {}
    setAgentStatus() {}
    setProjectNameGetter() {}
    setTags(tags: string[]) {
      this.tags = tags;
    }
    syncPanels() {}
    pushDisplayState() {}
    dispose() {
      if (this.surface === 'chat') void window.api.chat.stop(this.ptyId);
      terminalInstances.delete(this.ptyId);
    }
  }
  return {
    OuijitTerminal: FakeTerminal,
    resolveTerminalLabel: () => 'Shell',
    refreshTerminalsGitStatus: vi.fn(),
    refreshTerminalGitStatus: vi.fn(),
    hydrateTerminalFont: vi.fn(),
  };
});

const ALPHA = { path: '/code/alpha', name: 'Alpha' };
const ID = 'pty-sketch';
const ASKED = 'Sketch the release checklist';

const node = (partial: Partial<ChatNode> & { kind: ChatNode['kind']; id: string }): ChatNode =>
  ({ parentId: null, createdAt: 1, ...partial }) as ChatNode;

/**
 * The main process's sessions as the chat API sees them: stored ones answer a
 * snapshot as the agent left them, and only a start makes one live.
 */
function fakeHost() {
  const info: ChatSessionInfo = {
    id: ID,
    role: 'card',
    label: 'New chat',
    agent: 'codex',
    agentSessionId: 'thread-1',
    projectPath: ALPHA.path,
    cwd: ALPHA.path,
    worktreePath: null,
    sandbox: null,
    taskId: null,
    status: 'exited',
    capabilities: NO_CAPABILITIES,
    models: [],
    efforts: [],
    modes: [],
    commands: [],
  };
  const stored: ChatSnapshot = {
    info,
    nodes: [
      node({ kind: 'user_message', id: 'u1', text: ASKED, attachments: [], delivery: 'prompt' }),
      node({ kind: 'assistant_message', id: 'a1', text: 'Tag, notes, smoke test.', status: 'completed' }),
    ],
    seq: 4,
  };
  const state = { live: false, trashed: false };
  const summary: CardChatSummary = {
    id: ID,
    taskId: null,
    agent: 'codex',
    sandbox: null,
    firstMessage: ASKED,
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const snapshot = (): ChatSnapshot => ({ ...stored, info: { ...info, status: state.live ? 'idle' : 'exited' } });
  vi.mocked(window.api.chat.snapshot).mockImplementation(async (id) =>
    id === ID && !state.trashed ? snapshot() : null,
  );
  vi.mocked(window.api.chat.start).mockImplementation(async (options: ChatStartOptions) => {
    if (options.id !== ID) throw new Error('unknown session');
    state.live = true;
    return snapshot();
  });
  vi.mocked(window.api.chat.stop).mockImplementation(async () => {
    state.live = false;
  });
  vi.mocked(window.api.chat.cardChats).mockImplementation(async (path) =>
    path === ALPHA.path && !state.trashed ? [summary] : [],
  );
  vi.mocked(window.api.chat.trash).mockImplementation(async () => {
    state.live = false;
    state.trashed = true;
  });
  vi.mocked(window.api.chat.restore).mockImplementation(async () => {
    state.trashed = false;
  });
  return state;
}

function snapshotAtQuit(): LastSessionSnapshot {
  const base = { worktreePath: null, worktreeBranch: null, isActiveInProject: false, ui: { panels: [] } };
  const terminals = [
    { ...base, ptyId: ID, projectPath: ALPHA.path, taskNumber: null, surface: 'chat', chatAgent: 'codex' },
    { ...base, ptyId: 'pty-old-shell', projectPath: ALPHA.path, taskNumber: null, label: 'Shell' },
  ].map((t, i) => ({ label: null, ordinalInProject: i, recencyRank: i, ...t }) as SnapshotTerminal);
  return { version: 1, capturedAt: '', activeProjectPath: ALPHA.path, terminals, views: {} };
}

const chatRow = () => document.querySelector<HTMLElement>(`[data-sidebar-row][data-pty-id="${ID}"]`);
const projectRow = () => document.querySelector<HTMLElement>(`[data-project-path="${ALPHA.path}"]`)!;

beforeEach(() => {
  vi.clearAllMocks();
  terminalInstances.clear();
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useUIStore.setState(useUIStore.getInitialState(), true);
  useChatStore.setState({ sessions: {}, cardChats: {} });
  useProjectStore.setState({ toasts: [] });
  useHomeChatStore.setState({ enabled: true });
  useAppStore.setState({ projects: [ALPHA], taskCacheByProject: { [ALPHA.path]: [] }, viewByProject: {} });
  useAppStore.getState().select({ kind: 'none' });
});

describe("a project's chats", () => {
  test('come back at launch without their agent, which starts once one is opened; closed, one is among Earlier chats', async () => {
    const host = fakeHost();

    // Relaunch: the chat comes back on its own, and only the shell is left to the resume banner.
    const snapshot = snapshotAtQuit();
    await act(() => restoreProjectChats(snapshot));
    expect((await listRestorable(snapshot)).map((e) => e.source.ptyId)).toEqual(['pty-old-shell']);
    render(
      <>
        <Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />
        <MainView />
        <ConfirmPrompts />
      </>,
    );
    expect(chatRow()).not.toBeNull();
    expect(window.api.chat.start).not.toHaveBeenCalled();
    expect(host.live).toBe(false);

    // Something it follows has news for it: its agent starts without it being opened, to take it.
    listenForWantedChats();
    const [wanted] = vi.mocked(window.api.chat.onWanted).mock.calls.at(-1)!;
    act(() => wanted(ID));
    await waitFor(() =>
      expect(window.api.chat.start).toHaveBeenCalledWith(
        expect.objectContaining({ id: ID, agent: 'codex', eager: true }),
      ),
    );
    expect(host.live).toBe(true);
    vi.mocked(window.api.chat.start).mockClear();

    // Opened, it shows what was said, its agent already running.
    fireEvent.click(chatRow()!);
    expect(await screen.findByText('Tag, notes, smoke test.')).toBeTruthy();
    expect(window.api.chat.start).not.toHaveBeenCalled();
    expect(host.live).toBe(true);

    // Closed, it leaves the sidebar and stops, and the project's menu offers it again.
    fireEvent.contextMenu(chatRow()!);
    fireEvent.click(await screen.findByText('Close'));
    await waitFor(() => expect(chatRow()).toBeNull());
    expect(host.live).toBe(false);
    fireEvent.contextMenu(projectRow());
    fireEvent.mouseEnter((await screen.findByText('Earlier chats')).closest('div')!);
    fireEvent.click(await screen.findByText(ASKED));
    await waitFor(() => expect(chatRow()).not.toBeNull());
    expect(host.live).toBe(true);
    expect(await screen.findByText('Tag, notes, smoke test.')).toBeTruthy();
    expect(vi.mocked(window.api.chat.start).mock.calls.every(([options]) => options.id === ID)).toBe(true);
  });

  test('Delete asks first, moves it to the trash, and Undo puts it back among Earlier chats', async () => {
    const host = fakeHost();
    await act(() => restoreProjectChats(snapshotAtQuit()));
    render(
      <>
        <Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />
        <MainView />
        <ConfirmPrompts />
      </>,
    );
    fireEvent.click(chatRow()!);
    await screen.findByText('Tag, notes, smoke test.');

    fireEvent.contextMenu(chatRow()!);
    fireEvent.click(await screen.findByText('Delete'));
    expect(await screen.findByText(`Move “${ASKED}” to the trash?`)).toBeTruthy();
    expect(window.api.chat.trash).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('dialog-confirm'));
    await waitFor(() => expect(chatRow()).toBeNull());
    expect(window.api.chat.trash).toHaveBeenCalledWith(ID);
    expect(host).toEqual({ live: false, trashed: true });
    fireEvent.contextMenu(projectRow());
    await screen.findByText('New chat');
    expect(screen.queryByText('Earlier chats')).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });

    const undo = useProjectStore.getState().toasts.find((t) => t.actionLabel === 'Undo');
    expect(undo?.message).toBe('Conversation moved to trash');
    await act(async () => undo!.onAction!());
    expect(window.api.chat.restore).toHaveBeenCalledWith(ID);
    expect(host.trashed).toBe(false);
    fireEvent.contextMenu(projectRow());
    fireEvent.mouseEnter((await screen.findByText('Earlier chats')).closest('div')!);
    expect(await screen.findByText(ASKED)).toBeTruthy();
  });
});
