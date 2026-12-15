import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { AddProjectDialog } from '../../components/dialogs/AddProjectDialog';
import { ADD_PROJECT_EVENT, type AddProjectRequest } from '../../components/projectSources';
import { useAppStore } from '../../stores/appStore';
import { useUIStore } from '../../stores/uiStore';
import { useMachineStore } from '../../stores/machineStore';
import { useStopAllStore } from '../../stores/stopAllStore';
import { useChatStore } from '../../stores/chatStore';
import { DEFAULT_DISPLAY_STATE, useTerminalStore, type TerminalDisplayState } from '../../stores/terminalStore';
import type { MachineInfo } from '../../types';

vi.mock('../../components/terminal/terminalActions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/terminal/terminalActions')>()),
  addProjectTerminal: vi.fn(),
}));
vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  resolveTerminalLabel: () => '',
  refreshTerminalsGitStatus: vi.fn(),
  refreshTerminalGitStatus: vi.fn(),
  hydrateTerminalFont: vi.fn(),
}));

const LOCAL = { path: '/code/alpha', name: 'Alpha' };
const BOX = { path: 'ssh://box/home/me/api', name: 'Api' };
const LAB = { path: 'ssh://lab/srv/web', name: 'Web' };

function machine(host: string, over: Partial<MachineInfo> = {}): MachineInfo {
  return {
    host,
    name: host,
    target: host,
    projects: 0,
    enabled: true,
    added: true,
    status: 'connected',
    forwardAgent: false,
    startAtBoot: false,
    ...over,
  };
}

function seed(ptyId: string, over: Partial<TerminalDisplayState>) {
  useTerminalStore.getState().addTerminal(over.projectPath!, ptyId, { ...DEFAULT_DISPLAY_STATE, ...over });
}

const header = (host: string) => document.querySelector<HTMLElement>(`[data-machine="${host}"]`)!;
const sectionOf = (host: string) => document.querySelector<HTMLElement>(`[data-machine-section="${host}"]`)!;
const group = (path: string) => document.querySelector<HTMLElement>(`[data-group="${path}"]`)!;
const setMachines = (machines: MachineInfo[]) => act(() => useMachineStore.getState().setMachines(machines));
const renderSidebar = () => render(<Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />);

beforeEach(() => {
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useUIStore.setState(useUIStore.getInitialState(), true);
  useMachineStore.setState({ machines: [], sheet: null, addRequested: 0 });
  useStopAllStore.setState({ target: undefined });
  useChatStore.setState(useChatStore.getInitialState(), true);
  useAppStore.setState({ projects: [LOCAL, BOX, LAB], taskCacheByProject: {}, viewByProject: {} });
  useAppStore.getState().select({ kind: 'none' });
});

