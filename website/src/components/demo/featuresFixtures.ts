import type { TaskWithWorkspace } from '../../ouijit-ui/types';
import type { TerminalDisplayState } from '../../ouijit-ui/terminalDisplay';
import { DEFAULT_DISPLAY_STATE } from '../../ouijit-ui/terminalDisplay';
import type { SidebarSession } from './MockSidebar';

const PROJECT_PATH = '/demo/horizon';

function term(partial: Partial<TerminalDisplayState> & { ptyId: string }): TerminalDisplayState {
  return {
    ...DEFAULT_DISPLAY_STATE,
    projectPath: PROJECT_PATH,
    ...partial,
  };
}

/**
 * A more populated project fixture for the features page.
 * Spreads work across all four statuses so the board reads as a real project.
 *
 * T-101 is the focal in_progress task; its terminal stack is what overlaps the
 * board in the workspace scene.
 */
export const featuresTasks: TaskWithWorkspace[] = [
  // Todo
  {
    taskNumber: 118,
    name: 'Wire payment retries to dunning queue',
    status: 'todo',
    branch: 'wire-payment-retries',
    worktreePath: '/demo/horizon/.ouijit/worktrees/T-118',
    createdAt: '2026-05-08T08:00:00Z',
  },
  {
    taskNumber: 117,
    name: 'Add CSV export to invoices table',
    status: 'todo',
    branch: 'invoices-csv-export',
    worktreePath: '/demo/horizon/.ouijit/worktrees/T-117',
    createdAt: '2026-05-08T07:30:00Z',
  },
  {
    taskNumber: 116,
    name: 'Bump deps for security advisory',
    status: 'todo',
    branch: 'bump-deps-advisory',
    worktreePath: '/demo/horizon/.ouijit/worktrees/T-116',
    createdAt: '2026-05-07T17:00:00Z',
  },

  // In Progress: T-103 leads the column with the lighter 2-terminal setup;
  // T-101 sits below it as the focal task whose 4-terminal stack overlaps
  // the bottom-right corner of the board.
  {
    taskNumber: 103,
    name: 'Polish invitation email',
    status: 'in_progress',
    branch: 'polish-invitation-email',
    worktreePath: '/demo/horizon/.ouijit/worktrees/T-103',
    createdAt: '2026-05-06T10:00:00Z',
  },
  {
    taskNumber: 101,
    name: 'Rework onboarding flow',
    status: 'in_progress',
    branch: 'rework-onboarding',
    worktreePath: '/demo/horizon/.ouijit/worktrees/T-101',
    createdAt: '2026-05-06T10:00:00Z',
    prompt:
      'Split the existing single-page onboarding into a stepper with saved progress, and move the welcome copy into a reusable intro component so the marketing site can embed it too.',
  },
  {
    taskNumber: 104,
    name: 'Refine CTA button hover states',
    status: 'in_progress',
    branch: 'refine-cta-hover',
    worktreePath: '/demo/horizon/.ouijit/worktrees/T-104',
    createdAt: '2026-05-07T10:00:00Z',
    parentTaskNumber: 103,
  },
  {
    taskNumber: 105,
    name: 'Audit accessibility on settings dialog',
    status: 'in_progress',
    branch: 'a11y-settings',
    worktreePath: '/demo/horizon/.ouijit/worktrees/T-105',
    createdAt: '2026-05-07T11:00:00Z',
  },

  // In Review
  {
    taskNumber: 99,
    name: 'Speed up search index build',
    status: 'in_review',
    branch: 'speed-search-index',
    worktreePath: '/demo/horizon/.ouijit/worktrees/T-99',
    createdAt: '2026-05-07T13:30:00Z',
  },
  {
    taskNumber: 98,
    name: 'Refactor billing webhook router',
    status: 'in_review',
    branch: 'billing-webhook-router',
    worktreePath: '/demo/horizon/.ouijit/worktrees/T-98',
    createdAt: '2026-05-06T15:00:00Z',
  },

  // Done
  {
    taskNumber: 95,
    name: 'Restore login redirect after timeout',
    status: 'done',
    branch: 'login-redirect',
    worktreePath: '/demo/horizon/.ouijit/worktrees/T-95',
    createdAt: '2026-05-05T09:00:00Z',
  },
  {
    taskNumber: 94,
    name: 'Add per-row selection to invoices',
    status: 'done',
    branch: 'invoices-row-select',
    worktreePath: '/demo/horizon/.ouijit/worktrees/T-94',
    createdAt: '2026-05-05T08:00:00Z',
  },
];

