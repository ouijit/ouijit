import { describe, test, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { trashTasks } from '../../components/kanban/trashTasks';
import { ConfirmPrompts } from '../../components/dialogs/ConfirmDialog';
import { TrashSettingsSection } from '../../components/settings/TrashSettingsSection';
import { useProjectStore } from '../../stores/projectStore';
import { useUIStore } from '../../stores/uiStore';
import { useAppStore } from '../../stores/appStore';
import type { TaskTrashRisk } from '../../trashTypes';

const PROJECT = '/Users/test/project';
const SAFE: TaskTrashRisk = { unmergedCommits: 0, uncommittedFiles: 0, descriptionLength: 12 };

function lastUndo() {
  return useProjectStore.getState().toasts.findLast((t) => t.actionLabel === 'Undo');
}

beforeEach(() => {
  useUIStore.setState(useUIStore.getInitialState(), true);
  useProjectStore.setState({ toasts: [] });
  const tasks = [
    { taskNumber: 1, name: 'Empty card', status: 'todo' as const, createdAt: '' },
    { taskNumber: 2, name: 'Fix auth', status: 'in_progress' as const, createdAt: '' },
  ];
  useAppStore.setState({ taskCacheByProject: { [PROJECT]: tasks } });
  vi.mocked(window.api.task.getAll).mockResolvedValue(tasks);
  vi.mocked(window.api.task.trash).mockClear();
  vi.mocked(window.api.task.restore).mockClear();
});

describe('trashing tasks', () => {
  test('asks first only when work would go with it, says what, and can be undone after', async () => {
    render(<ConfirmPrompts />);

    // Nothing hard to get back: straight to the trash, with Undo on the toast.
    vi.mocked(window.api.task.trashRisk).mockResolvedValueOnce(SAFE);
    await act(() => trashTasks(PROJECT, [1]));
    expect(screen.queryByTestId('dialog')).toBeNull();
    expect(window.api.task.trash).toHaveBeenCalledWith(PROJECT, 1);
    expect(lastUndo()?.message).toBe('Task moved to trash');
    await act(async () => lastUndo()!.onAction!());
    expect(window.api.task.restore).toHaveBeenCalledWith(PROJECT, 1);

    // Unmerged commits and uncommitted files: named, and nothing happens on Cancel.
    const risky: TaskTrashRisk = {
      branch: 'fix-auth',
      base: 'origin/main',
      unmergedCommits: 93,
      uncommittedFiles: 1,
      descriptionLength: 40,
    };
    vi.mocked(window.api.task.trashRisk).mockResolvedValue(risky);
    vi.mocked(window.api.task.trash).mockClear();
    let pending = trashTasks(PROJECT, [2]);
    const dialog = await screen.findByTestId('dialog');
    expect(within(dialog).getByText('Move “Fix auth” to the trash?')).toBeTruthy();
    expect(within(dialog).getByText('fix-auth has 93 commits not on origin/main. The branch is kept.')).toBeTruthy();
    expect(within(dialog).getByText('1 uncommitted file is saved and put back on restore.')).toBeTruthy();
    fireEvent.click(within(dialog).getByTestId('dialog-cancel'));
    await act(() => pending);
    expect(window.api.task.trash).not.toHaveBeenCalled();

    pending = trashTasks(PROJECT, [2]);
    fireEvent.click(await screen.findByTestId('dialog-confirm'));
    await act(() => pending);
    expect(window.api.task.trash).toHaveBeenCalledWith(PROJECT, 2);

    // A check that failed asks too, as does a recorded folder that is not the task's worktree.
    vi.mocked(window.api.task.trash).mockClear();
    const unchecked: TaskTrashRisk = {
      branch: 'fix-auth',
      unmergedCommits: null,
      uncommittedFiles: null,
      descriptionLength: 0,
    };
    const asked: [TaskTrashRisk, string[]][] = [
      [
        unchecked,
        [
          'Could not check fix-auth for unmerged commits. The branch is kept.',
          'Could not check its worktree for uncommitted files.',
        ],
      ],
      [{ ...SAFE, worktreeKept: PROJECT }, [`${PROJECT} is not this task's worktree, so it stays where it is.`]],
    ];
    for (const [risk, lines] of asked) {
      vi.mocked(window.api.task.trashRisk).mockResolvedValue(risk);
      pending = trashTasks(PROJECT, [2]);
      const prompt = await screen.findByTestId('dialog');
      for (const line of lines) expect(within(prompt).getByText(line)).toBeTruthy();
      fireEvent.click(within(prompt).getByTestId('dialog-cancel'));
      await act(() => pending);
    }
    expect(window.api.task.trash).not.toHaveBeenCalled();
  });
});

describe('the Trash section', () => {
  test('restores, or deletes for good after saying what goes with it', async () => {
    vi.mocked(window.api.trash.list).mockResolvedValue({
      tasks: [
        {
          projectPath: PROJECT,
          taskNumber: 2,
          name: 'Fix auth',
          branch: 'fix-auth',
          trashedAt: new Date().toISOString(),
        },
      ],
      chats: [
        { id: 'home-1', title: 'Automatic nono sandboxing', trashedAt: new Date().toISOString(), messages: 14 },
        {
          id: 'pty-1',
          title: 'Sketch the checklist',
          trashedAt: new Date().toISOString(),
          messages: 1,
          projectPath: PROJECT,
        },
      ],
      retentionDays: 30,
    });
    useAppStore.setState({ projects: [{ path: PROJECT, name: 'Project' }] });
    render(
      <>
        <TrashSettingsSection />
        <ConfirmPrompts />
      </>,
    );

    const task = (await screen.findByText('Fix auth')).closest('[data-testid=trash-row]') as HTMLElement;
    expect(within(task).getByText(/T-2 · fix-auth · today/)).toBeTruthy();
    fireEvent.click(within(task).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(window.api.task.restore).toHaveBeenCalledWith(PROJECT, 2));

    fireEvent.click(within(task).getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByTestId('dialog');
    expect(within(dialog).getByText(/Its branch fix-auth is deleted too/)).toBeTruthy();
    fireEvent.click(within(dialog).getByTestId('dialog-confirm'));
    await waitFor(() => expect(window.api.trash.purgeTask).toHaveBeenCalledWith(PROJECT, 2));

    const chat = screen.getByText('Automatic nono sandboxing').closest('[data-testid=trash-row]') as HTMLElement;
    expect(within(chat).getByText(/14 messages/)).toBeTruthy();
    fireEvent.click(within(chat).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(window.api.homeChat.restore).toHaveBeenCalledWith('home-1'));

    // A project's own chat names its project, and goes back to that project's earlier chats.
    const projectChat = screen.getByText('Sketch the checklist').closest('[data-testid=trash-row]') as HTMLElement;
    expect(within(projectChat).getByText(/^Project · 1 message · today$/)).toBeTruthy();
    fireEvent.click(within(projectChat).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(window.api.chat.restore).toHaveBeenCalledWith('pty-1'));
    expect(window.api.chat.cardChats).toHaveBeenCalledWith(PROJECT);
  });
});
