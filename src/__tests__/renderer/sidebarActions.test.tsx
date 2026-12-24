import { describe, test, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useAppStore } from '../../stores/appStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { loadChatSettings } from '../../services/chatSettings';
import { NO_CAPABILITIES } from '../../chat/model';
import type { SandboxProviderStatus, SandboxSpec } from '../../types';
import {
  ALPHA,
  BRAVO,
  task,
  sandboxByDefault,
  display,
  front,
  cards,
  sidebar,
  section,
  row,
  pinnedRowNow,
  pickView,
  spawn,
  App,
  setUpTwoProjects,
} from './sidebarHarness';

vi.mock('../../components/terminal/terminalReact', async () =>
  (await import('./fakeTerminalReact')).fakeTerminalReact(),
);

setUpTwoProjects();

describe('creating from the sidebar', () => {
  test('a project row makes tasks and shells in that project, and a task row has the menu the board gives it', async () => {
    const ship = await spawn(ALPHA.path, 8);
    await spawn(BRAVO.path);
    render(<App />);
    fireEvent.click(row(section('Projects'), 'Ship it'));
    await waitFor(() => expect(front()).toBe(ship));

    // A task's row has the board card's menu, from its "…" as from right-click: Open shows what it has open.
    act(() => useAppStore.getState().openPage(ALPHA.path, 'board'));
    await waitFor(() => expect(front()).toBeUndefined());
    const shipRow = row(section('Projects'), 'Ship it').closest<HTMLElement>('[data-sidebar-row]')!;
    fireEvent.click(within(shipRow).getByRole('button', { name: 'More for Ship it' }));
    const menu = await waitFor(() => {
      const open = document.querySelector<HTMLElement>('.context-menu--visible');
      if (!open) throw new Error('the menu did not open');
      return open;
    });
    expect(within(menu).getByText('Move to')).toBeTruthy();
    fireEvent.click(within(menu).getByText('Open'));
    await waitFor(() => expect(front()).toBe(ship));
    expect(cards()).toHaveLength(1);
    const second = await spawn(ALPHA.path, 8);

    // A terminal under it can be renamed in place.
    await waitFor(() => expect(document.querySelector('.context-menu')).toBeNull());
    fireEvent.contextMenu(document.querySelector(`[data-sidebar-row][data-pty-id="${second}"]`)!);
    fireEvent.click(await screen.findByText('Rename terminal'));
    const field = await within(section('Projects')).findByLabelText('Name');
    fireEvent.change(field, { target: { value: 'review' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(display(second).label).toBe('review');

    // A task in progress with nothing open stays listed, faint, and wakes into a terminal.
    expect(row(section('Projects'), 'Tidy up').dataset.faint).toBe('true');
    expect(within(section('Projects')).queryByText('Plan it')).toBeNull();
    fireEvent.click(row(section('Projects'), 'Tidy up'));
    await waitFor(() => expect(display(front()!)).toMatchObject({ taskId: 11, projectPath: ALPHA.path }));
    expect(row(section('Projects'), 'Tidy up').dataset.faint).toBeUndefined();

    // A to-do with nothing open waits behind one To do row, whose menu starts the one picked.
    const todos = within(section('Projects')).getByRole('button', { name: /^To do/ });
    expect(todos.textContent).toBe('To do');
    fireEvent.click(todos);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Plan it' }));
    await waitFor(() => expect(display(front()!)).toMatchObject({ taskId: 10, projectPath: ALPHA.path }));
    expect(screen.queryByRole('menu')).toBeNull();

    // A long list gains a field that narrows it word by word, and Enter starts the first left.
    act(() =>
      useAppStore.getState().updateProjectTaskCache(
        BRAVO.path,
        Array.from({ length: 12 }, (_, i) =>
          task({ taskNumber: 20 + i, name: `Chore number ${i}`, status: 'todo', order: i }),
        ),
      ),
    );
    const bravo = document.querySelector<HTMLElement>(`[data-project-path="${BRAVO.path}"]`)!.parentElement!;
    fireEvent.click(within(bravo).getByRole('button', { name: /^To do/ }));
    expect(await screen.findAllByRole('menuitem')).toHaveLength(12);
    fireEvent.change(screen.getByLabelText('Filter to-dos'), { target: { value: 'chore 1' } });
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Chore number 1',
      'Chore number 10',
      'Chore number 11',
    ]);
    fireEvent.keyDown(screen.getByLabelText('Filter to-dos'), { key: 'Enter' });
    await waitFor(() => expect(display(front()!)).toMatchObject({ taskId: 21, projectPath: BRAVO.path }));

    // A project's right-click menu opens a shell there, wherever you are.
    fireEvent.contextMenu(document.querySelector(`[data-project-path="${BRAVO.path}"]`)!);
    fireEvent.click(await screen.findByText('New terminal'));
    await waitFor(() => expect(display(front()!)).toMatchObject({ taskId: null, projectPath: BRAVO.path }));

    // Its + makes a task in the sheet, even over its own board, named for where it goes.
    const alpha = document.querySelector<HTMLElement>(`[data-project-path="${ALPHA.path}"]`)!;
    fireEvent.click(within(alpha).getByLabelText('New task in Alpha'));
    const sheet = await screen.findByTestId('composer-sheet');
    fireEvent.change(sheet.querySelector('textarea')!, { target: { value: 'From the sidebar' } });

    // The sheet names its project and can be pointed at another without losing the draft.
    fireEvent.click(within(sheet).getByLabelText('Project: Alpha'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Bravo' }));
    const moved = await screen.findByTestId('composer-sheet');
    expect(within(moved).getByLabelText('Project: Bravo')).toBeTruthy();
    expect(moved.querySelector('textarea')!.value).toBe('From the sidebar');
    fireEvent.keyDown(document, { key: 'Enter', metaKey: true, ctrlKey: true });
    await waitFor(() => expect(window.api.task.create).toHaveBeenCalledWith(BRAVO.path, 'From the sidebar', undefined));
  });
});

describe('opening a task as a chat', () => {
  test('Open in a sandbox starts a chat there rather than resuming one on the host', async () => {
    vi.mocked(window.api.sandbox.status).mockResolvedValue([
      { providerId: 'nono', available: true } satisfies SandboxProviderStatus,
    ]);
    vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) =>
      key === 'chat:enabled'
        ? '1'
        : key === `chat:taskStart:${ALPHA.path}`
          ? JSON.stringify({ surface: 'chat' })
          : undefined,
    );
    const snapshot = (id: string, sandbox: SandboxSpec | null) => ({
      info: {
        id,
        agent: 'claude' as const,
        agentSessionId: null,
        projectPath: ALPHA.path,
        cwd: '/wt/8',
        worktreePath: '/wt/8',
        sandbox,
        taskId: 8,
        status: 'idle' as const,
        capabilities: NO_CAPABILITIES,
        models: [],
        efforts: [],
        modes: [],
        commands: [],
      },
      nodes: [],
      seq: 0,
    });
    vi.mocked(window.api.chat.latestForTask).mockResolvedValue(snapshot('host-chat', null));
    vi.mocked(window.api.chat.start).mockImplementation(async (options) =>
      snapshot(options.id ?? 'new', options.sandbox === 'nono' ? { provider: 'nono', settings: ALPHA.path } : null),
    );
    await loadChatSettings();
    await spawn(ALPHA.path, 8);
    render(<App />);

    fireEvent.contextMenu(row(section('Projects'), 'Ship it'));
    const menu = await waitFor(() => {
      const open = document.querySelector<HTMLElement>('.context-menu--visible');
      if (!open) throw new Error('the menu did not open');
      return open;
    });
    fireEvent.click(within(menu).getByText('Open in Sandbox'));
    await waitFor(() => expect(window.api.chat.start).toHaveBeenCalled());
    const started = vi.mocked(window.api.chat.start).mock.calls[0][0];
    expect(started).toMatchObject({ taskId: 8, sandbox: 'nono' });
    expect(started.id).not.toBe('host-chat');

    vi.mocked(window.api.globalSettings.get).mockResolvedValue(undefined);
    vi.mocked(window.api.chat.latestForTask).mockResolvedValue(null);
    vi.mocked(window.api.sandbox.status).mockResolvedValue([]);
    await loadChatSettings();
  });
});

describe('a chat on a project', () => {
  test("opens from the title bar in the task in front, or in the project's checkout with no task, where its terminals run", async () => {
    sandboxByDefault(ALPHA.path);
    vi.mocked(window.api.chat.start).mockImplementation(async (options) => ({
      info: {
        id: options.id ?? 'new',
        label: options.label,
        agent: 'claude' as const,
        agentSessionId: null,
        projectPath: options.projectPath,
        cwd: options.cwd,
        worktreePath: null,
        sandbox: { provider: 'nono', settings: ALPHA.path },
        taskId: null,
        status: 'idle' as const,
        capabilities: NO_CAPABILITIES,
        models: [],
        efforts: [],
        modes: [],
        commands: [],
      },
      nodes: [],
      seq: 0,
    }));
    await spawn(ALPHA.path, 9);
    await spawn(ALPHA.path);
    render(<App />);
    fireEvent.click(row(section('Projects'), 'Write docs'));
    await waitFor(() => expect(cards()).toHaveLength(1));

    // Only while Chat is on.
    act(() => useHomeChatStore.getState().setEnabled(false));
    expect(screen.queryByRole('button', { name: 'New task chat' })).toBeNull();
    act(() => useHomeChatStore.getState().setEnabled(true));
    fireEvent.click(screen.getByRole('button', { name: 'New task chat' }));
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(vi.mocked(window.api.chat.start).mock.calls[0][0]).toMatchObject({
      projectPath: ALPHA.path,
      cwd: '/wt/9',
      taskId: 9,
      sandbox: 'nono',
    });
    expect(display(front()!)).toMatchObject({ taskId: 9, surface: 'chat' });

    vi.mocked(window.api.chat.start).mockClear();
    fireEvent.click(row(section('Projects'), 'Shell'));
    await waitFor(() => expect(cards()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'New project chat' }));

    await waitFor(() => expect(window.api.chat.start).toHaveBeenCalled());
    expect(vi.mocked(window.api.chat.start).mock.calls[0][0]).toMatchObject({
      projectPath: ALPHA.path,
      cwd: ALPHA.path,
      taskId: null,
      sandbox: 'nono',
      label: 'New chat',
    });
    const chat = front()!;
    expect(display(chat)).toMatchObject({ taskId: null, projectPath: ALPHA.path, surface: 'chat' });
    expect(cards()).toHaveLength(2);
    // A chat is not a process to watch: its row marks only work under way.
    const chatRow = () => row(section('Projects'), 'New chat');
    expect(chatRow().querySelector('[data-status]')).toBeNull();
    act(() => useTerminalStore.getState().updateDisplay(chat, { status: 'thinking' }));
    expect(chatRow().querySelector('[data-status="thinking"]')).toBeTruthy();
    act(() => useTerminalStore.getState().updateDisplay(chat, { status: 'ready' }));
    // Stacked with a terminal, the menu names both as what they are; alone, it is a session's own, and closes it.
    fireEvent.contextMenu(chatRow());
    expect(await screen.findByText('Close 1 chat, 1 terminal')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(document.querySelector('.context-menu')).toBeNull());
    fireEvent.click(chatRow());
    await waitFor(() => expect(cards()).toHaveLength(1));
    fireEvent.contextMenu(chatRow());
    const menu = await waitFor(() => document.querySelector<HTMLElement>('.context-menu')!);
    expect(within(menu).getByText('Rename')).toBeTruthy();
    expect(within(menu).getByText('Tag')).toBeTruthy();
    fireEvent.click(within(menu).getByText('Close'));
    await waitFor(() => expect(display(chat)).toBeUndefined());

    // The project's menu offers one too, beside its terminals, and in each sandbox that can run.
    vi.mocked(window.api.chat.start).mockClear();
    vi.mocked(window.api.globalSettings.get).mockResolvedValue(undefined);
    fireEvent.contextMenu(document.querySelector(`[data-project-path="${ALPHA.path}"]`)!);
    fireEvent.click(await screen.findByText('New sandbox chat'));
    await waitFor(() => expect(window.api.chat.start).toHaveBeenCalled());
    expect(vi.mocked(window.api.chat.start).mock.calls[0][0]).toMatchObject({ taskId: null, sandbox: 'nono' });
    fireEvent.contextMenu(document.querySelector(`[data-project-path="${ALPHA.path}"]`)!);
    const projectMenu = await waitFor(() => document.querySelector<HTMLElement>('.context-menu')!);
    expect(within(projectMenu).getByText('New chat')).toBeTruthy();

    act(() => useHomeChatStore.getState().setEnabled(false));
    vi.mocked(window.api.globalSettings.get).mockResolvedValue(undefined);
    vi.mocked(window.api.sandbox.status).mockResolvedValue([]);
  });
  test('pinned, it moves up into the band in pin order under its project avatar, and unpinned goes back first under its project', async () => {
    const card = await spawn(BRAVO.path);
    act(() => useTerminalStore.getState().updateDisplay(card, { surface: 'chat', label: 'Spectre' }));
    const before = useHomeChatStore.getState();
    const pins = (pinnedIds: string[]) => {
      act(() => useHomeChatStore.setState({ pinnedIds }));
      return { currentId: 'pricing', chats: useHomeChatStore.getState().chats, pinnedIds, following: {} };
    };
    vi.mocked(window.api.homeChat.pin).mockImplementation(async (id) =>
      pins([...useHomeChatStore.getState().pinnedIds, id]),
    );
    vi.mocked(window.api.homeChat.unpin).mockImplementation(async (id) =>
      pins(useHomeChatStore.getState().pinnedIds.filter((pin) => pin !== id)),
    );
    act(() =>
      useHomeChatStore.setState({
        enabled: true,
        currentId: 'pricing',
        chats: [{ id: 'pricing', title: 'Pricing questions', createdAt: '', activeAt: 1, working: false }],
        pinnedIds: ['pricing'],
      }),
    );
    render(<App />);
    const band = () => within(sidebar()).getByRole('group', { name: 'Pinned chats' });
    const inBand = () => [...band().querySelectorAll('[data-pinned]')].map((el) => el.textContent ?? '');
    const bravoRows = () =>
      within(section('Projects'))
        .queryAllByRole('button')
        .map((b) => b.textContent ?? '')
        .filter((text) => text.includes('Spectre') || text.includes('Pricing page'));
    expect(bravoRows()[0]).toContain('Spectre');

    const menuOf = async (el: HTMLElement) => {
      fireEvent.contextMenu(el);
      return waitFor(() => document.querySelector<HTMLElement>('.context-menu')!);
    };
    fireEvent.click(within(await menuOf(row(section('Projects'), 'Spectre'))).getByText('Pin to top'));
    await waitFor(() => expect(window.api.homeChat.pin).toHaveBeenCalledWith(card));
    await waitFor(() => expect(inBand()).toHaveLength(2));
    expect(inBand()[0]).toContain('Pricing questions');
    expect(inBand()[1]).toContain('Spectre');
    const pinnedRow = band().querySelector<HTMLElement>(`[data-chat="${card}"]`)!;
    expect(within(pinnedRow).getByText('B')).toBeTruthy();
    expect(within(section('Projects')).queryByText('Spectre')).toBeNull();
    await pickView('Chats');
    expect(within(section('Chats')).queryByText('Spectre')).toBeNull();

    // With Chat off there is no band, and the chat is back in its place.
    act(() => useHomeChatStore.setState({ enabled: false }));
    expect(within(sidebar()).queryByRole('group', { name: 'Pinned chats' })).toBeNull();
    await pickView('Projects');
    expect(bravoRows()[0]).toContain('Spectre');
    act(() => useHomeChatStore.setState({ enabled: true }));

    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.mouseDown(document.body);
    const menu = await menuOf(within(pinnedRowNow(card)).getByText('Spectre', { selector: 'span' }));
    fireEvent.click(within(menu).getByText('Unpin'));
    await waitFor(() => expect(window.api.homeChat.unpin).toHaveBeenCalledWith(card));
    await waitFor(() => expect(inBand()).toEqual([expect.stringContaining('Pricing questions')]));
    expect(bravoRows()[0]).toContain('Spectre');
    expect(bravoRows()[1]).toContain('Pricing page');
    act(() => useHomeChatStore.setState(before, true));
  });
});