/**
 * Connected terminals per task, and the single source for the four fixture
 * terminals: the stack, the board rows and the palette all read them from
 * here, so one pty reads the same on every surface.
 *
 * Labels are what resolveTerminalLabel would return: a task's name if it has
 * one, then its branch, then a script's name, then 'Shell'. A task name wins
 * before anything else is consulted, so every terminal opened inside a task
 * carries it — the dev server included, however it was started.
 */
export const featuresTerminalsByTask: Record<number, TerminalDisplayState[]> = {
  101: [
    term({
      ptyId: 'pty-101-claude',
      label: 'Rework onboarding flow',
      status: 'thinking',
      lastOscTitle: 'Editing onboarding stepper...',
      taskId: 101,
    }),
    term({
      ptyId: 'pty-101-dev',
      label: 'Rework onboarding flow',
      status: 'ready',
      lastOscTitle: 'live dev server',
      taskId: 101,
    }),
  ],
  103: [
    term({
      ptyId: 'pty-103-test',
      label: 'Polish invitation email',
      status: 'ready',
      lastOscTitle: 'Tightened subject and brand tokens',
      taskId: 103,
    }),
  ],
  105: [
    term({
      ptyId: 'pty-105-shell',
      label: 'Audit accessibility on settings dialog',
      status: 'thinking',
      lastOscTitle: 'Investigating contrast at SettingsDialog:121',
      taskId: 105,
    }),
  ],
};

/** Branches for the terminals the stack draws; the board rows don't show one. */
export const FEATURES_BRANCHES: Record<string, string> = {
  'pty-101-claude': 'rework-onboarding',
  'pty-101-dev': 'rework-onboarding',
  'pty-103-test': 'polish-invitation-email',
};

/**
 * The project the app's screenshot pipeline seeds (src/capture/seedData.json),
 * as the chat scenes show it, so a scene and its capture hold the same tasks.
 * Tasks 13 to 15, the ones Chat splits a concept's work into, come from chatConcepts.
 */
const CHAT_PROJECT = '/Users/you/Code/horizon';

function captureTask(
  taskNumber: number,
  name: string,
  status: TaskWithWorkspace['status'],
  branch?: string,
): TaskWithWorkspace {
  return {
    taskNumber,
    name,
    status,
    branch,
    worktreePath: branch ? `${CHAT_PROJECT}-worktrees/T-${taskNumber}` : undefined,
    createdAt: '2026-12-08T09:00:00Z',
  };
}

export const chatBaseTasks: TaskWithWorkspace[] = [
  captureTask(1, 'Rework onboarding flow', 'in_progress', 'rework-onboarding-flow-124'),
  captureTask(2, 'Add activity feed to dashboard', 'in_progress', 'dashboard-activity-feed-120'),
  captureTask(3, 'Polish invitation email template', 'in_progress', 'invite-email-polish-119'),
  captureTask(4, 'Refine CTA button hover states', 'in_progress', 'cta-hover-states-121'),
  captureTask(5, 'Wire settings sync across windows', 'todo'),
  captureTask(6, 'Ship keyboard shortcuts cheatsheet', 'todo'),
  captureTask(7, 'Fix table flicker on column resize', 'todo'),
  captureTask(8, 'Speed up initial workspace scan', 'in_review', 'speed-up-workspace-scan-116'),
  captureTask(9, 'Harden session auth middleware', 'in_review', 'harden-session-auth-115'),
  captureTask(10, 'Make charts opt-in via feature flag', 'done', 'charts-feature-flag-110'),
  captureTask(11, 'Bulk row actions', 'done', 'bulk-row-actions-108'),
  captureTask(12, 'Add CSV export to the reports page', 'done', 'reports-csv-export-105'),
];

/** What tasks 1 to 4 have open in the capture, all terminals. */
export const chatBaseSessions: Record<number, SidebarSession[]> = {
  1: [
    { ptyId: 'capture-pty-1a', label: 'Rework onboarding flow', status: 'thinking' },
  ],
  2: [{ ptyId: 'capture-pty-2', label: 'Add activity feed to dashboard', status: 'thinking' }],
  3: [{ ptyId: 'capture-pty-3', label: 'Polish invitation email template', status: 'thinking' }],
  4: [{ ptyId: 'capture-pty-4', label: 'Refine CTA button hover states', status: 'thinking', sandboxed: true }],
};
