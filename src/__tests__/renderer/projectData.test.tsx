import { describe, test, expect, beforeEach, vi } from 'vitest';
import { useProjectStore } from '../../stores/projectStore';
import { useAppStore } from '../../stores/appStore';
import { useMachineStore } from '../../stores/machineStore';
import {
  deleteHook,
  getProjectConfig,
  getProjectTasks,
  loadProjectConfig,
  loadTasks,
  moveTask,
  refreshProjectData,
  saveTaskOpening,
  saveHook,
  useProjectDataStore,
} from '../../stores/projectDataStore';
import type { MachineInfo, TaskWithWorkspace } from '../../types';
import { DEFAULT_TASK_OPENING } from '../../chat/preferences';

function makeTask(taskNumber: number, status: string, order: number): TaskWithWorkspace {
  return {
    taskNumber,
    name: `Task ${taskNumber}`,
    status: status as TaskWithWorkspace['status'],
    order,
    createdAt: '2026-01-01T00:00:00Z',
  };
}

function column(projectPath: string, status: string): number[] {
  return getProjectTasks(projectPath)
    .filter((t) => t.status === status)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((t) => t.taskNumber);
}

beforeEach(() => {
  useProjectStore.setState({ toasts: [] });
  useProjectDataStore.setState({ configByProject: {}, scriptsByProject: {} });
  useAppStore.setState({
    projects: [
      { path: '/a', name: 'a' },
      { path: '/b', name: 'b' },
    ],
    taskCacheByProject: {},
    homeRecents: null,
  });
  vi.mocked(window.api.task.reorder).mockResolvedValue({ success: true });
});

describe('project tasks', () => {
  test('each project keeps its own tasks, and a late load is overtaken by a later one for the same project', async () => {
    let resolveStale!: (tasks: TaskWithWorkspace[]) => void;
    vi.mocked(window.api.task.getAll)
      .mockImplementationOnce(() => new Promise((res) => (resolveStale = res)))
      .mockResolvedValueOnce([makeTask(2, 'todo', 0)])
      .mockResolvedValueOnce([makeTask(9, 'in_progress', 0)]);

    const stale = loadTasks('/a');
    await loadTasks('/a');
    await loadTasks('/b');
    resolveStale([makeTask(1, 'todo', 0)]);
    await stale;

    expect(column('/a', 'todo')).toEqual([2]);
    expect(column('/b', 'in_progress')).toEqual([9]);
    expect(useAppStore.getState().homeRecents?.map((r) => [r.project.path, r.taskNumber])).toEqual(
      expect.arrayContaining([
        ['/a', 2],
        ['/b', 9],
      ]),
    );

    // A CLI change to a project nobody is looking at still reaches it.
    vi.mocked(window.api.task.getAll).mockResolvedValueOnce([makeTask(9, 'done', 0)]);
    refreshProjectData('/b', 'tasks');
    await vi.waitFor(() => expect(column('/b', 'done')).toEqual([9]));
  });

  test('a project on a machine that is not connected keeps its last tasks quietly; a failure anywhere else is reported', async () => {
    const remote = 'ssh://gpu-server/home/me/ml';
    const machine = (status: MachineInfo['status']): MachineInfo => ({
      host: 'gpu-server',
      enabled: true,
      added: false,
      status,
    });
    vi.mocked(window.api.task.getAll).mockResolvedValueOnce([makeTask(1, 'todo', 0)]);
    await loadTasks(remote);

    useMachineStore.setState({ machines: [machine('needs_login')] });
    vi.mocked(window.api.task.getAll).mockRejectedValueOnce(new Error('gpu-server is not connected'));
    await loadTasks(remote);
    expect(column(remote, 'todo')).toEqual([1]);
    expect(useProjectStore.getState().toasts).toEqual([]);

    useMachineStore.setState({ machines: [machine('connected')] });
    vi.mocked(window.api.task.getAll).mockRejectedValueOnce(new Error('disk full'));
    await loadTasks(remote);
    expect(useProjectStore.getState().toasts.map((t) => t.message)).toEqual(['Failed to load tasks: disk full']);
  });

  test('moving a task reorders its column at once, and rolls back when the write fails', async () => {
    useAppStore
      .getState()
      .updateProjectTaskCache('/a', [makeTask(1, 'todo', 0), makeTask(2, 'todo', 1), makeTask(3, 'in_progress', 0)]);

    const move = moveTask('/a', 1, 'in_progress', 1);
    expect(column('/a', 'in_progress')).toEqual([3, 1]);
    expect(column('/a', 'todo')).toEqual([2]);
    await move;

    await moveTask('/a', 2, 'todo', 0);
    vi.mocked(window.api.task.reorder).mockResolvedValueOnce({ success: false });
    await moveTask('/a', 2, 'in_progress', 0);
    expect(column('/a', 'todo')).toEqual([2]);
    expect(column('/a', 'in_progress')).toEqual([3, 1]);
    expect(useProjectStore.getState().toasts.map((t) => t.message)).toContain('Failed to move task');
  });
});

