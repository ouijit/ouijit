import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ManagedTasks } from '../../components/chat/ManagedTasks';
import { useAppStore } from '../../stores/appStore';
import { useChatStore } from '../../stores/chatStore';
import { NO_CAPABILITIES, type ChatSessionInfo } from '../../chat/model';
import { DEFAULT_DISPLAY_STATE, useTerminalStore, type TerminalDisplayState } from '../../stores/terminalStore';
import { listenForHomeChat, useHomeChatStore } from '../../stores/homeChatStore';
import { listenForResync } from '../../services/serverResync';
import type { Project, TaskWithWorkspace } from '../../types';

// xterm cannot construct under jsdom; nothing here opens a terminal.
vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  resolveTerminalLabel: () => 'Shell',
  refreshTerminalsGitStatus: vi.fn(),
  refreshTerminalGitStatus: vi.fn(),
  hydrateTerminalFont: vi.fn(),
}));

const APP = '/code/app';
const SITE = '/code/site';
const CHAT = 'home-1';

const task = (taskNumber: number, name: string, status: TaskWithWorkspace['status']) =>
  ({ taskNumber, name, status, createdAt: '' }) as TaskWithWorkspace;

function seed(ptyId: string, over: Partial<TerminalDisplayState>): void {
  useTerminalStore.getState().addTerminal(over.projectPath ?? APP, ptyId, { ...DEFAULT_DISPLAY_STATE, ptyId, ...over });
}

const follow = (...refs: [string, number][]) =>
  act(() =>
    useHomeChatStore.setState({
      following: { [CHAT]: refs.map(([projectPath, taskNumber]) => ({ projectPath, taskNumber })) },
    }),
  );

beforeEach(() => {
  useTerminalStore.setState({ displayStates: {}, terminalsByProject: {}, order: [] });
  useAppStore.setState({
    projects: [{ path: APP, name: 'App' } as never, { path: SITE, name: 'Site' } as never],
    taskCacheByProject: {
      [APP]: [
        task(12, 'Fix session timeout', 'in_progress'),
        task(14, 'Ship it', 'done'),
        task(16, 'Write the docs', 'in_progress'),
      ],
      [SITE]: [task(3, 'Pricing page', 'in_review')],
    },
    selection: { kind: 'chat' } as never,
  });
});

