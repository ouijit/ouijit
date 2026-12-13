import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { OnboardingPanel } from '../../components/kanban/OnboardingPanel';
import { KanbanBoard } from '../../components/kanban/KanbanBoard';
import { useAppStore } from '../../stores/appStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useProjectDataStore } from '../../stores/projectDataStore';
import { DEFAULT_TASK_OPENING } from '../../chat/preferences';
import type { TaskWithWorkspace } from '../../types';
import { seedProject } from './seedProject';

const hookButton = (column: string) =>
  document.querySelector(`.kanban-column[data-status="${column}"] button`) as HTMLButtonElement;
const marked = (column: string) => hookButton(column).className.includes('!text-accent');

test('the practice-task intro only appears on a board with no tasks', async () => {
  useAppStore.setState({ onboardingSoftDismissed: false });
  seedProject('/project', { tasks: [], hooks: {} });
  vi.mocked(window.api.globalSettings.get).mockResolvedValue(
    JSON.stringify({
      version: 1,
      firstProjectPath: '/project',
      source: 'added',
      seededTaskNumber: null,
      dismissed: false,
    }),
  );

  render(<OnboardingPanel projectPath="/project" onConfigureCliAgent={vi.fn()} onOpenHelp={vi.fn()} />);
  expect(await screen.findByRole('button', { name: /Try a practice task/ })).toBeTruthy();

  seedProject('/project', { tasks: [{ taskNumber: 7, status: 'in_review' } as TaskWithWorkspace] });
  await waitFor(() => expect(screen.queryByRole('button', { name: /Try a practice task/ })).toBeNull());
});

test('a column marks and edits the hooks of what new tasks open as', async () => {
  useAppStore.setState({ onboardingSoftDismissed: false });
  useHomeChatStore.setState({ enabled: false });
  const practiceTask: TaskWithWorkspace = {
    taskNumber: 1,
    name: 'Your first task',
    status: 'todo',
    order: 0,
    createdAt: '',
  };
  vi.mocked(window.api.task.getAll).mockResolvedValue([practiceTask]);
  seedProject('/project', {
    tasks: [practiceTask],
    hooks: { done: { id: 'd', type: 'done', name: 'Done', command: 'git push' } },
  });
  useProjectDataStore.setState((s) => ({
    configByProject: {
      ...s.configByProject,
      '/project': {
        ...s.configByProject['/project'],
        taskOpening: {
          ...DEFAULT_TASK_OPENING,
          surface: 'chat',
          chatHooks: {
            ...DEFAULT_TASK_OPENING.chatHooks,
            start: { script: '', message: 'Begin' },
            review: { script: 'npm test', message: 'Check it' },
            continue: { script: '  ', message: '' },
          },
        },
      },
    },
  }));
  vi.mocked(window.api.globalSettings.get).mockResolvedValue(
    JSON.stringify({
      version: 1,
      firstProjectPath: '/project',
      source: 'added',
      seededTaskNumber: 1,
      dismissed: false,
    }),
  );
  render(<KanbanBoard projectPath="/project" onTerminalOpened={vi.fn()} />);

  expect(await screen.findByRole('button', { name: 'Configure start hook' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Use this' })).toBeTruthy();
  expect([marked('in_progress'), marked('in_review'), marked('done')]).toEqual([false, false, true]);

  fireEvent.click(hookButton('in_review'));
  expect(await screen.findByText('Review Hook')).toBeTruthy();
  expect(screen.queryByDisplayValue('Check it')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByText('Review Hook')).toBeNull());

  act(() => useHomeChatStore.setState({ enabled: true }));
  expect([marked('in_progress'), marked('in_review'), marked('done')]).toEqual([true, true, false]);
  expect(screen.getByRole('button', { name: 'Edit start hook' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Use this' })).toBeNull();

  fireEvent.click(hookButton('in_review'));
  expect(await screen.findByDisplayValue('Check it')).toBeTruthy();
  expect(screen.getByDisplayValue('npm test')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByDisplayValue('Check it')).toBeNull());

  fireEvent.click(hookButton('in_progress'));
  expect(await screen.findByDisplayValue('Begin')).toBeTruthy();
});
