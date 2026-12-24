import { describe, test, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { TitleBar } from '../../components/TitleBarReact';
import { addProjectTerminal } from '../../components/terminal/terminalActions';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { useAppStore } from '../../stores/appStore';
import { stackFrom, tagUnit, terminalUnit, useTerminalStore } from '../../stores/terminalStore';
import { useCanvasStore } from '../../stores/canvasStore';
import { useExperimentalStore } from '../../stores/experimentalStore';
import { useProjectStore } from '../../stores/projectStore';
import { DEFAULT_EXPERIMENTAL_FLAGS } from '../../experimentalFlags';
import type { SandboxProviderStatus } from '../../types';
import {
  ALPHA,
  BRAVO,
  spawned,
  sandboxByDefault,
  tick,
  press,
  display,
  front,
  cards,
  section,
  row,
  pickView,
  spawn,
  App,
  setUpTwoProjects,
} from './sidebarHarness';

vi.mock('../../components/terminal/terminalReact', async () =>
  (await import('./fakeTerminalReact')).fakeTerminalReact(),
);

setUpTwoProjects();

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
