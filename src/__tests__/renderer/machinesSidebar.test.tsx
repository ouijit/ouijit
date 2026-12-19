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
/** A machine's header and everything listed under it. */
const machineGroup = (host: string) => header(host).parentElement!;
const projectHeader = (path: string) => document.querySelector<HTMLElement>(`[data-project-path="${path}"]`)!;
const setMachines = (machines: MachineInfo[]) => act(() => useMachineStore.getState().setMachines(machines));
const renderSidebar = () => render(<Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />);
const pickView = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'View' }));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
};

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
  test('Projects labels a remote project with its machine and never splits by machine; Machines lists each with its projects', async () => {
    useAppStore.setState({ projects: [LOCAL, BOX] });
    setMachines([machine('box', { name: 'devbox' })]);
    renderSidebar();
    expect(document.querySelector('[data-machine]')).toBeNull();
    expect(projectHeader(BOX.path).textContent).toContain('devbox');
    expect(projectHeader(LOCAL.path).textContent).not.toContain('devbox');
    expect(within(projectHeader(BOX.path)).queryByRole('img', { name: 'Out of reach' })).toBeNull();
    expect(within(projectHeader(BOX.path)).getByRole('button', { name: 'New task in Api' })).toHaveProperty(
      'disabled',
      false,
    );

    // Out of reach, the label keeps its place with one mark; only New task is disabled.
    setMachines([machine('box', { name: 'devbox', status: 'unreachable' })]);
    const label = within(projectHeader(BOX.path)).getByRole('img', { name: 'Out of reach' }).parentElement!;
    expect(label.textContent).toBe('devbox');
    expect(projectHeader(BOX.path).dataset.offline).toBe('true');
    expect(within(projectHeader(BOX.path)).getByRole('button', { name: 'Board' })).toHaveProperty('disabled', false);
    expect(within(projectHeader(BOX.path)).getByRole('button', { name: 'New task in Api' })).toHaveProperty(
      'disabled',
      true,
    );
    expect(within(projectHeader(BOX.path)).getByRole('button', { name: 'More for Api' })).toHaveProperty(
      'disabled',
      false,
    );

    // Two other machines still leave Projects one list.
    act(() => useAppStore.setState({ projects: [LOCAL, BOX, LAB] }));
    setMachines([machine('lab', { name: 'gpu-server' }), machine('box', { name: 'devbox' })]);
    expect(document.querySelector('[data-machine]')).toBeNull();
    expect(projectHeader(LAB.path).textContent).toContain('gpu-server');

    // Machines: this computer first, then the rest as Settings lists them, each holding its projects.
    await pickView('Machines');
    expect([...document.querySelectorAll<HTMLElement>('[data-machine]')].map((h) => h.textContent)).toEqual([
      'This computer',
      'gpu-server',
      'devbox',
    ]);
    expect(within(machineGroup('box')).getByText('Api')).toBeTruthy();
    expect(within(machineGroup('local')).getByText('Alpha')).toBeTruthy();

    // A heading folds its machine's projects away.
    fireEvent.click(within(header('box')).getByRole('button', { name: 'devbox' }));
    expect(within(machineGroup('box')).queryByText('Api')).toBeNull();

    // The view's + adds a machine in Settings.
    fireEvent.click(screen.getByRole('button', { name: 'Add machine' }));
    expect(useAppStore.getState().selection.kind).toBe('app-settings');
    expect(useMachineStore.getState().addRequested).toBe(1);
  });

  test("a heading is only its name while healthy, the machine sheet's words in its tooltip, and its menu stops sessions there", async () => {
    setMachines([
      machine('box'),
      machine('lab', {
        update: { from: '44.0.1', to: '45.2.3' },
        linger: 'sudo loginctl enable-linger me',
        noSandbox: 'nono could not be verified',
      }),
    ]);
    useUIStore.setState({ sidebarView: 'machines' });
    renderSidebar();
    for (const host of ['local', 'box', 'lab']) {
      expect(header(host).dataset.unavailable).toBeUndefined();
      expect(within(header(host)).queryByRole('img')).toBeNull();
    }
    expect(header('lab').textContent).toBe('lab');
    expect(header('lab').title).toContain('agents stop at logout');

    fireEvent.contextMenu(header('box'));
    fireEvent.click(await within(document.body).findByText('Stop Sessions Here'));
    await waitFor(() => expect(useStopAllStore.getState().target).toBe('box'));
  });

  test('a machine that drops says nothing for 30 seconds, then dims its projects under one mark until it is back', () => {
    vi.useFakeTimers();
    try {
      setMachines([machine('box'), machine('lab', { status: 'needs_login', lastSeen: Date.now() })]);
      useUIStore.setState({ sidebarView: 'machines' });
      renderSidebar();
      const mark = () => within(header('lab')).queryByRole('img', { name: 'Out of reach' });
      const dim = (name: string) => document.querySelector<HTMLElement>(`[data-quiet="${name}"]`)!.style.opacity;
      expect(mark()).toBeNull();
      expect(dim('Web')).toBe('');

      act(() => vi.advanceTimersByTime(29_000));
      expect(mark()).toBeNull();
      act(() => vi.advanceTimersByTime(1_000));
      expect(mark()).toBeTruthy();
      expect(header('lab').dataset.unavailable).toBe('true');
      expect(dim('Web')).toBe('0.45');
      expect(dim('Api')).toBe('');

      setMachines([machine('box'), machine('lab', { lastSeen: Date.now() })]);
      expect(mark()).toBeNull();
      expect(dim('Web')).toBe('');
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
    expect(projectHeader(BOX.path).textContent).toContain('Api');
    expect(projectHeader(BOX.path).textContent).toContain('devbox');
    expect(projectHeader(BOX.path).textContent).not.toContain('ssh://');
  });

  test('a machine with no projects offers a new one there, while it is connected', async () => {
    useAppStore.setState({ projects: [LOCAL, BOX] });
    setMachines([machine('box'), machine('lab', { home: 'ssh://lab/home/me' })]);
    const asked: AddProjectRequest[] = [];
    const listen = (e: Event) => asked.push((e as CustomEvent<AddProjectRequest>).detail);
    document.addEventListener(ADD_PROJECT_EVENT, listen);
    useUIStore.setState({ sidebarView: 'machines' });
    renderSidebar();
    expect(within(machineGroup('box')).queryByRole('button', { name: 'New project' })).toBeNull();
    fireEvent.click(within(machineGroup('lab')).getByRole('button', { name: 'New project' }));
    document.removeEventListener(ADD_PROJECT_EVENT, listen);
    expect(asked).toEqual([{ kind: 'create', host: 'lab' }]);

    vi.mocked(window.api.getDefaultProjectsFolder).mockImplementation(async (on) =>
      on === 'ssh://lab/~' ? 'ssh://lab/home/me/Ouijit/projects' : '/Users/test/Ouijit',
    );
    render(<AddProjectDialog initialStep="create" initialHost="lab" onClose={() => {}} />);
    await screen.findByText('lab:~/Ouijit/projects');

    setMachines([machine('box'), machine('lab', { status: 'unreachable' })]);
    expect(within(machineGroup('lab')).queryByRole('button', { name: 'New project' })).toBeNull();
  });

  test('rows listed away from their project name it and its machine in their tooltip, and dim while it is out of reach', async () => {
    setMachines([machine('box', { name: 'devbox' }), machine('lab', { status: 'unreachable' })]);
    seed('api-chat', { projectPath: BOX.path, label: 'Refactor auth', surface: 'chat', tags: ['work'] });
    seed('web-shell', { projectPath: LAB.path, label: 'zsh', tags: ['work'] });
    seed('here', { projectPath: LOCAL.path, label: 'Local shell', tags: ['work'] });
    useUIStore.setState({ sidebarView: 'tags' });
    renderSidebar();

    const row = (ptyId: string) => document.querySelector<HTMLElement>(`[data-sidebar-row][data-pty-id="${ptyId}"]`)!;
    const tooltip = async (ptyId: string) => {
      const title = row(ptyId).querySelector('button')!;
      fireEvent.mouseEnter(title);
      const text = (await screen.findByRole('tooltip')).textContent;
      fireEvent.mouseLeave(title);
      await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
      return text;
    };
    expect(await tooltip('api-chat')).toContain('Api · devbox');
    expect(await tooltip('web-shell')).toContain('Web · lab');
    expect(await tooltip('here')).toMatch(/^Local shellAlpha · /);
    expect(row('api-chat').textContent).toContain(', chat');

    expect(row('api-chat').dataset.offline).toBeUndefined();
    expect(row('web-shell').dataset.offline).toBe('true');
  });
});