describe('machines in the sidebar', () => {
  test('one other machine labels its projects; two group every project under its machine', () => {
    useAppStore.setState({ projects: [LOCAL, BOX] });
    setMachines([machine('box', { name: 'devbox' })]);
    renderSidebar();
    expect(document.querySelector('[data-machine]')).toBeNull();
    expect(group(BOX.path).textContent).toContain('devbox');
    expect(group(LOCAL.path).textContent).not.toContain('devbox');
    expect(within(group(BOX.path)).queryByRole('img', { name: 'Out of reach' })).toBeNull();
    expect(within(group(BOX.path)).getByRole('button', { name: 'New task in Api' })).toHaveProperty('disabled', false);

    // Out of reach, the label keeps its place with one glyph; hovering swaps both for the row's actions.
    setMachines([machine('box', { name: 'devbox', status: 'unreachable' })]);
    const label = within(group(BOX.path)).getByRole('img', { name: 'Out of reach' }).parentElement!;
    expect(label.textContent).toBe('devbox');
    expect(label.className).toContain('group-hover/header:hidden');
    expect(label.className).toContain('group-focus-within/header:hidden');
    expect(group(BOX.path).parentElement!.dataset.offline).toBe('true');
    expect(within(group(BOX.path)).getByRole('button', { name: 'Board' })).toHaveProperty('disabled', false);
    expect(within(group(BOX.path)).getByRole('button', { name: 'New task in Api' })).toHaveProperty('disabled', true);
    expect(within(group(BOX.path)).getByRole('button', { name: 'More for Api' })).toHaveProperty('disabled', false);

    act(() => useAppStore.setState({ projects: [LOCAL, BOX, LAB] }));
    setMachines([machine('lab', { name: 'gpu-server' }), machine('box', { name: 'devbox' })]);
    // This computer first, then the rest as Settings lists them; the label gives way to the heading.
    expect([...document.querySelectorAll<HTMLElement>('[data-machine]')].map((h) => h.textContent)).toEqual([
      'This computer',
      'gpu-server',
      'devbox',
    ]);
    expect(within(sectionOf('box')).getByText('Api')).toBeTruthy();
    expect(group(BOX.path).textContent).not.toContain('devbox');

    // A heading folds its machine's projects away.
    fireEvent.click(within(header('box')).getByRole('button', { name: 'devbox' }));
    expect(within(sectionOf('box')).queryByText('Api')).toBeNull();
  });

  test('a heading is only its name while healthy, whatever the machine sheet has to say', async () => {
    setMachines([
      machine('box'),
      machine('lab', {
        update: { from: '44.0.1', to: '45.2.3' },
        linger: 'sudo loginctl enable-linger me',
        noSandbox: 'nono could not be verified',
      }),
    ]);
    renderSidebar();
    for (const host of ['local', 'box', 'lab']) {
      expect(header(host).dataset.unavailable).toBeUndefined();
      expect(within(header(host)).getAllByRole('button')).toHaveLength(1);
      expect(within(header(host)).queryByRole('img')).toBeNull();
    }
    expect(header('lab').textContent).toBe('lab');
    expect(document.querySelector('[data-machine-section] [class*="accent"]')).toBeNull();

    fireEvent.contextMenu(header('box'));
    fireEvent.click(await within(document.body).findByText('Stop Sessions Here'));
    await waitFor(() => expect(useStopAllStore.getState().target).toBe('box'));
  });

  test('a machine that drops says nothing for 30 seconds, then dims its projects under one glyph until it is back', () => {
    vi.useFakeTimers();
    try {
      setMachines([machine('box'), machine('lab', { status: 'needs_login', lastSeen: Date.now() })]);
      renderSidebar();
      const glyph = () => within(header('lab')).queryByRole('img', { name: 'Out of reach' });
      expect(glyph()).toBeNull();
      expect(group(LAB.path).parentElement!.dataset.offline).toBeUndefined();

      act(() => vi.advanceTimersByTime(29_000));
      expect(glyph()).toBeNull();
      act(() => vi.advanceTimersByTime(1_000));
      expect(glyph()).toBeTruthy();
      expect(header('lab').dataset.unavailable).toBe('true');
      expect(group(LAB.path).parentElement!.dataset.offline).toBe('true');
      expect(group(BOX.path).parentElement!.dataset.offline).toBeUndefined();

      setMachines([machine('box'), machine('lab', { lastSeen: Date.now() })]);
      expect(glyph()).toBeNull();
      expect(group(LAB.path).parentElement!.dataset.offline).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a project on a machine not connected keeps its name and avatar, its terminals under it', () => {
    useAppStore.setState({ projects: [LOCAL, BOX] });
    setMachines([machine('box', { name: 'devbox', status: 'idle' })]);
    seed('api-shell', { projectPath: BOX.path, label: 'zsh' });
    renderSidebar();
    expect(document.querySelectorAll(`[data-group="${BOX.path}"]`)).toHaveLength(1);
    expect(group(BOX.path).textContent).toContain('Api');
    expect(group(BOX.path).textContent).toContain('devbox');
    expect(group(BOX.path).textContent).not.toContain('ssh://');
  });

  test('a machine with no projects offers a new one there, while it is connected', async () => {
    useAppStore.setState({ projects: [LOCAL, BOX] });
    setMachines([machine('box'), machine('lab', { home: 'ssh://lab/home/me' })]);
    const asked: AddProjectRequest[] = [];
    const listen = (e: Event) => asked.push((e as CustomEvent<AddProjectRequest>).detail);
    document.addEventListener(ADD_PROJECT_EVENT, listen);
    renderSidebar();
    expect(within(sectionOf('box')).queryByRole('button', { name: 'New project' })).toBeNull();
    fireEvent.click(within(sectionOf('lab')).getByRole('button', { name: 'New project' }));
    document.removeEventListener(ADD_PROJECT_EVENT, listen);
    expect(asked).toEqual([{ kind: 'create', host: 'lab' }]);

    vi.mocked(window.api.getDefaultProjectsFolder).mockImplementation(async (on) =>
      on === 'ssh://lab/~' ? 'ssh://lab/home/me/Ouijit/projects' : '/Users/test/Ouijit',
    );
    render(<AddProjectDialog initialStep="create" initialHost="lab" onClose={() => {}} />);
    await screen.findByText('lab:~/Ouijit/projects');

    setMachines([machine('box'), machine('lab', { status: 'unreachable' })]);
    expect(within(sectionOf('lab')).queryByRole('button', { name: 'New project' })).toBeNull();
  });

  test('Add machine… opens Settings to add one', () => {
    renderSidebar();
    fireEvent.click(within(document.body).getByRole('button', { name: 'Add machine…' }));
    expect(useAppStore.getState().selection.kind).toBe('app-settings');
    expect(useMachineStore.getState().addRequested).toBe(1);
  });

  test('rows listed away from their project name the machine, dim while it is not connected, and show a chat waiting on it', () => {
    setMachines([machine('box', { name: 'devbox' }), machine('lab', { status: 'unreachable' })]);
    seed('api-chat', { projectPath: BOX.path, label: 'Refactor auth', surface: 'chat', tags: ['work'] });
    seed('web-shell', { projectPath: LAB.path, label: 'zsh', tags: ['work'] });
    seed('here', { projectPath: LOCAL.path, label: 'Local shell', tags: ['work'] });
    useUIStore.setState({ sidebarGroupMode: 'tag' });
    renderSidebar();

    const row = (ptyId: string) => document.querySelector<HTMLElement>(`[data-sidebar-row][data-pty-id="${ptyId}"]`)!;
    expect(row('api-chat').textContent).toContain('Api · devbox');
    expect(row('web-shell').textContent).toContain('Web · lab');
    expect(row('here').textContent).not.toContain('·');

    expect(row('api-chat').dataset.offline).toBeUndefined();
    expect(row('web-shell').dataset.offline).toBe('true');

    expect(within(row('api-chat')).queryByRole('img', { name: 'Needs a login' })).toBeNull();
    act(() =>
      useChatStore.setState({
        sessions: { 'api-chat': { info: { status: 'error', agentLogin: 'claude auth login' } } } as never,
      }),
    );
    expect(within(row('api-chat')).getByRole('img', { name: 'Needs a login' })).toBeTruthy();
    act(() =>
      useChatStore.setState({
        sessions: { 'api-chat': { info: { status: 'error', sandboxRefused: { reason: 'no nono' } } } } as never,
      }),
    );
    expect(within(row('api-chat')).getByRole('img', { name: 'No sandbox' })).toBeTruthy();
  });
});
