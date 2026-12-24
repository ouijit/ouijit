import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { MainView } from '../../components/MainView';
import { TitleBar } from '../../components/TitleBarReact';
import { CommandPalette } from '../../components/CommandPalette';
import { useTerminalShortcuts } from '../../components/terminal/terminalShortcuts';
import { addProjectTerminal } from '../../components/terminal/terminalActions';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { useAppStore } from '../../stores/appStore';
import { hydrateUIPreferences, useUIStore } from '../../stores/uiStore';
import {
  DEFAULT_DISPLAY_STATE,
  stackFrom,
  tagUnit,
  terminalUnit,
  useTerminalStore,
  type TerminalDisplayState,
} from '../../stores/terminalStore';
import { useCanvasStore } from '../../stores/canvasStore';
import { useExperimentalStore } from '../../stores/experimentalStore';
import { useProjectStore } from '../../stores/projectStore';
import { DEFAULT_EXPERIMENTAL_FLAGS } from '../../experimentalFlags';
import { useWaitingStore } from '../../stores/waitingStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useChatStore } from '../../stores/chatStore';
import { loadChatSettings } from '../../services/chatSettings';
import { NO_CAPABILITIES } from '../../chat/model';
import type {
  GitFileStatus,
  PtySpawnOptions,
  SandboxProviderStatus,
  SandboxSpec,
  TaskWithWorkspace,
} from '../../types';

// xterm cannot construct under jsdom. The stand-in keeps the state the cards
// read and spawns through the mocked IPC, so everything above it is real.
vi.mock('../../components/terminal/terminalReact', () => {
  class FakeTerminal {
    ptyId: string;
    projectPath: string;
    label: string;
    taskId: number | null;
    worktreePath?: string;
    panels: { id: string; kind: string }[] = [];
    activePanelId: string | null = null;
    panelFullWidth = true;
    diffPanelOpen = false;
    runnerChildren = new Map();
    isRunner = false;
    xterm = { focus: () => {}, cols: 80, rows: 24, write: () => {} };
    tags: string[] = [];
    surface = 'terminal';
    focus() {
      this.xterm.focus();
    }
    constructor(opts: Record<string, unknown>) {
      this.ptyId = (opts.ptyId as string) ?? `placeholder-${Math.random()}`;
      this.projectPath = opts.projectPath as string;
      this.label = opts.label as string;
      this.taskId = (opts.taskId as number | null) ?? null;
      this.worktreePath = opts.worktreePath as string | undefined;
    }
    async spawnPty(options: PtySpawnOptions) {
      const result = await window.api.pty.spawn(options);
      useTerminalStore.getState().rekeyTerminal(this.ptyId, result.ptyId!);
      this.ptyId = result.ptyId!;
      return this.ptyId;
    }
    getViewportElement = () => document.createElement('div');
    getActivePanel = () => null;
    setTags(tags: string[]) {
      this.tags = tags;
      useTerminalStore.getState().updateDisplay(this.ptyId, { tags });
    }
    toggleDiffPanel() {}
    openTerminal() {}
    reattach() {}
    detach() {}
    fit() {}
    bind() {}
    refreshGitStatus() {}
    bindChat() {}
    setAgentStatus() {}
    setProjectNameGetter() {}
    suppressResizeDuring() {}
    dispose() {}
  }
  return {
    OuijitTerminal: FakeTerminal,
    resolveTerminalLabel: (taskName?: string | null, branch?: string, fallback?: string) =>
      taskName || branch || fallback || 'Shell',
    refreshTerminalsGitStatus: vi.fn(),
    refreshTerminalGitStatus: vi.fn(),
    hydrateTerminalFont: vi.fn(),
  };
});

const ALPHA = { path: '/code/alpha', name: 'Alpha' };
const BRAVO = { path: '/code/bravo', name: 'Bravo' };
const HOME = '/Users/test';

function task(over: Partial<TaskWithWorkspace>): TaskWithWorkspace {
  return { taskNumber: 1, name: 'Task', status: 'in_progress', order: 0, createdAt: '2026-10-01T00:00:00Z', ...over };
}

const TASKS: Record<string, TaskWithWorkspace[]> = {
  [ALPHA.path]: [
    task({ taskNumber: 8, name: 'Ship it', status: 'in_progress', order: 1, branch: 't-8', worktreePath: '/wt/8' }),
    task({ taskNumber: 9, name: 'Write docs', status: 'in_review', order: 0, branch: 't-9', worktreePath: '/wt/9' }),
    task({ taskNumber: 10, name: 'Plan it', status: 'todo', order: 0 }),
    task({ taskNumber: 11, name: 'Tidy up', status: 'in_progress', order: 0, branch: 't-11', worktreePath: '/wt/11' }),
  ],
  [BRAVO.path]: [task({ taskNumber: 3, name: 'Pricing page', branch: 't-3', worktreePath: '/wt/3' })],
};

let spawned: string[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1_000_000);
  terminalInstances.clear();
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useUIStore.setState(useUIStore.getInitialState(), true);
  useAppStore.setState({ projects: [ALPHA, BRAVO], taskCacheByProject: { ...TASKS }, viewByProject: {} });
  useCanvasStore.setState({ canvasByProject: {} });
  useProjectStore.getState().setTerminalLayout('stack');
  useExperimentalStore.setState({ flagsByProject: {} });
  vi.mocked(window.api.sandbox.status).mockResolvedValue([]);
  vi.mocked(window.api.globalSettings.get).mockResolvedValue(undefined);
  vi.mocked(window.api.hooks.get).mockResolvedValue({});
  useAppStore.getState().select({ kind: 'none' });
  spawned = [];
  vi.mocked(window.api.task.getAll).mockImplementation(async (path) => TASKS[path] ?? []);
  vi.mocked(window.api.task.getByNumber).mockImplementation(
    async (path, n) => TASKS[path]?.find((t) => t.taskNumber === n) ?? null,
  );
  vi.mocked(window.api.task.checkWorktree).mockImplementation(async (_path, n) => ({
    status: 'present',
    worktreePath: `/wt/${n}`,
  }));
  vi.mocked(window.api.pty.spawn).mockImplementation(async (options) => {
    const ptyId = options.ptyId ?? `pty-${spawned.length + 1}`;
    spawned.push(ptyId);
    return { success: true, ptyId };
  });
});

afterEach(() => vi.useRealTimers());

function sandboxByDefault(projectPath: string): void {
  vi.mocked(window.api.sandbox.status).mockResolvedValue([
    { providerId: 'nono', available: true } satisfies SandboxProviderStatus,
  ]);
  vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) =>
    key === `defaultSandbox:${projectPath}` ? 'nono' : undefined,
  );
}

const tick = (ms: number) => vi.setSystemTime(Date.now() + ms);
const press = (key: string) => fireEvent.keyDown(document.body, { key, metaKey: true, ctrlKey: true });
const display = (ptyId: string) => useTerminalStore.getState().displayStates[ptyId];
const front = () => document.querySelector<HTMLElement>('.project-card--active')?.dataset.ptyId;
const cards = () => [...document.querySelectorAll<HTMLElement>('.project-card')].map((c) => c.dataset.ptyId).sort();
const sidebar = () => screen.getByRole('complementary', { name: 'Sidebar' });
const section = (name: string) => within(sidebar()).getByRole('region', { name });
/** A row's clickable title, found by the text it shows. */
const row = (scope: HTMLElement, title: string) =>
  within(scope).getAllByText(title, { selector: 'span' })[0].closest('button')!;
