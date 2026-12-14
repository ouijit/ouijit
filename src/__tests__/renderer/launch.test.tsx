import { describe, test, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { Launch } from '../../App';
import { connectToOuid, launched, useLaunchStore } from '../../stores/launchStore';
import { useAppStore } from '../../stores/appStore';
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

    answer({ processStartAt: 1000, appReadyAt: 1200, ouidStartAt: 1250, connectedAt: 2400 });
    await connected;
    expect(await screen.findByText('the app')).toBeTruthy();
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
