import { describe, test, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { CommandPalette } from '../../components/CommandPalette';
import { useAppStore } from '../../stores/appStore';
import { hydrateUIPreferences, useUIStore } from '../../stores/uiStore';
import { DEFAULT_DISPLAY_STATE, useTerminalStore, type TerminalDisplayState } from '../../stores/terminalStore';
import { useWaitingStore } from '../../stores/waitingStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useChatStore } from '../../stores/chatStore';
import type { GitFileStatus } from '../../types';
import {
  ALPHA,
  BRAVO,
  HOME,
  task,
  tick,
  press,
  display,
  front,
  cards,
  sidebar,
  section,
  row,
  bold,
  chatInfo,
  pickView,
  spawn,
  App,
  setUpTwoProjects,
} from './sidebarHarness';

vi.mock('../../components/terminal/terminalReact', async () =>
  (await import('./fakeTerminalReact')).fakeTerminalReact(),
);

setUpTwoProjects();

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
