import type { DiffFile, PlanFixture } from './MockPanels';

type DiffLine = DiffFile['hunks'][number]['lines'][number];

const context = (content: string, oldNo: number, newNo: number): DiffLine => ({
  type: 'context',
  content,
  oldNo,
  newNo,
});
const added = (content: string, newNo: number): DiffLine => ({ type: 'addition', content, newNo });

export const PLAN: PlanFixture = { filename: 'release.md', body: <h1>Release</h1> };

export const PREVIEW = {
  path: '/docs/automations/',
  title: 'Automations',
  favicon: '/assets/favicon.svg',
};

/** The fix for a task that opened two terminals when it was started twice. */
export const FIX_FILES: DiffFile[] = [
  {
    path: 'src/services/taskStartService.ts',
    status: 'M',
    additions: 4,
    deletions: 0,
    hunks: [
      {
        header: '@@ -399,6 +399,10 @@ async function spawnTerminalForInProgress(',
        lines: [
          context('  if (!task.worktreePath) {', 399, 399),
          context('    // Worktree creation must have failed earlier; nothing to do.', 400, 400),
          context('    return;', 401, 401),
          context('  }', 402, 402),
          added('  if (findTaskTerminal(projectPath, task.taskNumber)) {', 403),
          added("    taskStartLog.info('task already has a terminal', { taskNumber: task.taskNumber });", 404),
          added('    return;', 405),
          added('  }', 406),
          context('', 403, 407),
          context('  if (asChat) {', 404, 408),
        ],
      },
    ],
  },
  {
    path: 'src/__tests__/renderer/taskStartService.test.tsx',
    status: 'M',
    additions: 31,
    deletions: 0,
    hunks: [
      {
        header: "@@ -214,6 +214,37 @@ describe('beginTransition', () => {",
        lines: [
          context('  });', 214, 214),
          context('', 215, 215),
          added(
            "  test('a task started from the CLI while the board is starting it opens one terminal', async () => {",
            216,
          ),
          added('    const task = await startedTask(13);', 217),
          added("    beginTransition(PROJECT, { task, origStatus: 'todo', newStatus: 'in_progress' });", 218),
          added('    await onCliTaskStarted(PROJECT, { taskNumber: 13 });', 219),
          added('    await settled();', 220),
          added('    expect(terminalsFor(13)).toHaveLength(1);', 221),
          added('  });', 222),
        ],
      },
    ],
  },
];