/** Unread and waiting rows say so in weight alone. */
const bold = (scope: HTMLElement, title: string) =>
  within(row(scope, title)).getByText(title, { selector: 'span' }).style.fontWeight === '600';
const chatInfo = (id: string) => ({
  id,
  role: 'card' as const,
  label: 'Ship it',
  agent: 'claude' as const,
  agentSessionId: null,
  projectPath: ALPHA.path,
  cwd: '/wt/8',
  worktreePath: '/wt/8',
  sandbox: null,
  taskId: null as number | null,
  status: 'idle' as const,
  capabilities: NO_CAPABILITIES,
  models: [],
  efforts: [],
  modes: [],
  commands: [],
});
const pinnedRowNow = (id: string) =>
  within(sidebar()).getByRole('group', { name: 'Pinned chats' }).querySelector<HTMLElement>(`[data-chat="${id}"]`)!;
const pickView = async (name: string) => {
  fireEvent.click(within(sidebar()).getByRole('button', { name: 'View' }));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
};

async function spawn(projectPath: string, taskId?: number): Promise<string> {
  await act(async () => {
    await addProjectTerminal(projectPath, undefined, {
      taskId,
      existingWorktree: taskId ? { path: `/wt/${taskId}`, branch: `t-${taskId}`, createdAt: '' } : undefined,
      skipAutoHook: true,
    });
  });
  return spawned[spawned.length - 1];
}

function App() {
  useTerminalShortcuts();
  return (
    <>
      <TitleBar />
      <Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />
      <MainView />
    </>
  );
}

describe('the sidebar is the navigation', () => {
  test('a terminal opened from the tree or the board shows its task stack and stamps the one left', async () => {
    const ship1 = await spawn(ALPHA.path, 8);
    const ship2 = await spawn(ALPHA.path, 8);
    const docs = await spawn(ALPHA.path, 9);
    const pricing = await spawn(BRAVO.path, 3);
    render(<App />);
    const projects = section('Projects');

    // From the tree: a single-terminal task row is its terminal.
    fireEvent.click(row(projects, 'Write docs'));
    await waitFor(() => expect(front()).toBe(docs));
    expect(cards()).toEqual([docs]);
    expect(screen.getByRole('banner').textContent).toContain('AlphaWrite docs');
    expect(useAppStore.getState().activeProjectPath).toBe(ALPHA.path);

    // A task with several opens the one used last, with only its own terminals behind it.
    tick(1000);
    fireEvent.click(row(projects, 'Ship it'));
    await waitFor(() => expect(front()).toBe(ship2));
    expect(cards()).toEqual([ship1, ship2].sort());
    expect(display(docs).lastViewedAt).toBe(Date.now());

    // ⌘1 counts the task's back cards; the task and both its terminals are marked.
    press('1');
    await waitFor(() => expect(front()).toBe(ship1));
    expect(within(projects).getAllByRole('button', { current: true })).toHaveLength(3);

    // An agent finishing off-screen is bold in the tree until it is opened.
    const unread = (title: string) => bold(section('Projects'), title);
    expect(unread('Pricing page')).toBe(false);
    tick(1000);
    act(() => {
      useTerminalStore.getState().updateDisplay(pricing, { status: 'thinking' });
      useTerminalStore.getState().updateDisplay(pricing, { status: 'ready' });
    });
    tick(60_000);
    expect(unread('Pricing page')).toBe(true);
    expect(row(section('Projects'), 'Pricing page').textContent).toContain(', unread');
    fireEvent.click(row(section('Projects'), 'Pricing page'));
    await waitFor(() => expect(front()).toBe(pricing));
    expect(unread('Pricing page')).toBe(false);

    // An agent off screen asking to run something is bold the same way while it works, until the ask is answered.
    let ask = 0;
    act(() => {
      useTerminalStore.getState().updateDisplay(docs, { status: 'thinking' });
      ask = useWaitingStore.getState().add({
        kind: 'ask',
        from: docs,
        ask: { command: 'gh release create v1', cwd: '/wt/9', run: () => {}, decline: () => {} },
      });
    });
    expect(unread('Write docs')).toBe(true);
    expect(row(section('Projects'), 'Write docs').textContent).toContain(', waiting on you');
    act(() => useWaitingStore.getState().remove(ask));
    expect(unread('Write docs')).toBe(false);
    expect(useAppStore.getState().activeProjectPath).toBe(BRAVO.path);

    // From the board: the project's board button opens it, and its terminal rows open their terminal.
    tick(1000);
    const alpha = document.querySelector<HTMLElement>(`[data-project-path="${ALPHA.path}"]`)!;
    fireEvent.click(within(alpha).getByLabelText('Board'));
    await waitFor(() => expect(document.querySelector('.kanban-board')).toBeTruthy());
    expect(useAppStore.getState().selection).toEqual({ kind: 'page', projectPath: ALPHA.path, page: 'board' });
    expect(screen.getByRole('banner').textContent).toContain('AlphaBoard');
    expect(within(screen.getByRole('banner')).getByLabelText('New project terminal')).toBeTruthy();
    // Settings open from the title bar and close back to where they were; nothing is made from them.
    const banner = () => within(screen.getByRole('banner'));
    fireEvent.click(banner().getByLabelText('Project settings'));
    expect(useAppStore.getState().selection).toEqual({ kind: 'page', projectPath: ALPHA.path, page: 'settings' });
    expect(banner().queryByLabelText(/^New .*terminal$/)).toBeNull();
    expect(banner().queryByLabelText('New task')).toBeNull();
    expect(banner().queryByLabelText('Project settings')).toBeNull();
    fireEvent.click(banner().getByLabelText('Close settings'));
    expect(useAppStore.getState().selection).toEqual({ kind: 'page', projectPath: ALPHA.path, page: 'board' });
    expect(display(pricing).lastViewedAt).toBe(Date.now());
    expect(unread('Pricing page')).toBe(false);

    // The task is collapsed away in the sidebar; opening its terminal reveals it.
    fireEvent.click(within(alpha).getByLabelText('Hide Alpha'));
    expect(within(section('Projects')).queryByText('Ship it')).toBeNull();
    const board = document.querySelector<HTMLElement>('.kanban-board')!;
    fireEvent.click(
      within(board)
        .getAllByText('Ship it')
        .find((el) => el.closest('[class*="flex-row"]'))!,
    );
    await waitFor(() => expect(front()).toBe(ship1));
    expect(within(section('Projects')).getAllByText('Ship it').length).toBeGreaterThan(0);

    // Closing the front terminal brings the task's next one forward; closing
    // a task's last terminal moves to the project's next most recent.
    press('w');
    await waitFor(() => expect(front()).toBe(ship2));
    press('w');
    await waitFor(() => expect(front()).toBe(docs));

    // Escape leaves settings the same way, back to the terminal they opened over.
    const before = useAppStore.getState().selection;
    fireEvent.click(within(screen.getByRole('banner')).getByLabelText('Project settings'));
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(useAppStore.getState().selection).toEqual(before));
  });
});