describe('project config', () => {
  test('is loaded per project, keeps what it had when a load fails, and reflects a saved or deleted hook and chat start', async () => {
    const statuses = [
      { providerId: 'nono' as const, available: true },
      { providerId: 'custom' as const, available: false, detail: 'Set a launcher first.' },
    ];
    const editor = { id: 'e', type: 'editor' as const, name: 'edit', command: 'code' };
    vi.mocked(window.api.sandbox.status).mockResolvedValueOnce(statuses).mockResolvedValueOnce([]);
    vi.mocked(window.api.hooks.get).mockResolvedValueOnce({ editor }).mockResolvedValueOnce({});
    const stored: Record<string, string> = {
      'defaultSandbox:/a': 'nono',
      'sandboxCliAccess:/a': 'task',
      'chat:taskStart:/b': JSON.stringify({ setup: 'npm ci' }),
    };
    vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) => stored[key]);
    vi.mocked(window.api.globalSettings.set).mockImplementation(async (key, value) => {
      stored[key] = value;
      return { success: true };
    });

    await loadProjectConfig('/a');
    await loadProjectConfig('/b');
    expect(getProjectConfig('/a')).toEqual({
      sandboxStatuses: statuses,
      availableSandboxProviders: ['nono'],
      hooks: { editor },
      defaultSandbox: 'nono',
      sandboxCliAccess: 'task',
      taskOpening: DEFAULT_TASK_OPENING,
    });
    expect(getProjectConfig('/b')).toMatchObject({
      availableSandboxProviders: [],
      hooks: {},
      defaultSandbox: 'none',
      sandboxCliAccess: 'read',
      taskOpening: { chatHooks: { start: { script: 'npm ci', message: '$OUIJIT_TASK_DESCRIPTION' } } },
    });

    vi.mocked(window.api.sandbox.status).mockRejectedValueOnce(new Error('boom'));
    await loadProjectConfig('/a');
    expect(getProjectConfig('/a')?.hooks).toEqual({ editor });

    const run = { id: 'r', type: 'run' as const, name: 'Run', command: 'npm run dev' };
    vi.mocked(window.api.hooks.save).mockResolvedValueOnce({ success: true });
    await saveHook('/b', run);
    vi.mocked(window.api.hooks.save).mockResolvedValueOnce({ success: false });
    await saveHook('/b', { ...run, command: 'make dev' });
    expect(getProjectConfig('/b')?.hooks).toEqual({ run });
    expect(getProjectConfig('/a')?.hooks).toEqual({ editor });

    await deleteHook('/b', 'run');
    expect(getProjectConfig('/b')?.hooks).toEqual({});
    expect(window.api.hooks.delete).toHaveBeenCalledWith('/b', 'run');

    // An emptied start message stays empty rather than going back to the default.
    const chatStart = {
      ...DEFAULT_TASK_OPENING,
      surface: 'chat' as const,
      agent: 'codex' as const,
      chatHooks: { ...DEFAULT_TASK_OPENING.chatHooks, start: { script: 'npm ci', message: '' } },
    };
    expect(await saveTaskOpening('/b', chatStart)).toBe(true);
    expect(getProjectConfig('/b')?.taskOpening).toEqual(chatStart);
    await loadProjectConfig('/b');
    expect(getProjectConfig('/b')?.taskOpening).toEqual(chatStart);
  });
});