describe('what a chat follows, above its composer', () => {
  test('fold to one line marked by what is thinking, open to the sidebar rows, and leave once done', () => {
    seed('fix', { taskId: 12, status: 'thinking' });
    seed('docs', { taskId: 16, status: 'ready' });
    seed('pricing', { projectPath: SITE, taskId: 3, status: 'ready' });
    act(() => useTerminalStore.getState().updateDisplay('pricing', { status: 'thinking' }));
    follow([APP, 12], [APP, 14], [APP, 16], [SITE, 3]);
    render(<ManagedTasks conversation={CHAT} />);
    const bar = () => screen.getByLabelText('Following');
    const thinking = (scope: HTMLElement) => !!within(scope).queryByRole('img', { name: 'Thinking' });

    // Folded: a count and the thinking glyph, the done task already gone from it.
    expect(screen.getByRole('button', { name: /^3 tasks/ })).toBeTruthy();
    expect(thinking(bar())).toBe(true);
    expect(screen.queryByText('Fix session timeout')).toBeNull();

    // Opened: each task as the sidebar's Tasks view shows it, led by its project's avatar, with no project name beside it.
    fireEvent.click(screen.getByRole('button', { name: /^3 tasks/ }));
    const rows = [...bar().querySelectorAll<HTMLElement>('[data-sidebar-row]')];
    expect(rows.map((row) => row.textContent)).toEqual(['AFix session timeout', 'AWrite the docs', 'SPricing page']);
    expect(rows.map(thinking)).toEqual([true, false, true]);

    // A row opens the task's card.
    fireEvent.click(within(rows[1]).getByText('Write the docs'));
    expect(useAppStore.getState().selection).toMatchObject({ kind: 'terminal', projectPath: APP });
    expect(useTerminalStore.getState().order[0]).toBe('docs');

    // One left: just its row, no count.
    follow([APP, 16]);
    expect(screen.queryByRole('button', { name: /tasks$/ })).toBeNull();
    expect(bar().querySelectorAll('[data-sidebar-row]')).toHaveLength(1);

    // None: nothing above the composer.
    follow();
    expect(screen.queryByLabelText('Following')).toBeNull();
  });

  test('show a project chat it follows beside its tasks once it has a first message, open it, and unfollow either from the row menu', async () => {
    seed('planner', { projectPath: SITE, label: 'Plan the launch', surface: 'chat', status: 'thinking' });
    seed('blank', { projectPath: SITE, label: 'New chat', surface: 'chat', status: 'ready' });
    act(() =>
      useHomeChatStore.setState({
        following: {
          [CHAT]: [
            { projectPath: APP, taskNumber: 12 },
            { chat: 'planner', projectPath: SITE, label: 'Untitled' },
            { chat: 'blank', projectPath: SITE, label: 'New chat' },
          ],
        },
      }),
    );
    render(<ManagedTasks conversation={CHAT} />);
    fireEvent.click(screen.getByRole('button', { name: /^2 tasks and chats/ }));
    const rows = () => [...screen.getByLabelText('Following').querySelectorAll<HTMLElement>('[data-sidebar-row]')];
    // The chat goes by the name its card shows, led by its project's avatar under the bubble, as the sidebar does;
    // one opened with nothing sent to it yet is not listed until its first message names it.
    expect(rows().map((row) => row.textContent)).toEqual(['AFix session timeout', 'SPlan the launch, chat']);
    act(() => useTerminalStore.getState().updateDisplay('blank', { label: 'Sketch the pricing page' }));
    expect(rows().map((row) => row.textContent)).toContain('SSketch the pricing page, chat');
    act(() => useTerminalStore.getState().updateDisplay('blank', { label: 'New chat' }));
    expect(within(rows()[1]).getByRole('img', { name: 'Thinking' })).toBeTruthy();

    fireEvent.click(within(rows()[1]).getByText('Plan the launch'));
    expect(useAppStore.getState().selection).toMatchObject({ kind: 'terminal', projectPath: SITE });

    fireEvent.contextMenu(rows()[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Unfollow' }));
    await waitFor(() => expect(window.api.chat.unfollow).toHaveBeenCalledWith('planner'));
    fireEvent.keyDown(within(rows()[0]).getByText('Fix session timeout'), {
      key: 'F10',
      shiftKey: true,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Unfollow' }));
    await waitFor(() => expect(window.api.chat.unfollow).toHaveBeenCalledWith(`${APP}#12`));
  });

  test('mark only thinking and set what wants you in bold, as the sidebar does, whatever else the chat reports', () => {
    seed('fix', { taskId: 12, status: 'thinking', statusSince: 2, lastViewedAt: 1 });
    follow([APP, 12]);
    act(() =>
      useChatStore.getState().adopt({
        info: {
          id: 'fix',
          agent: 'claude',
          agentSessionId: null,
          projectPath: APP,
          cwd: APP,
          worktreePath: null,
          sandbox: null,
          taskId: 12,
          status: 'idle',
          capabilities: NO_CAPABILITIES,
          models: [],
          efforts: [],
          modes: [],
          commands: [],
          background: [{ id: 'a', kind: 'shell', description: 'a', startedAt: 1 }],
          usage: { contextTokens: 126_000, contextWindow: 200_000 },
        } as ChatSessionInfo,
        nodes: [],
        seq: 0,
      }),
    );
    render(<ManagedTasks conversation={CHAT} />);
    const row = () => screen.getByLabelText('Following').querySelector<HTMLElement>('[data-sidebar-row]')!;
    const title = () => within(row()).getByText('Fix session timeout', { selector: 'span' });

    expect(within(row()).getByRole('img', { name: 'Thinking' })).toBeTruthy();
    expect(title().style.fontWeight).toBe('');

    act(() => useTerminalStore.getState().updateDisplay('fix', { status: 'ready', statusSince: 3 }));
    expect(within(row()).queryByRole('img')).toBeNull();
    expect(title().style.fontWeight).toBe('600');
    expect(row().textContent).toBe('AFix session timeout, unread');
  });

  test('come back once ouid does, with what it follows now, though its tasks failed to load while ouid was away', async () => {
    const projects = [
      { path: APP, name: 'App' },
      { path: SITE, name: 'Site' },
    ] as Project[];
    const tasks: Record<string, TaskWithWorkspace[]> = {
      [APP]: [task(12, 'Fix session timeout', 'in_progress')],
      [SITE]: [task(3, 'Pricing page', 'in_review')],
    };
    let up = false;
    const away = () => Promise.reject(new Error('lost ouid'));
    vi.mocked(window.api.task.getAll).mockImplementation((path) => (up ? Promise.resolve(tasks[path] ?? []) : away()));
    vi.mocked(window.api.getProjects).mockImplementation(() => (up ? Promise.resolve(projects) : away()));
    vi.mocked(window.api.homeChat.list).mockImplementation(() =>
      up
        ? Promise.resolve({
            currentId: CHAT,
            chats: [],
            following: {
              [CHAT]: [
                { projectPath: APP, taskNumber: 12 },
                { projectPath: SITE, taskNumber: 3 },
              ],
            },
          })
        : away(),
    );
    listenForHomeChat();
    listenForResync();
    const reconnected = vi.mocked(window.api.onOuidReconnected).mock.lastCall![0];

    // The launch's listing failed, and so did the strip's own try at the project's tasks.
    act(() => useAppStore.setState({ taskCacheByProject: {} }));
    await act(() => useAppStore.getState().loadHomeRecents());
    follow([APP, 12]);
    render(<ManagedTasks conversation={CHAT} />);
    await waitFor(() => expect(window.api.task.getAll).toHaveBeenCalledWith(APP));
    expect(screen.queryByLabelText('Following')).toBeNull();

    // Back: the task it followed all along, and the one followed while the window was not listening.
    up = true;
    await act(async () => reconnected());
    fireEvent.click(await screen.findByRole('button', { name: /^2 tasks/ }));
    expect(
      [...screen.getByLabelText('Following').querySelectorAll('[data-sidebar-row]')].map((row) => row.textContent),
    ).toEqual(['AFix session timeout', 'SPricing page']);

    vi.mocked(window.api.task.getAll).mockResolvedValue([]);
    vi.mocked(window.api.getProjects).mockResolvedValue([]);
    vi.mocked(window.api.homeChat.list).mockResolvedValue({ currentId: '', chats: [], following: {} });
  });
});
