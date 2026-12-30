import { describe, test, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';

import { Sidebar } from '../../components/SidebarReact';
import { addChatCard } from '../../components/chat/chatActions';
import { AppGeneralSettings } from '../../components/settings/AppSettingsSections';
import { RemoveProjectRow } from '../../components/scripts/RemoveProjectRow';
import type { TerminalPanel } from '../../components/terminal/panelTypes';
import { dropEnded } from '../../services/endedSessions';
import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { useTerminalStore, type TerminalDisplayState } from '../../stores/terminalStore';

const ALPHA = { path: '/code/alpha', name: 'Alpha' };
const BETA = { path: '/code/beta', name: 'Beta' };

const script = (status: 'running' | 'success') =>
  ({ id: status, kind: 'runner', scriptName: 'Dev', status }) as TerminalPanel;

function open(projectPath: string, ptyId: string, display: Partial<TerminalDisplayState> = {}): void {
  act(() => useTerminalStore.getState().addTerminal(projectPath, ptyId, { label: ptyId, ...display }));
}

const toasts = () => useProjectStore.getState().toasts.map((toast) => toast.message);
const sidebar = () => screen.getByLabelText('Sidebar').textContent;

const ended = (projectPath: string) => dropEnded({ scope: { projectPath }, kept: [] });

beforeEach(() => {
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useAppStore.setState({ projects: [ALPHA, BETA], taskCacheByProject: {}, viewByProject: {} });
  vi.mocked(window.api.removeProject).mockClear();
  vi.mocked(window.api.refreshProjects).mockResolvedValue([BETA]);
});

describe('removing a project from its settings', () => {
  test('says what it will end once asked, and on yes leaves neither the project nor its sessions in the sidebar', async () => {
    useAppStore.getState().select({ kind: 'page', projectPath: ALPHA.path, page: 'settings' });
    open(BETA.path, 'beta shell');
    render(
      <>
        <Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />
        <RemoveProjectRow projectPath={ALPHA.path} />
      </>,
    );

    const ask = () => fireEvent.click(screen.getByText('Remove…'));
    const rest = 'out of Ouijit with its tasks, chats, hooks and scripts. The folder stays on disk.';
    ask();
    expect(screen.getByText(`Takes it ${rest}`)).toBeTruthy();

    open(ALPHA.path, 'alpha shell', { panels: [script('success')] });
    expect(screen.getByText(`Ends its open terminal and takes it ${rest}`)).toBeTruthy();
    open(ALPHA.path, 'alpha dev', { panels: [script('running')] });
    open(ALPHA.path, 'alpha chat', { surface: 'chat' });
    expect(
      screen.getByText(`Ends its 2 open terminals, 1 chat and 1 running script and takes it ${rest}`),
    ).toBeTruthy();

    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.getByText(`Takes it ${rest}`)).toBeTruthy();
    expect(window.api.removeProject).not.toHaveBeenCalled();
    expect(sidebar()).toContain('alpha chat');

    ask();
    vi.mocked(window.api.removeProject).mockRejectedValueOnce(new Error('database is locked'));
    fireEvent.click(screen.getByText('Remove'));
    await waitFor(() => expect(toasts()).toEqual(['Could not remove the project']));
    expect(sidebar()).toContain('alpha chat');

    vi.mocked(window.api.removeProject).mockImplementationOnce(async (path) => {
      await ended(path);
      return { success: true };
    });
    fireEvent.click(screen.getByText('Remove'));
    await waitFor(() => expect(sidebar()).not.toMatch(/alpha/i));
    expect(window.api.removeProject).toHaveBeenCalledWith(ALPHA.path);
    expect(useAppStore.getState().selection).toEqual({ kind: 'none' });
    expect(sidebar()).toContain('beta shell');

    // A task chat that was still being started opens no card on what is gone.
    vi.mocked(window.api.task.getByNumber).mockResolvedValue(null);
    await act(async () => {
      expect(await addChatCard(ALPHA.path, { taskId: 1, worktree: { path: '/wt/T-1', branch: 'fix' } })).toBe(false);
    });
    expect(window.api.chat.start).not.toHaveBeenCalled();
    expect(sidebar()).not.toMatch(/alpha/i);
  });
});

describe('forgetting projects when the projects folder changes', () => {
  test('says open sessions end, and clears them from the sidebar except for a project that could not be forgotten', async () => {
    Object.assign(window.api, {
      prepareProjectsFolderChange: vi.fn().mockResolvedValue({
        status: 'needs-decision',
        affected: [ALPHA, BETA].map((project) => ({ ...project, hasActiveSessions: true })),
      }),
      applyProjectsFolderChange: vi.fn(async () => {
        await ended(ALPHA.path);
        return { committed: true, moved: [], failed: [{ path: BETA.path, error: 'database is locked' }] };
      }),
    });
    vi.mocked(window.api.showFolderPicker).mockResolvedValue({ canceled: false, filePaths: ['/new'] });
    open(ALPHA.path, 'alpha shell');
    open(BETA.path, 'beta shell');
    render(
      <>
        <Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />
        <AppGeneralSettings />
      </>,
    );

    fireEvent.click(await screen.findByText('Change…'));
    fireEvent.click(await screen.findByText('Forget them'));
    expect(screen.getByText(/ending any open terminals, chats and running scripts/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('dialog-apply'));

    await waitFor(() => expect(sidebar()).not.toMatch(/alpha/i));
    expect(window.api.applyProjectsFolderChange).toHaveBeenCalledWith('/new', 'forget');
    expect(toasts()).toEqual(
      expect.arrayContaining([`Could not forget ${BETA.path}: database is locked`, 'Forgot 1 project']),
    );
    expect(sidebar()).toContain('beta shell');
  });
});
