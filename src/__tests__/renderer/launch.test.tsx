import { describe, test, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Launch, Launching } from '../../App';
import { connectToOuid, launched, useLaunchStore } from '../../stores/launchStore';
import { useAppStore } from '../../stores/appStore';
import { ISSUES_URL } from '../../constants/links';
import type { LaunchTimes, Project, TaskWithWorkspace } from '../../types';

vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  hydrateTerminalFont: () => {},
  resolveTerminalLabel: () => '',
}));

const task = (name: string) =>
  ({ taskNumber: 1, name, status: 'in_progress', createdAt: '2026-12-01T00:00:00Z' }) as TaskWithWorkspace;

describe('launch', () => {
  test('the window renders before ouid answers and asks nothing of it until then, and a machine never holds up the rest', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
    let answer!: (times: LaunchTimes) => void;
    vi.mocked(window.api.whenOuidReady).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const connected = connectToOuid();
    render(
      <Launch>
        <p>the app</p>
      </Launch>,
    );
    expect(useLaunchStore.getState().phase).toBe('connecting');
    expect(screen.queryByText('the app')).toBeNull();
    // A launch that is quick never shows the loader; one still going at 150 ms does.
    expect(screen.queryByRole('status')).toBeNull();
    act(() => vi.advanceTimersByTime(150));
    expect(screen.getByRole('status', { name: 'Starting Ouijit' }).querySelectorAll('.launch-dots b')).toHaveLength(5);
    // Mounted again for the next phase, it is there at once rather than waiting again.
    const again = render(<Launching />);
    expect(screen.getAllByRole('status')).toHaveLength(2);
    again.unmount();
    vi.useRealTimers();

    // An ouid that does not answer turns the loader into what failed and where its log is, until main says it recovered.
    const failed = vi.mocked(window.api.onOuidFailed).mock.calls.at(-1)![0];
    act(() =>
      failed({
        reason: 'unanswered',
        logPath: '~/Library/Application Support/ouijit/ouid/ouid.out.log',
      }),
    );
    expect(screen.queryByRole('status')).toBeNull();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain("Ouijit's background service isn't answering");
    expect(alert.textContent).toContain('Update Ouijit, or restart your computer.');
    expect(alert.textContent).toContain('~/Library/Application Support/ouijit/ouid/ouid.out.log');
    fireEvent.click(within(alert).getByRole('button', { name: 'Report an Issue' }));
    expect(window.api.openExternal).toHaveBeenLastCalledWith(ISSUES_URL);

    // Updating is a way out of it, so what a check finds shows here, without the app.
    fireEvent.click(within(alert).getByRole('button', { name: 'Check for Updates' }));
    expect(window.api.checkForUpdates).toHaveBeenCalledTimes(1);
    act(() => vi.mocked(window.api.onUpdateStatus).mock.calls.at(-1)![0]({ kind: 'checking' }));
    expect(screen.getByText('Checking for updates…')).toBeTruthy();
    act(() => vi.mocked(window.api.onUpdateStatus).mock.calls.at(-1)![0]({ kind: 'done' }));
    act(() =>
      vi
        .mocked(window.api.onUpdateAvailable)
        .mock.calls.at(-1)![0]({
          version: '1.14.1',
          how: '',
          action: { label: 'Install', run: 'curl | sh', cwd: '/home/me' },
        }),
    );
    expect(screen.getByText('Version 1.14.1 is available')).toBeTruthy();
    // Nothing can open a terminal yet.
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    expect(await screen.findByText(/Install command copied/)).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('curl | sh');
    vi.unstubAllGlobals();

    act(() => failed({ reason: 'newer', version: '1.13.0+1765000000000' }));
    expect(screen.getByRole('alert').textContent).toContain('is newer than this app (1.13.0)');
    expect(screen.getByRole('button', { name: 'Check for Updates' })).toBeTruthy();
    act(() => failed(null));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status', { name: 'Starting Ouijit' })).toBeTruthy();

    answer({ processStartAt: 1000, appReadyAt: 1200, ouidStartAt: 1250, connectedAt: 2400 });
    await connected;
    expect(await screen.findByText('the app')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(useLaunchStore.getState()).toMatchObject({
      phase: 'restoring',
      times: { processStartAt: 1000, appReadyAt: 1200, ouidStartAt: 1250, connectedAt: 2400 },
    });

    let machineAnswers!: (tasks: TaskWithWorkspace[]) => void;
    vi.mocked(window.api.task.getAll).mockImplementation((path) =>
      path.startsWith('ssh://')
        ? new Promise((resolve) => (machineAnswers = resolve))
        : Promise.resolve([task('Local work')]),
    );
    useAppStore.getState().setProjects([
      { path: '/work/here', name: 'here' },
      { path: 'ssh://gpu/home/me/there', name: 'there' },
    ] as Project[]);
    await useAppStore.getState().loadHomeRecents();
    expect(useAppStore.getState().taskCacheByProject).toEqual({ '/work/here': [task('Local work')] });
    expect(launched()).toMatchObject({ connectedAt: 2400, restoredAt: expect.any(Number) });
    expect(useLaunchStore.getState().phase).toBe('ready');

    machineAnswers([task('Remote work')]);
    await waitFor(() =>
      expect(useAppStore.getState().taskCacheByProject['ssh://gpu/home/me/there']).toEqual([task('Remote work')]),
    );
    expect(useAppStore.getState().taskCacheByProject['/work/here']).toEqual([task('Local work')]);
  });
});
