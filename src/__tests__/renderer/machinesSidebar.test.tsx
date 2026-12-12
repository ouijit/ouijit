import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { useAppStore } from '../../stores/appStore';
import { useUIStore } from '../../stores/uiStore';
import { useMachineStore } from '../../stores/machineStore';
import { useStopAllStore } from '../../stores/stopAllStore';
import { useChatStore } from '../../stores/chatStore';
import { DEFAULT_DISPLAY_STATE, useTerminalStore, type TerminalDisplayState } from '../../stores/terminalStore';
import { addProjectTerminal } from '../../components/terminal/terminalActions';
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

    act(() => useAppStore.setState({ projects: [LOCAL, BOX, LAB] }));
    setMachines([machine('lab', { name: 'gpu-server' }), machine('box', { name: 'devbox' })]);
    // This computer first, then the rest by name; the label gives way to the heading.
    expect([...document.querySelectorAll<HTMLElement>('[data-machine]')].map((h) => h.textContent)).toEqual([
      'This computer',
      'devbox',
      'gpu-server',
    ]);
    expect(within(sectionOf('box')).getByText('Api')).toBeTruthy();
    expect(group(BOX.path).textContent).not.toContain('devbox');

    // A heading folds its machine's projects away.
    fireEvent.click(within(header('box')).getByRole('button', { name: 'devbox' }));
    expect(within(sectionOf('box')).queryByText('Api')).toBeNull();
  });

  test('a heading says what its machine needs, offers the fix, and fades what cannot be reached', async () => {
    const now = Date.now();
    setMachines([
      machine('box', { status: 'unreachable', lastSeen: now - 3 * 60_000 }),
      machine('lab', { status: 'needs_login' }),
      machine('upd', { update: { from: '44.0.1', to: '45.2.3' } }),
      machine('nas', { linger: 'sudo loginctl enable-linger me' }),
      machine('pi', { noSandbox: 'nono could not be verified' }),
      machine('old', { status: 'rebuilt' }),
      machine('stage', { status: 'connecting', lastSeen: now }),
      machine('spare', { status: 'needs_install' }),
    ]);
    renderSidebar();

    expect(header('box').textContent).toBe('boxOffline · 3m');
    expect(header('lab').textContent).toBe('labNeeds login · Log in');
    expect(header('upd').textContent).toBe('updUpdate');
    expect(header('nas').textContent).toBe('nasStops on logout · Fix');
    expect(header('pi').textContent).toBe('piNo sandbox · Details');
    expect(header('old').textContent).toBe('oldRebuilt · Connect');
    expect(header('stage').textContent).toBe('stageReconnecting…');
    expect(header('spare').textContent).toBe('spareNot installed · Install');

    expect(group(BOX.path).parentElement!.dataset.offline).toBe('true');
    expect(group(LAB.path).parentElement!.dataset.offline).toBe('true');
    expect(group(LOCAL.path).parentElement!.dataset.offline).toBeUndefined();

    fireEvent.click(within(header('lab')).getByRole('button', { name: 'Log in' }));
    await waitFor(() =>
      expect(addProjectTerminal).toHaveBeenCalledWith('/home', expect.anything(), { label: 'Log in to lab' }),
    );
    for (const [host, link] of [
      ['upd', 'Update'],
      ['nas', 'Fix'],
      ['old', 'Connect'],
      ['spare', 'Install'],
    ]) {
      fireEvent.click(within(header(host)).getByRole('button', { name: link }));
      expect(useMachineStore.getState().sheet).toBe(host);
    }

    fireEvent.contextMenu(header('box'));
    fireEvent.click(await within(document.body).findByText('Stop Sessions Here'));
    await waitFor(() => expect(useStopAllStore.getState().target).toBe('box'));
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