test('a terminal that finished unseen is bold in the tree and marked in the stack, the palette and the board, until it is in front', async () => {
  const ship1 = await spawn(ALPHA.path, 8);
  const ship2 = await spawn(ALPHA.path, 8);
  render(<App />);
  fireEvent.click(row(section('Projects'), 'Ship it'));
  await waitFor(() => expect(front()).toBe(ship2));

  tick(1000);
  act(() => {
    useTerminalStore.getState().updateDisplay(ship1, { status: 'thinking' });
    useTerminalStore.getState().updateDisplay(ship1, { status: 'ready' });
  });
  tick(1000);
  const marks = (scope: Element | null) => scope?.querySelectorAll('[data-status="unread"]').length ?? 0;
  const sessionBold = () =>
    document.querySelector<HTMLElement>(`[data-sidebar-row][data-pty-id="${ship1}"] [style*="font-weight: 600"]`) !==
    null;
  const card = (ptyId: string) => document.querySelector(`.project-card[data-pty-id="${ptyId}"]`);

  // Behind the card on screen: its own header says so, and its row is bold.
  expect(marks(card(ship1))).toBe(1);
  expect(marks(card(ship2))).toBe(0);
  expect(sessionBold()).toBe(true);

  act(() => useUIStore.setState({ paletteOpen: true }));
  const palette = render(<CommandPalette />);
  await waitFor(() => expect(screen.getAllByTestId('palette-row').length).toBeGreaterThan(0));
  expect(screen.getAllByTestId('palette-row').reduce((n, r) => n + marks(r), 0)).toBe(1);
  palette.unmount();
  act(() => useUIStore.setState({ paletteOpen: false }));

  fireEvent.click(within(document.querySelector(`[data-project-path="${ALPHA.path}"]`)!).getByLabelText('Board'));
  await waitFor(() => expect(document.querySelector('.kanban-board')).toBeTruthy());
  expect(marks(document.querySelector('.kanban-board'))).toBe(1);

  // Brought to the front, it has been seen everywhere at once.
  fireEvent.click(row(section('Projects'), 'Ship it'));
  await waitFor(() => expect(front()).toBe(ship2));
  press('1');
  await waitFor(() => expect(front()).toBe(ship1));
  expect(marks(document.body)).toBe(0);
  expect(sessionBold()).toBe(false);
});

