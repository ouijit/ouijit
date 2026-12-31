import { beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { MainView } from '../../components/MainView';
import { TitleBar } from '../../components/TitleBarReact';
import { useTerminalShortcuts } from '../../components/terminal/terminalShortcuts';
import { addProjectTerminal } from '../../components/terminal/terminalActions';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { dropEnded } from '../../services/endedSessions';
import { useAppStore } from '../../stores/appStore';
import { useUIStore } from '../../stores/uiStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { useCanvasStore } from '../../stores/canvasStore';
import { useExperimentalStore } from '../../stores/experimentalStore';
import { useProjectStore } from '../../stores/projectStore';
import { NO_CAPABILITIES } from '../../chat/model';
import type { SandboxProviderStatus, TaskWithWorkspace } from '../../types';

export const ALPHA = { path: '/code/alpha', name: 'Alpha' };

export const BRAVO = { path: '/code/bravo', name: 'Bravo' };

export const HOME = '/Users/test';

export function task(over: Partial<TaskWithWorkspace>): TaskWithWorkspace {
  return { taskNumber: 1, name: 'Task', status: 'in_progress', order: 0, createdAt: '2026-10-01T00:00:00Z', ...over };
}

export const TASKS: Record<string, TaskWithWorkspace[]> = {
  [ALPHA.path]: [
    task({ taskNumber: 8, name: 'Ship it', status: 'in_progress', order: 1, branch: 't-8', worktreePath: '/wt/8' }),
    task({ taskNumber: 9, name: 'Write docs', status: 'in_review', order: 0, branch: 't-9', worktreePath: '/wt/9' }),
    task({ taskNumber: 10, name: 'Plan it', status: 'todo', order: 0 }),
    task({ taskNumber: 11, name: 'Tidy up', status: 'in_progress', order: 0, branch: 't-11', worktreePath: '/wt/11' }),
  ],
  [BRAVO.path]: [task({ taskNumber: 3, name: 'Pricing page', branch: 't-3', worktreePath: '/wt/3' })],
};

export let spawned: string[];

/** Two projects with their tasks, nothing open, and a clock that only moves when told to. */
export function setUpTwoProjects(): void {
  beforeEach(() => {
    window.api.sessions.onEnded((ended) => void dropEnded(ended));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    terminalInstances.clear();
    useTerminalStore.setState(useTerminalStore.getInitialState(), true);
    useUIStore.setState(useUIStore.getInitialState(), true);
    useAppStore.setState({ projects: [ALPHA, BRAVO], taskCacheByProject: { ...TASKS }, viewByProject: {} });
    useCanvasStore.setState({ canvasByProject: {} });
    useProjectStore.getState().setTerminalLayout('stack');
    useExperimentalStore.setState({ flagsByProject: {} });
    vi.mocked(window.api.sandbox.status).mockResolvedValue([]);
    vi.mocked(window.api.globalSettings.get).mockResolvedValue(undefined);
    vi.mocked(window.api.hooks.get).mockResolvedValue({});
    useAppStore.getState().select({ kind: 'none' });
    spawned = [];
    vi.mocked(window.api.task.getAll).mockImplementation(async (path) => TASKS[path] ?? []);
    vi.mocked(window.api.task.getByNumber).mockImplementation(
      async (path, n) => TASKS[path]?.find((t) => t.taskNumber === n) ?? null,
    );
    vi.mocked(window.api.task.checkWorktree).mockImplementation(async (_path, n) => ({
      status: 'present',
      worktreePath: `/wt/${n}`,
    }));
    vi.mocked(window.api.pty.spawn).mockImplementation(async (options) => {
      const ptyId = options.ptyId ?? `pty-${spawned.length + 1}`;
      spawned.push(ptyId);
      return { success: true, ptyId };
    });
  });
  afterEach(() => vi.useRealTimers());
}

export function sandboxByDefault(projectPath: string): void {
  vi.mocked(window.api.sandbox.status).mockResolvedValue([
    { providerId: 'nono', available: true } satisfies SandboxProviderStatus,
  ]);
  vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) =>
    key === `defaultSandbox:${projectPath}` ? 'nono' : undefined,
  );
}

export const tick = (ms: number) => vi.setSystemTime(Date.now() + ms);

export const press = (key: string) => fireEvent.keyDown(document.body, { key, metaKey: true, ctrlKey: true });

export const display = (ptyId: string) => useTerminalStore.getState().displayStates[ptyId];

export const front = () => document.querySelector<HTMLElement>('.project-card--active')?.dataset.ptyId;

export const cards = () =>
  [...document.querySelectorAll<HTMLElement>('.project-card')].map((c) => c.dataset.ptyId).sort();

export const sidebar = () => screen.getByRole('complementary', { name: 'Sidebar' });

export const section = (name: string) => within(sidebar()).getByRole('region', { name });

/** A row's clickable title, found by the text it shows. */
export const row = (scope: HTMLElement, title: string) =>
  within(scope).getAllByText(title, { selector: 'span' })[0].closest('button')!;

/** Unread and waiting rows say so in weight alone. */
export const bold = (scope: HTMLElement, title: string) =>
  within(row(scope, title)).getByText(title, { selector: 'span' }).style.fontWeight === '600';

export const chatInfo = (id: string) => ({
  id,
  role: 'card' as const,
  label: 'Ship it',
  agent: 'claude' as const,
  agentSessionId: null,
  projectPath: ALPHA.path,
  cwd: '/wt/8',
  worktreePath: '/wt/8',
  sandbox: null,
  taskId: null as number | null,
  status: 'idle' as const,
  capabilities: NO_CAPABILITIES,
  models: [],
  efforts: [],
  modes: [],
  commands: [],
});

export const pinnedRowNow = (id: string) =>
  within(sidebar()).getByRole('group', { name: 'Pinned chats' }).querySelector<HTMLElement>(`[data-chat="${id}"]`)!;

export const pickView = async (name: string) => {
  fireEvent.click(within(sidebar()).getByRole('button', { name: 'View' }));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
};

export async function spawn(projectPath: string, taskId?: number): Promise<string> {
  await act(async () => {
    await addProjectTerminal(projectPath, undefined, {
      taskId,
      existingWorktree: taskId ? { path: `/wt/${taskId}`, branch: `t-${taskId}`, createdAt: '' } : undefined,
      skipAutoHook: true,
    });
  });
  return spawned[spawned.length - 1];
}

export function App() {
  useTerminalShortcuts();
  return (
    <>
      <TitleBar />
      <Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />
      <MainView />
    </>
  );
}
