import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { useAppStore } from '../../stores/appStore';
import { useUIStore } from '../../stores/uiStore';
import { useMachineStore } from '../../stores/machineStore';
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
const GONE = { path: 'ssh://gone/x', name: 'Orphan' };

function machine(host: string, over: Partial<MachineInfo> = {}): MachineInfo {
  return { host, enabled: true, added: true, status: 'idle', forwardAgent: false, startAtBoot: false, ...over };
}

function seed(ptyId: string, over: Partial<TerminalDisplayState>) {
  useTerminalStore.getState().addTerminal(over.projectPath!, ptyId, { ...DEFAULT_DISPLAY_STATE, ...over });
}

const header = (host: string) => document.querySelector<HTMLElement>(`[data-machine="${host}"]`)!;
const sectionOf = (host: string) => document.querySelector<HTMLElement>(`[data-machine-section="${host}"]`)!;
const setMachines = (machines: MachineInfo[]) => act(() => useMachineStore.getState().setMachines(machines));

beforeEach(() => {
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useUIStore.setState(useUIStore.getInitialState(), true);
  useMachineStore.setState({ machines: [] });
  useAppStore.setState({ projects: [LOCAL, BOX, LAB, GONE], taskCacheByProject: {}, viewByProject: {} });
  useAppStore.getState().select({ kind: 'none' });
});

describe('machines in the sidebar', () => {
  test('groups projects under their machine, says what each one needs, and offers the fix', async () => {
    useAppStore.setState({ projects: [LOCAL] });
    const { rerender } = render(<Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />);
    // With nothing but this computer, the tree is as it always was.
    expect(document.querySelector('[data-machine]')).toBeNull();

    useAppStore.setState({ projects: [LOCAL, BOX, LAB, GONE] });
    setMachines([
      machine('box', { status: 'connected', linger: 'sudo loginctl enable-linger me' }),
      machine('lab', { status: 'needs_login' }),
      machine('off', { status: 'idle' }),
      machine('hidden', { enabled: false }),
    ]);
    rerender(<Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />);

    expect([...document.querySelectorAll<HTMLElement>('[data-machine]')].map((h) => h.dataset.machine)).toEqual([
      'local',
      'box',
      'lab',
      'off',
      'gone',
    ]);
    expect(header('local').textContent).toBe('This computer');
    expect(within(sectionOf('local')).getByText('Alpha')).toBeTruthy();
    expect(within(sectionOf('box')).getByText('Api')).toBeTruthy();
    expect(within(sectionOf('gone')).getByText('Orphan')).toBeTruthy();

    // Connected says nothing more; the rest say what they are waiting on.
    expect(header('box').textContent).toBe('box');
    expect(header('lab').textContent).toContain('Needs login');
    expect(header('off').textContent).toContain('Not connected');

    // Only what is connected can be worked with; the rest is dimmed.
    const group = (path: string) => document.querySelector<HTMLElement>(`[data-group="${path}"]`)!.parentElement!;
    expect(group(BOX.path).dataset.offline).toBeUndefined();
    expect(group(LAB.path).dataset.offline).toBe('true');
    expect(group(LOCAL.path).dataset.offline).toBeUndefined();

    // Needs login opens a login terminal on that machine.
    fireEvent.click(within(header('lab')).getByRole('button', { name: 'Log in' }));
    await waitFor(() =>
      expect(addProjectTerminal).toHaveBeenCalledWith('/home', expect.anything(), { label: 'Log in to lab' }),
    );

    // An idle machine dials when its name is clicked; a connected one does not.
    fireEvent.click(within(header('off')).getByRole('button', { name: 'off' }));
    expect(window.api.machines.connect).toHaveBeenCalledWith('off');
    expect(within(header('box')).getByRole('button', { name: 'box' })).toHaveProperty('disabled', true);

    // A rebuilt machine is trusted again only when asked.
    setMachines([machine('box', { status: 'rebuilt' })]);
    expect(header('box').textContent).toContain('Rebuilt');
    fireEvent.click(within(header('box')).getByRole('button', { name: 'Connect' }));
    expect(window.api.machines.trust).toHaveBeenCalledWith('box');

    // Linger warns, and hands over the command that fixes it.
    setMachines([machine('box', { status: 'connected', linger: 'sudo loginctl enable-linger me' })]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    fireEvent.click(within(header('box')).getByRole('button', { name: 'Agents on box stop when you disconnect' }));
    const popover = await screen.findByRole('menu');
    expect(popover.textContent).toContain('Agents on box stop when you disconnect');
    fireEvent.click(within(popover).getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('sudo loginctl enable-linger me');
    expect(await within(popover).findByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  test('rows listed away from their project name the machine, and dim while it is not connected', () => {
    setMachines([machine('box', { status: 'connected' }), machine('lab', { status: 'unreachable' })]);
    seed('api-chat', { projectPath: BOX.path, label: 'Refactor auth', surface: 'chat', tags: ['work'] });
    seed('web-shell', { projectPath: LAB.path, label: 'zsh', tags: ['work'] });
    seed('here', { projectPath: LOCAL.path, label: 'Local shell', tags: ['work'] });
    useUIStore.setState({ sidebarGroupMode: 'tag' });
    render(<Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />);

    const row = (ptyId: string) => document.querySelector<HTMLElement>(`[data-sidebar-row][data-pty-id="${ptyId}"]`)!;
    expect(row('api-chat').textContent).toContain('Api · box');
    expect(row('web-shell').textContent).toContain('Web · lab');
    expect(row('here').textContent).toContain('Alpha');
    expect(row('here').textContent).not.toContain('·');

    expect(row('api-chat').dataset.offline).toBeUndefined();
    expect(row('web-shell').dataset.offline).toBe('true');
    expect(row('here').dataset.offline).toBeUndefined();
  });
});