describe('stacking several from the sidebar', () => {
  test('a stack picked in the sidebar mirrors the list: the bottom row in front, and ⌘W walks up', async () => {
    await spawn(ALPHA.path, 8);
    await spawn(ALPHA.path, 8);
    await spawn(ALPHA.path, 9);
    await spawn(ALPHA.path);
    render(<App />);
    const group = document.querySelector<HTMLElement>(`[data-project-path="${ALPHA.path}"]`)!.parentElement!;
    const rows = () => [...group.querySelectorAll<HTMLElement>('[data-sidebar-row]')];
    const listed = () => rows().flatMap((el) => (el.dataset.ptyId ? [el.dataset.ptyId] : []));
    // The range takes in a task with nothing open, whose terminal opens after the rest are stacked.
    expect(within(group).getByText('Tidy up')).toBeTruthy();

    fireEvent.click(rows()[0]);
    await waitFor(() => expect(cards()).toHaveLength(rows()[0].dataset.ptyId ? 1 : 2));
    fireEvent.click(rows()[rows().length - 1], { shiftKey: true });
    await waitFor(() => expect(cards()).toHaveLength(5));
    const order = listed();
    expect(order).toHaveLength(5);
    for (const ptyId of [...order].reverse()) {
      await waitFor(() => expect(front()).toBe(ptyId));
      press('w');
    }
  });

  test('a shell made while a stack is on screen joins it, but not one in another project', async () => {
    vi.mocked(window.api.sandbox.status).mockResolvedValue([
      { providerId: 'custom', available: true } satisfies SandboxProviderStatus,
    ]);
    const docs = await spawn(ALPHA.path, 9);
    const ship = await spawn(ALPHA.path, 8);
    await spawn(BRAVO.path, 3);
    render(<App />);
    fireEvent.click(row(section('Projects'), 'Write docs'));
    fireEvent.click(row(section('Projects'), 'Ship it'), { metaKey: true, ctrlKey: true });
    await waitFor(() => expect(cards()).toEqual([docs, ship].sort()));

    fireEvent.contextMenu(document.querySelector(`[data-project-path="${ALPHA.path}"]`)!);
    fireEvent.click(await screen.findByText('New terminal'));
    await waitFor(() => expect(cards()).toHaveLength(3));
    const shell = front()!;
    expect(display(shell)).toMatchObject({ taskId: null, projectPath: ALPHA.path });
    expect(cards()).toEqual([docs, ship, shell].sort());

    fireEvent.contextMenu(document.querySelector(`[data-project-path="${BRAVO.path}"]`)!);
    fireEvent.click(await screen.findByText('New terminal'));
    await waitFor(() => expect(display(front()!)).toMatchObject({ taskId: null, projectPath: BRAVO.path }));
    const hostShell = front()!;
    expect(cards()).toEqual([hostShell]);
    expect(display(hostShell).sandboxProvider).toBeUndefined();

    // Sandboxed too, where the project has a sandbox that can run.
    fireEvent.contextMenu(document.querySelector(`[data-project-path="${BRAVO.path}"]`)!);
    fireEvent.click(await screen.findByText('New custom terminal'));
    await waitFor(() => expect(front()).not.toBe(hostShell));
    expect(display(front()!)).toMatchObject({ taskId: null, projectPath: BRAVO.path, sandboxProvider: 'custom' });
    vi.mocked(window.api.sandbox.status).mockResolvedValue([]);
  });

  test('a stack across projects names no one project, and counts its chats and terminals as what they are', async () => {
    const planchette = await spawn(ALPHA.path);
    const spectre = await spawn(BRAVO.path);
    const shell = await spawn(BRAVO.path);
    act(() => {
      useTerminalStore.getState().updateDisplay(planchette, { surface: 'chat', label: 'Planchette' });
      useTerminalStore.getState().updateDisplay(spectre, { surface: 'chat', label: 'Spectre' });
      useTerminalStore.getState().updateDisplay(shell, { label: 'Build' });
    });
    useAppStore.setState({ projects: [{ ...ALPHA, iconUrl: 'alpha.png' }, BRAVO] });
    render(<App />);
    await pickView('Chats');
    const banner = () => screen.getByRole('banner');
    fireEvent.click(row(section('Chats'), 'Planchette'));
    await waitFor(() => expect(cards()).toEqual([planchette]));
    expect(banner().textContent).toContain('Alpha');
    expect(banner().textContent).toContain(ALPHA.path);

    fireEvent.click(row(section('Chats'), 'Spectre'), { metaKey: true, ctrlKey: true });
    await waitFor(() => expect(cards()).toEqual([planchette, spectre].sort()));
    expect(banner().textContent).toContain('2 projects');
    expect(banner().textContent).toContain('2 chats');
    expect(banner().textContent).not.toMatch(/Alpha|Bravo|\/code\//);
    expect(banner().querySelectorAll('img')).toHaveLength(1);
    expect(within(banner()).getByText('B')).toBeTruthy();

    await pickView('Tasks');
    act(() =>
      useAppStore.getState().select({
        kind: 'terminal',
        stack: stackFrom([planchette, spectre, shell].map(terminalUnit)),
        projectPath: ALPHA.path,
      }),
    );
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(banner().textContent).toContain('2 chats, 1 terminal');
  });

  test('the title bar and ⌘I open a terminal in the task of the card in front, else in the project', async () => {
    sandboxByDefault(ALPHA.path);
    vi.mocked(window.api.hooks.get).mockResolvedValue({
      continue: { id: 'c', type: 'continue', name: 'Agent', command: 'claude --continue' },
    });
    const first = await spawn(ALPHA.path, 8);
    const second = await spawn(ALPHA.path, 8);
    const docs = await spawn(ALPHA.path, 9);
    const button = (name: string) => within(screen.getByRole('banner')).getByRole('button', { name });
    const lastSpawn = () => vi.mocked(window.api.pty.spawn).mock.lastCall![0];
    render(<App />);

    // A plain shell in the task's worktree, where the project's terminals run, in the task's own stack.
    fireEvent.click(row(section('Projects'), 'Write docs'));
    await waitFor(() => expect(front()).toBe(docs));
    fireEvent.click(button('New task terminal'));
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(display(front()!)).toMatchObject({ taskId: 9, projectPath: ALPHA.path, sandboxProvider: 'nono' });
    expect(lastSpawn()).toMatchObject({ cwd: '/wt/9', taskId: 9 });
    expect(lastSpawn().command).toBeUndefined();

    // One terminal of a task shown alone gains the new one and not the task's others.
    fireEvent.click(row(section('Projects'), 'Ship it'));
    await waitFor(() => expect(cards()).toEqual([first, second].sort()));
    fireEvent.click(document.querySelector(`[data-sidebar-row][data-pty-id="${first}"]`)!);
    await waitFor(() => expect(cards()).toEqual([first]));
    press('i');
    await waitFor(() => expect(cards()).toHaveLength(2));
    const added = front()!;
    expect(cards()).toEqual([first, added].sort());
    expect(display(added)).toMatchObject({ taskId: 8 });

    // With several tasks and a project terminal stacked, whichever card is in front decides.
    fireEvent.contextMenu(document.querySelector(`[data-project-path="${ALPHA.path}"]`)!);
    fireEvent.click(await screen.findByText('New terminal'));
    await waitFor(() => expect(cards()).toHaveLength(3));
    const shell = front()!;
    expect(button('New project terminal')).toBeTruthy();
    act(() => void useTerminalStore.getState().activate(first));
    expect(button('New task terminal')).toBeTruthy();
    act(() => void useTerminalStore.getState().activate(shell));
    press('i');
    await waitFor(() => expect(cards()).toHaveLength(4));
    expect(display(front()!)).toMatchObject({ taskId: null, projectPath: ALPHA.path });

    // Off the terminals there is no card in front.
    act(() => useAppStore.getState().openPage(ALPHA.path, 'board'));
    expect(button('New project terminal')).toBeTruthy();
  });

  test('a task terminal joins the tag stack it was opened from, whichever project and card are in front by then', async () => {
    sandboxByDefault(BRAVO.path);
    const docs = await spawn(ALPHA.path, 9);
    const pricing = await spawn(BRAVO.path, 3);
    act(() => [docs, pricing].forEach((id) => terminalInstances.get(id)!.setTags(['launch'])));
    render(<App />);
    act(() => void useAppStore.getState().showTerminal(docs, tagUnit('launch')));
    act(() => void useTerminalStore.getState().activate(pricing));
    await waitFor(() => expect(cards()).toEqual([docs, pricing].sort()));

    // A sandboxed card is listed before its spawn returns, so others can get in front of it meanwhile.
    let finish = () => {};
    const waiting = new Promise<void>((resolve) => (finish = resolve));
    vi.mocked(window.api.pty.spawn).mockImplementationOnce(async (options) => {
      await waiting;
      return { success: true, ptyId: options.ptyId };
    });
    press('i');
    await waitFor(() => expect(window.api.pty.spawn).toHaveBeenCalledTimes(3));
    const late = vi.mocked(window.api.pty.spawn).mock.lastCall![0].ptyId!;
    await act(async () => {
      await addProjectTerminal(ALPHA.path, undefined, { background: true });
    });
    act(() => void useTerminalStore.getState().activate(docs));
    await act(async () => finish());

    await waitFor(() => expect(front()).toBe(late));
    expect(display(late)).toMatchObject({ taskId: 3, projectPath: BRAVO.path, sandboxProvider: 'nono' });
    expect(cards()).toEqual([docs, pricing, late].sort());
  });

  test('on the canvas the title bar opens in the task of the selected card, else in the project', async () => {
    sandboxByDefault(ALPHA.path);
    const docs = await spawn(ALPHA.path, 9);
    const select = (selected: boolean) =>
      act(() =>
        useCanvasStore.getState().loadCanvas(ALPHA.path, {
          nodes: [
            {
              id: docs,
              type: 'terminal',
              position: { x: 0, y: 0 },
              data: { ptyId: docs, projectPath: ALPHA.path },
              selected,
            },
          ],
          edges: [],
          viewport: { x: 0, y: 0, zoom: 1 },
          gridSnap: false,
        }),
      );
    useAppStore.getState().showTerminal(docs);
    useExperimentalStore.setState({
      flagsByProject: { [ALPHA.path]: { ...DEFAULT_EXPERIMENTAL_FLAGS, canvas: true } },
    });
    useProjectStore.getState().setTerminalLayout('canvas');
    // Without MainView, whose canvas needs a ResizeObserver jsdom lacks.
    render(<TitleBar />);

    select(true);
    fireEvent.click(screen.getByRole('button', { name: 'New task terminal' }));
    await waitFor(() => expect(spawned).toHaveLength(2));
    expect(vi.mocked(window.api.pty.spawn).mock.lastCall![0]).toMatchObject({ taskId: 9 });
    expect(useCanvasStore.getState().canvasByProject[ALPHA.path].nodes.map((n) => n.id)).toEqual([docs, spawned[1]]);
    select(false);
    expect(screen.getByRole('button', { name: 'New project terminal' })).toBeTruthy();
  });

  test('⌘- and shift-clicking rows in one group stacks them, and a whole project or tag stacks at once', async () => {
    const ship1 = await spawn(ALPHA.path, 8);
    const ship2 = await spawn(ALPHA.path, 8);
    const docs = await spawn(ALPHA.path, 9);
    const shell = await spawn(ALPHA.path);
    const pricing = await spawn(BRAVO.path, 3);
    render(<App />);
    const projects = () => section('Projects');
    const modClick = (title: string) => fireEvent.click(row(projects(), title), { metaKey: true, ctrlKey: true });
    const banner = () => screen.getByRole('banner').textContent;
    const marked = () => within(projects()).getAllByRole('button', { current: true }).length;

    fireEvent.click(row(projects(), 'Write docs'));
    await waitFor(() => expect(cards()).toEqual([docs]));

    // ⌘ adds a task, all its terminals; the lowest row listed is in front, and the breadcrumb counts what is stacked.
    modClick('Ship it');
    await waitFor(() => expect(cards()).toEqual([docs, ship1, ship2].sort()));
    expect(front()).toBe(docs);
    expect(banner()).toContain('2 tasks');
    expect(marked()).toBe(4);

    // ⌘ again takes it out; down to one task, the stack is that task's own.
    modClick('Write docs');
    await waitFor(() => expect(cards()).toEqual([ship1, ship2].sort()));
    expect(banner()).toContain('Ship it');
    expect(marked()).toBe(3);

    // A plain click on one of them is that one alone, down to a single terminal of a task.
    fireEvent.click(document.querySelector(`[data-sidebar-row][data-pty-id="${ship1}"]`)!);
    await waitFor(() => expect(cards()).toEqual([ship1]));

    // A stack never spans two projects: ⌘ in another starts over there.
    modClick('Pricing page');
    await waitFor(() => expect(cards()).toEqual([pricing]));

    // ⌘ on a terminal that finished unseen adds it, when it is in the same project.
    fireEvent.click(row(projects(), 'Write docs'));
    await waitFor(() => expect(cards()).toEqual([docs]));
    tick(1000);
    act(() => {
      useTerminalStore.getState().updateDisplay(shell, { status: 'thinking' });
      useTerminalStore.getState().updateDisplay(shell, { status: 'ready' });
    });
    fireEvent.click(row(projects(), 'Shell'), { metaKey: true, ctrlKey: true });
    await waitFor(() => expect(cards()).toEqual([docs, shell].sort()));
    expect(front()).toBe(shell);
    fireEvent.click(row(projects(), 'Shell'));
    await waitFor(() => expect(cards()).toEqual([shell]));

    // Shift takes in every row from the last one clicked.
    fireEvent.click(row(projects(), 'Write docs'));
    await waitFor(() => expect(cards()).toEqual([docs]));
    fireEvent.click(row(projects(), 'Shell'), { shiftKey: true });
    await waitFor(() => expect(cards()).toEqual([docs, shell].sort()));
    // A task in the range with nothing open resumes into the stack, as it does clicked alone.
    fireEvent.click(row(projects(), 'Tidy up'), { shiftKey: true });
    await waitFor(() => expect(cards()).toHaveLength(5));
    expect(cards().map(display)).toContainEqual(expect.objectContaining({ taskId: 11, projectPath: ALPHA.path }));
    expect(cards()).toEqual(expect.arrayContaining([docs, shell, ship1, ship2]));
    expect(banner()).toContain('5 terminals');

    // Right-clicking any of them offers the menu for all of them, once.
    const openMenu = async (title: string) => {
      fireEvent.contextMenu(row(projects(), title));
      return waitFor(() => {
        const open = document.querySelector<HTMLElement>('.context-menu--visible');
        if (!open) throw new Error('the menu did not open');
        return open;
      });
    };
    const submenu = async (menu: HTMLElement, heading: string, item: string) => {
      fireEvent.mouseEnter(within(menu).getByText(heading).closest('div')!);
      fireEvent.click(await within(menu).findByText(item));
      await waitFor(() => expect(document.querySelector('.context-menu')).toBeNull());
    };
    await submenu(await openMenu('Write docs'), 'Tag', 'New tag…');
    const name = await screen.findByLabelText('New tag');
    fireEvent.change(name, { target: { value: 'batch' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(cards().map((id) => display(id).tags)).toEqual(cards().map(() => ['batch']));
    await submenu(await openMenu('Write docs'), 'Tag', 'New tag…');
    fireEvent.change(await screen.findByLabelText('New tag'), { target: { value: 'urgent' } });
    fireEvent.keyDown(screen.getByLabelText('New tag'), { key: 'Enter' });
    await submenu(await openMenu('Write docs'), 'Tag', 'batch');
    expect(cards().map((id) => display(id).tags)).toEqual(cards().map(() => ['urgent']));
    await submenu(await openMenu('Shell'), 'Move to', 'In Review');
    await waitFor(() => expect(window.api.task.setStatus).toHaveBeenCalledTimes(3));
    expect(
      vi
        .mocked(window.api.task.setStatus)
        .mock.calls.map(([, n, status]) => [n, status])
        .sort(),
    ).toEqual([
      [11, 'in_review'],
      [8, 'in_review'],
      [9, 'in_review'],
    ]);

    // A plain click is that task alone again.
    fireEvent.click(row(projects(), 'Write docs'));
    await waitFor(() => expect(cards()).toEqual([docs]));

    // The project's menu stacks all of it, and a terminal opened there joins.
    fireEvent.click(screen.getByLabelText('More for Alpha'));
    fireEvent.click(await screen.findByText('All terminals'));
    await waitFor(() => expect(cards()).toHaveLength(5));
    expect(banner()).toContain('All terminals');
    fireEvent.contextMenu(document.querySelector(`[data-project-path="${ALPHA.path}"]`)!);
    fireEvent.click(await screen.findByText('New terminal'));
    await waitFor(() => expect(cards()).toHaveLength(6));
    // So does ⌘ on its name, which alone opens the board.
    fireEvent.click(row(projects(), 'Write docs'));
    await waitFor(() => expect(cards()).toEqual([docs]));
    const alphaHeader = document.querySelector<HTMLElement>(`[data-project-path="${ALPHA.path}"]`)!;
    fireEvent.click(within(alphaHeader).getByText('Alpha'), { metaKey: true, ctrlKey: true });
    await waitFor(() => expect(cards()).toHaveLength(6));
    expect(banner()).toContain('All terminals');
    // What is on screen is marked on its own rows; the project's row is not marked for holding them.
    expect(alphaHeader.dataset.selected).toBeUndefined();
    expect(projects().querySelectorAll('[data-sidebar-row][data-selected]').length).toBeGreaterThan(0);

    // A tag's name stacks every terminal carrying it, from any project.
    act(() => {
      useTerminalStore.getState().updateDisplay(ship1, { tags: ['Release'] });
      useTerminalStore.getState().updateDisplay(pricing, { tags: ['release'] });
    });
    await pickView('Tags');
    // A task opened under a tag brings its other terminals; ⌘ there keeps only those carrying the tag.
    const release = document.querySelector<HTMLElement>('[data-group="tag:release"]')!.parentElement!;
    fireEvent.click(row(release, 'Ship it'));
    await waitFor(() => expect(cards()).toEqual([ship1, ship2].sort()));
    fireEvent.click(row(release, 'Pricing page'), { metaKey: true, ctrlKey: true });
    await waitFor(() => expect(cards()).toEqual([ship1, pricing].sort()));
    fireEvent.click(within(section('Tags')).getByText('Release'));
    await waitFor(() => expect(banner()).toContain('Release'));
    expect(cards()).toEqual([ship1, pricing].sort());

    fireEvent.contextMenu(row(section('Tags'), 'Pricing page'));
    fireEvent.click(await screen.findByText('Close 2 terminals'));
    await waitFor(() => expect(display(ship1)).toBeUndefined());
    expect(display(pricing)).toBeUndefined();
  });
});

test('⌘ on a project with nothing open resumes its active tasks into one stack, or opens its board', async () => {
  const DELTA = { path: '/code/delta', name: 'Delta' };
  useAppStore.setState({ projects: [ALPHA, BRAVO, DELTA] });
  render(<App />);
  const name = (project: { path: string; name: string }) =>
    within(document.querySelector<HTMLElement>(`[data-project-path="${project.path}"]`)!).getByText(project.name);

  fireEvent.click(name(ALPHA), { metaKey: true, ctrlKey: true });
  await waitFor(() => expect(cards()).toHaveLength(3));
  expect(
    cards()
      .map((id) => display(id).taskId)
      .sort(),
  ).toEqual([11, 8, 9]);
  expect(screen.getByRole('banner').textContent).toContain('All terminals');

  fireEvent.click(name(DELTA), { metaKey: true, ctrlKey: true });
  await waitFor(() =>
    expect(useAppStore.getState().selection).toEqual({ kind: 'page', projectPath: DELTA.path, page: 'board' }),
  );
});

test('a project opens to the board or terminals it last showed, and its board stacks what is open in it', async () => {
  const ship = await spawn(ALPHA.path, 8);
  const docs = await spawn(ALPHA.path, 9);
  const pricing = await spawn(BRAVO.path, 3);
  render(<App />);
  const name = (project: { path: string; name: string }) =>
    within(document.querySelector<HTMLElement>(`[data-project-path="${project.path}"]`)!).getByText(project.name);
  const board = (project: { path: string }) => ({ kind: 'page', projectPath: project.path, page: 'board' });

  fireEvent.click(row(section('Projects'), 'Write docs'));
  fireEvent.click(row(section('Projects'), 'Ship it'), { metaKey: true, ctrlKey: true });
  await waitFor(() => expect(cards()).toEqual([docs, ship].sort()));

  fireEvent.click(name(BRAVO));
  await waitFor(() => expect(useAppStore.getState().selection).toEqual(board(BRAVO)));
  fireEvent.click(name(ALPHA));
  await waitFor(() => expect(cards()).toEqual([docs, ship].sort()));
  expect(front()).toBe(docs);

  // A board's Terminals button stacks the project's open terminals.
  const terminalsButton = () => within(screen.getByRole('banner')).queryByLabelText('Terminals');
  fireEvent.click(
    within(document.querySelector<HTMLElement>(`[data-project-path="${BRAVO.path}"]`)!).getByLabelText('Board'),
  );
  await waitFor(() => expect(useAppStore.getState().selection).toEqual(board(BRAVO)));
  fireEvent.click(terminalsButton()!);
  await waitFor(() => expect(cards()).toEqual([pricing]));

  fireEvent.click(row(section('Projects'), 'Pricing page'));
  await waitFor(() => expect(cards()).toEqual([pricing]));
  fireEvent.click(name(ALPHA));
  await waitFor(() => expect(cards()).toEqual([docs, ship].sort()));
  fireEvent.click(name(BRAVO));
  await waitFor(() => expect(cards()).toEqual([pricing]));

  act(() => {
    useTerminalStore.getState().removeTerminal(docs);
    useTerminalStore.getState().removeTerminal(ship);
  });
  fireEvent.click(name(ALPHA));
  await waitFor(() => expect(useAppStore.getState().selection).toEqual(board(ALPHA)));
  expect(terminalsButton()).toBeNull();
});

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

test('next and previous task walk the tasks with something open, in the order the sidebar lists them', async () => {
  // Each key as a keyboard sends it, Shift retyping the bracket.
  const next = () =>
    fireEvent.keyDown(document.body, { key: '}', code: 'BracketRight', ctrlKey: true, shiftKey: true });
  const previous = () =>
    fireEvent.keyDown(document.body, { key: '{', code: 'BracketLeft', ctrlKey: true, shiftKey: true });
  const ship1 = await spawn(ALPHA.path, 8);
  const pricing = await spawn(BRAVO.path, 3);
  const docs = await spawn(ALPHA.path, 9);
  const ship2 = await spawn(ALPHA.path, 8);
  const shell = await spawn(BRAVO.path);
  render(<App />);

  // From a project's board, its own first task; then down the list, all of a task's terminals together,
  // past the tasks with nothing open and the shells, and round to the top.
  act(() => useAppStore.getState().openPage(ALPHA.path, 'board'));
  next();
  await waitFor(() => expect(cards()).toEqual([ship1, ship2].sort()));
  next();
  await waitFor(() => expect(cards()).toEqual([docs]));
  next();
  await waitFor(() => expect(cards()).toEqual([pricing]));
  next();
  await waitFor(() => expect(cards()).toEqual([ship1, ship2].sort()));
  previous();
  await waitFor(() => expect(cards()).toEqual([pricing]));

  // From a shell, into its project's tasks.
  act(() => useAppStore.getState().showTerminal(shell));
  await waitFor(() => expect(cards()).toEqual([shell]));
  previous();
  await waitFor(() => expect(cards()).toEqual([pricing]));

  // By tag, in the order of the tags.
  act(() => {
    useTerminalStore.getState().updateDisplay(pricing, { tags: ['a'] });
    useTerminalStore.getState().updateDisplay(docs, { tags: ['b'] });
    useUIStore.getState().setSidebarView('tags');
  });
  next();
  await waitFor(() => expect(cards()).toEqual([docs]));
  next();
  await waitFor(() => expect(cards()).toEqual([ship1, ship2].sort()));

  // Under two tags, it counts where it is listed first.
  act(() => useTerminalStore.getState().updateDisplay(ship1, { tags: ['a'] }));
  act(() => useTerminalStore.getState().updateDisplay(pricing, { tags: ['c'] }));
  next();
  await waitFor(() => expect(cards()).toEqual([docs]));
  next();
  await waitFor(() => expect(cards()).toEqual([pricing]));
  next();
  await waitFor(() => expect(cards()).toEqual([ship1, ship2].sort()));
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

describe('a hidden sidebar', () => {
  test("hovering the window's left edge leaves it hidden, and the line there opens it when clicked", async () => {
    useUIStore.setState({ sidebarShown: false });
    render(<App />);
    expect(sidebar().style.width).toBe('0px');

    const edge = screen.getByRole('button', { name: 'Open sidebar' });
    fireEvent.mouseEnter(edge);
    fireEvent.mouseOver(edge);
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(sidebar().style.width).toBe('0px');

    fireEvent.click(edge);
    expect(sidebar().style.width).toBe('var(--sidebar-width)');
    expect(screen.queryByRole('button', { name: 'Open sidebar' })).toBeNull();
  });
});

describe('the sidebar tree', () => {
  function seed(ptyId: string, over: Partial<TerminalDisplayState>): void {
    useTerminalStore.getState().addTerminal(over.projectPath ?? ALPHA.path, ptyId, {
      ...DEFAULT_DISPLAY_STATE,
      ...over,
    });
  }

  const diff: GitFileStatus = {
    branch: 't-8',
    mainBranch: 'main',
    base: 'main',
    commitsAheadOfMain: 1,
    changedFiles: [{ path: 'a.ts', status: 'M', additions: 400, deletions: 168 }],
    untrackedFiles: [{ path: 'b.ts', status: '?', additions: 12, deletions: 0 }],
  } as GitFileStatus;

  test("a row's thinking glyph stays hidden under its … while the menu it opened is open, and comes back when it closes", async () => {
    seed('tidy', { taskId: 11, label: 'Tidy up', status: 'thinking' });
    render(<Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />);
    const tidy = document.querySelector<HTMLElement>('[data-sidebar-row][data-pty-id="tidy"]')!;
    const dotHidden = () =>
      !!within(tidy).getByRole('img', { name: 'Thinking', hidden: true }).closest('[style*="display: none"]');
    expect(dotHidden()).toBe(false);

    // The pointer leaves the row for the menu, which no longer hovers it.
    fireEvent.click(within(tidy).getByRole('button', { name: /^More for / }));
    expect(await screen.findByText('Rename terminal')).toBeTruthy();
    expect(dotHidden()).toBe(true);

    // Closing it brings the glyph back.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(dotHidden()).toBe(false));
  });

  test('a title too long for its row fades out at the edge, short of the … , and one that fits is left whole', async () => {
    seed('long', { taskId: 12, label: 'Move the session snapshot into the main process and restore it on relaunch' });
    seed('short', { taskId: 13, label: 'Tidy up' });
    // jsdom lays nothing out: a line is as wide as its text, in a row 150px wide.
    const wide = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return (this.textContent ?? '').length * 7;
    });
    const room = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(150);
    try {
      render(<Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />);
      const title = (ptyId: string) => {
        const row = document.querySelector<HTMLElement>(`[data-sidebar-row][data-pty-id="${ptyId}"]`)!;
        return within(row).getByText(useTerminalStore.getState().displayStates[ptyId].label);
      };
      expect(title('long').style.maskImage).toContain('linear-gradient');
      expect(title('long').className).not.toContain('truncate');
      expect(title('short').style.maskImage).toBe('');
      // The fade is the title's own, so the … beside it stays clear of it.
      const more = within(title('long').closest<HTMLElement>('[data-sidebar-row]')!).getByRole('button', {
        name: /^More for /,
      });
      expect(more.contains(title('long'))).toBe(false);
    } finally {
      wide.mockRestore();
      room.mockRestore();
    }
  });

  test('lists tasks in board order, branches multi-terminal tasks, groups by tag, and keeps every terminal reachable', async () => {
    seed('docs', { taskId: 9, label: 'Write docs', tags: ['Docs'] });
    seed('ship-a', { taskId: 8, label: 'Ship it', lastOscTitle: 'claude', gitFileStatus: diff, tags: ['release'] });
    seed('ship-b', { taskId: 8, label: 'npm test', tags: ['docs'] });
    seed('tidy', { taskId: 11, label: 'Tidy up' });
    seed('plan', { taskId: 10, label: 'Plan it' });
    seed('shell', { label: 'zsh' });
    seed('pricing', { projectPath: BRAVO.path, taskId: 3, label: 'Pricing page', status: 'thinking' });
    seed('home', { projectPath: HOME, label: 'Home shell' });
    // Finished after it was last looked at, so it reads bold.
    tick(1000);
    useTerminalStore.getState().updateDisplay('tidy', { status: 'thinking' });
    useTerminalStore.getState().updateDisplay('tidy', { status: 'ready' });

    render(<Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />);
    const rows = () =>
      [
        ...section(useUIStore.getState().sidebarView === 'tags' ? 'Tags' : 'Projects').querySelectorAll(
          '[data-group], [data-sidebar-row]',
        ),
      ].map((el) => el.getAttribute('data-group') ?? el.querySelector('button')!.textContent);

    // To Do, In Progress by board order, In Review, with no diff beside a task that has one; a row per terminal; shells last.
    expect(rows()).toEqual([
      ALPHA.path,
      'Plan it',
      'Tidy up, unread',
      'Ship it',
      'claude',
      'npm test',
      'Write docs',
      'zsh',
      BRAVO.path,
      'Pricing page',
      HOME,
      'Home shell',
    ]);
    // Using a terminal moves it to the front of its stack, not in the list.
    const before = rows();
    act(() => {
      useTerminalStore.getState().activate('ship-a');
      useTerminalStore.getState().activate('docs');
    });
    expect(rows()).toEqual(before);
    expect(within(section('Projects')).getByText('~')).toBeTruthy();
    // A project with nothing open is its header alone, whether or not to-dos wait on its board; its + still makes a task.
    const CHARLIE = { path: '/code/charlie', name: 'Charlie' };
    const DELTA = { path: '/code/delta', name: 'Delta' };
    act(() => {
      useAppStore.getState().updateProjectTaskCache(CHARLIE.path, [task({ taskNumber: 1, status: 'todo' })]);
      useAppStore.getState().setProjects([ALPHA, BRAVO, CHARLIE, DELTA]);
    });
    const group = (path: string) =>
      document.querySelector<HTMLElement>(`[data-project-path="${path}"]`)!.parentElement!;
    for (const project of [CHARLIE, DELTA]) {
      expect(group(project.path).querySelector('[data-sidebar-row]')).toBeNull();
      expect(within(group(project.path)).queryByText('To do')).toBeNull();
      expect(within(group(project.path)).queryByLabelText(`Hide ${project.name}`)).toBeNull();
      expect(within(group(project.path)).getByLabelText(`New task in ${project.name}`)).toBeTruthy();
    }
    expect(bold(section('Projects'), 'Tidy up')).toBe(true);
    expect(bold(section('Projects'), 'Write docs')).toBe(false);

    // A folded project still shows something working in it; nothing else summarizes what it hides.
    const thinking = (path: string) =>
      within(document.querySelector<HTMLElement>(`[data-project-path="${path}"]`)!).queryByRole('img', {
        name: 'Thinking',
      });
    fireEvent.click(screen.getByLabelText('Hide Bravo'));
    expect(thinking(BRAVO.path)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Hide Alpha'));
    expect(thinking(ALPHA.path)).toBeNull();
    fireEvent.click(screen.getByLabelText('Show Alpha'));

    // By tag: a task sits under each tag its terminals carry, listing only those terminals; the rest go under No tag,
    // grouped by project in project order.
    await pickView('Tags');
    expect(rows()).toEqual([
      'tag:docs',
      'Ship it',
      'Write docs',
      'tag:release',
      'Ship it',
      'notag',
      'Plan it',
      'Tidy up, unread',
      'zsh',
      'Pricing page',
      'Home shell',
    ]);
    expect(within(section('Tags')).getByText('No tag')).toBeTruthy();
    expect(within(section('Tags')).queryByText(/No tags yet/)).toBeNull();

    // With nothing tagged, the view says how to get a tag rather than going blank.
    act(() => useTerminalStore.setState(useTerminalStore.getInitialState(), true));
    expect(within(section('Tags')).getByText(/No tags yet/)).toBeTruthy();
    expect(useUIStore.getState().sidebarView).toBe('tags');
    expect(window.api.globalSettings.set).toHaveBeenCalledWith('ui:sidebar-group', 'tags');
  });

  test("a task's several chats are named by what was first asked in each, not the task's name over again", async () => {
    const first = await spawn(ALPHA.path, 8);
    const second = await spawn(ALPHA.path, 8);
    const third = await spawn(ALPHA.path, 8);
    act(() => {
      for (const id of [first, second, third]) {
        useTerminalStore.getState().updateDisplay(id, { surface: 'chat', label: 'Ship it' });
      }
      useTerminalStore.getState().updateDisplay(third, { label: 'Release notes' });
      const asked = (id: string, text: string) =>
        useChatStore.getState().adopt({
          info: { ...chatInfo(id), taskId: 8 },
          nodes: [
            {
              id: `${id}-u`,
              kind: 'user_message',
              parentId: null,
              createdAt: 0,
              text,
              attachments: [],
              delivery: 'prompt',
            },
          ],
          seq: 1,
        });
      asked(first, 'Fix the flaky upload test\nand then the docs');
    });
    render(<App />);
    const projects = section('Projects');
    expect(row(projects, 'Fix the flaky upload test')).toBeTruthy();
    expect(row(projects, 'New chat')).toBeTruthy();
    expect(row(projects, 'Release notes')).toBeTruthy();
    expect(within(projects).getAllByText('Ship it', { selector: 'span' })).toHaveLength(1);
  });

  test('a chat with nothing sent to it is listed in no view until its first message names it', async () => {
    const card = await spawn(BRAVO.path);
    act(() => useTerminalStore.getState().updateDisplay(card, { surface: 'chat', label: '' }));
    const chat = (id: string, title: string) => ({ id, title, createdAt: '', activeAt: 1, working: false });
    const before = useHomeChatStore.getState();
    act(() =>
      useHomeChatStore.setState({
        enabled: true,
        currentId: 'blank',
        chats: [chat('blank', 'New chat'), chat('pricing', 'Pricing questions')],
        pinnedIds: [],
        unread: { blank: true, pricing: true },
      }),
    );
    render(<App />);
    const listed = (name: string) =>
      within(section(name))
        .queryAllByRole('button')
        .map((b) => b.textContent ?? '');
    await pickView('Chats');
    expect(listed('Chats').join()).toContain('Pricing questions');
    expect(listed('Chats').join()).not.toContain('New chat');
    await pickView('Inbox');
    expect(listed('Inbox').join()).toContain('Pricing questions');
    expect(listed('Inbox').join()).not.toContain('New chat');

    act(() => {
      useTerminalStore.getState().updateDisplay(card, { label: 'Spectre' });
      useHomeChatStore.setState({ chats: [chat('blank', 'Rename the CLI'), chat('pricing', 'Pricing questions')] });
    });
    await pickView('Chats');
    expect(listed('Chats').join()).toContain('Spectre');
    expect(listed('Chats').join()).toContain('Rename the CLI');
    act(() => useHomeChatStore.setState(before, true));
  });

  test('Inbox lists what wants you and what failed unseen, marking only the failure, and keeps the row on screen until you move on', async () => {
    seed('tidy', { taskId: 11, label: 'Tidy up' });
    seed('docs', { taskId: 9, label: 'Write docs' });
    seed('shell', { label: 'zsh' });
    tick(1000);
    act(() => {
      useTerminalStore.getState().updateDisplay('tidy', { status: 'thinking' });
      useTerminalStore.getState().updateDisplay('tidy', { status: 'ready' });
      useTerminalStore.getState().updateDisplay('docs', { status: 'error' });
    });
    render(<App />);
    await pickView('Inbox');
    const inbox = () => section('Inbox');
    const listed = () =>
      [...inbox().querySelectorAll<HTMLElement>('[data-sidebar-row]')].map((el) => el.dataset.ptyId).sort();
    expect(listed()).toEqual(['docs', 'tidy']);
    expect(within(inbox()).getByRole('img', { name: 'Failed' }).closest('[data-pty-id]')).toBe(
      inbox().querySelector('[data-pty-id="docs"]'),
    );
    expect(within(inbox()).getAllByRole('img', { name: 'Failed' })).toHaveLength(1);
    expect(bold(inbox(), 'Tidy up')).toBe(true);

    // Opened, it is no longer bold but stays put under the pointer; opening something else lets it go.
    fireEvent.click(row(inbox(), 'Tidy up'));
    await waitFor(() => expect(bold(inbox(), 'Tidy up')).toBe(false));
    expect(listed()).toEqual(['docs', 'tidy']);
    fireEvent.click(row(inbox(), 'Write docs'));
    await waitFor(() => expect(listed()).toEqual(['docs']));
    // The failure seen and the view left, nothing is left to list.
    await pickView('Projects');
    await pickView('Inbox');
    expect(within(inbox()).getByText('Nothing needs you.')).toBeTruthy();
  });
});

test('on a first launch the sidebar stays closed until there is a project, then opens; a choice either way sticks', async () => {
  useAppStore.setState({ projects: [] });
  render(<App />);
  const showSidebar = () => within(screen.getByRole('banner')).queryByRole('button', { name: 'Show sidebar' });

  // Nothing to list: the window is about adding a project, and the sidebar says why it is empty.
  expect(showSidebar()).toBeTruthy();
  within(sidebar()).getByText('No projects yet. Add one to list its tasks and terminals here.');

  act(() => useAppStore.setState({ projects: [ALPHA] }));
  await waitFor(() => expect(showSidebar()).toBeNull());

  // Hidden by hand, it stays hidden, project or not.
  fireEvent.click(within(sidebar()).getByRole('button', { name: 'Hide sidebar' }));
  expect(showSidebar()).toBeTruthy();
  expect(window.api.globalSettings.set).toHaveBeenCalledWith('ui:sidebar-shown', '0');
});

test('the view picked and a section folded stay that way across a relaunch, and a grouping saved before views opens as its view', async () => {
  const stored = new Map<string, string>();
  vi.mocked(window.api.globalSettings.set).mockImplementation(async (key, value) => {
    stored.set(key, value);
    return { success: true };
  });
  vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) => stored.get(key));
  render(<App />);
  fireEvent.click(within(sidebar()).getByLabelText('Hide Alpha'));
  expect(within(sidebar()).getByLabelText('Show Alpha')).toBeTruthy();

  // Everything the store held is gone; only what reached settings comes back.
  act(() => useUIStore.setState({ collapsedGroups: {} }));
  expect(within(sidebar()).getByLabelText('Hide Alpha')).toBeTruthy();
  await act(() => hydrateUIPreferences());
  expect(within(sidebar()).getByLabelText('Show Alpha')).toBeTruthy();

  fireEvent.click(within(sidebar()).getByLabelText('Show Alpha'));
  act(() => useUIStore.setState({ collapsedGroups: { [ALPHA.path]: true } }));
  await act(() => hydrateUIPreferences());
  expect(within(sidebar()).getByLabelText('Hide Alpha')).toBeTruthy();

  await pickView('Chats');
  expect(section('Chats')).toBeTruthy();
  act(() => useUIStore.setState({ sidebarView: 'projects' }));
  await act(() => hydrateUIPreferences());
  expect(section('Chats')).toBeTruthy();

  stored.set('ui:sidebar-group', 'tag');
  await act(() => hydrateUIPreferences());
  expect(section('Tags')).toBeTruthy();
  stored.set('ui:sidebar-group', 'project');
  await act(() => hydrateUIPreferences());
  expect(section('Projects')).toBeTruthy();
  vi.mocked(window.api.globalSettings.get).mockResolvedValue(undefined);
});
