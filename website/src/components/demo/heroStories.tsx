import type { ChatFixtureNode, ChatStep } from '../../ouijit-ui/components/chat/types';
import type { MockDiffPanel, PlanFixture } from './MockPanels';
import type { DemoProject } from './MockSidebar';

type DiffFixture = Parameters<typeof MockDiffPanel>[0]['fixture'];
type DiffLine = DiffFixture['files'][number]['hunks'][number]['lines'][number];

interface HeroTask {
  nodes: ChatFixtureNode[];
  diff: DiffFixture;
}

export const PROJECT: DemoProject = { name: 'ouijit', initials: 'OU', color: '#4ea1ff' };
export const CHAT_TITLE = 'Before the beta';

export const SPAWN = 13;
export const FLAKY = 14;
export const RELEASE = 15;
export const HERO_NUMBERS = [SPAWN, FLAKY, RELEASE];

const NAMES: Record<number, string> = {
  [SPAWN]: 'Fix the double spawn when a task is started twice',
  [FLAKY]: 'Fix the flaky worktree cleanup test',
  [RELEASE]: 'Write the 1.12 page',
};
export const nameOf = (n: number) => NAMES[n] ?? '';

export const PREVIEW = {
  url: 'ouijit.com/1.12',
  href: '/1.12',
  frame: '/1.12?in=hero',
  title: "What's new in 1.12",
  favicon: '/assets/favicon.svg',
};

const command = (title: string, status?: ChatStep['status']): ChatStep => ({ tool: 'command', title, status });
const edit = (path: string, added: number, removed = 0): ChatStep => ({ tool: 'edit', title: path, added, removed });
const read = (path: string): ChatStep => ({ tool: 'read', title: path });
const search = (title: string): ChatStep => ({ tool: 'search', title });

const context = (content: string, oldNo: number, newNo: number): DiffLine => ({
  type: 'context',
  content,
  oldNo,
  newNo,
});
const added = (content: string, newNo: number): DiffLine => ({ type: 'addition', content, newNo });
const removed = (content: string, oldNo: number): DiffLine => ({ type: 'deletion', content, oldNo });

const user = (text: string): ChatFixtureNode => ({ kind: 'user', id: 'u1', text });
const said = (id: string, text: string): ChatFixtureNode => ({ kind: 'said', id, text });

export const ASK_PROMPT: ChatFixtureNode = user(
  'Three before the beta: starting a task twice opens two terminals, the worktree cleanup test flakes on CI, and the 1.12 page still needs writing. Can you take them?',
);

export const STARTED_ALL: ChatFixtureNode = {
  kind: 'work',
  id: 'w1',
  ms: 5000,
  steps: [
    ...HERO_NUMBERS.map((n) => command(`ouijit task create "${nameOf(n)}"`)),
    command(`ouijit task start ${HERO_NUMBERS.join(' ')}`),
  ],
};

export const STARTED_SAID: ChatFixtureNode = said('a1', 'Started all three, each on its own branch.');

const Box = ({ done = false }: { done?: boolean }) => <input type="checkbox" checked={done} readOnly />;

export const PLAN: PlanFixture = {
  filename: 'today.md',
  body: (
    <>
      <h1>Tuesday</h1>
      <p>Beta goes out Thursday. Three things first, one branch each.</p>
      <h2>Double spawn (T-13)</h2>
      <p>
        <code>ouijit task start 13</code> while the card is mid-drag opens two terminals on one worktree. The board
        checks <code>startingTaskNumbers</code>; the CLI push goes straight to <code>spawnTerminalForInProgress</code>.
      </p>
      <ul>
        <li>
          <Box done /> Repro as a test in <code>taskStartService.test.tsx</code>
        </li>
        <li>
          <Box done /> One terminal per task, whichever path starts it
        </li>
      </ul>
      <h2>Flaky cleanup (T-14)</h2>
      <p>
        <code>recoverTaskWorktree.test.ts</code> fails about 1 in 15 on CI with <code>ENOTEMPTY</code> in{' '}
        <code>afterEach</code>.
      </p>
      <h2>1.12 page (T-15)</h2>
      <p>
        What 1.12 adds over 1.11, from <code>git log v1.11.4..HEAD</code> and the docs. One line a feature. Hidden until
        the release: noindex, out of the nav and the sitemap.
      </p>
      <h2>Open</h2>
      <ul>
        <li>Is MCP in every chat big enough for its own line?</li>
      </ul>
    </>
  ),
};

/** Chat after it split the work into three tasks: one back and unread, one back and read, one still running. */
export const HERO: {
  unread: number;
  read: number;
  running: number;
  homeNodes: ChatFixtureNode[];
  tasks: Record<number, HeroTask>;
} = {
  unread: SPAWN,
  read: FLAKY,
  running: RELEASE,
  homeNodes: [
    ASK_PROMPT,
    STARTED_ALL,
    STARTED_SAID,
    said('r1', '**Fix the double spawn when a task is started twice** is in review, with a test that reproduces it.'),
    said(
      'r2',
      '**Fix the flaky worktree cleanup test** is in review: `recoverTaskWorktree.test.ts` +2 −1, 30 of 30 runs pass.',
    ),
    said('r3', '**Write the 1.12 page** is still running. Its draft is at [ouijit.com/1.12](/1.12).'),
  ],
  tasks: {
    [SPAWN]: {
      nodes: [
        user(
          'Running `ouijit task start 13` while its card is still starting on the board opens two terminals on the same worktree. Reproduce it with a test, then fix it.',
        ),
        {
          kind: 'work',
          id: 'w1',
          ms: 94_000,
          steps: [
            read('src/services/taskStartService.ts'),
            search('startingTaskNumbers'),
            read('src/__tests__/renderer/taskStartService.test.tsx'),
            edit('src/__tests__/renderer/taskStartService.test.tsx', 31),
            command('npx vitest run src/__tests__/renderer/taskStartService.test.tsx', 'failed'),
          ],
        },
        said(
          'a0',
          'Reproduced: 1 failed, 11 passed, `expected [ …(2) ] to have a length of 1`. The CLI push reaches `spawnTerminalForInProgress` without the board’s `startingTaskNumbers` check.',
        ),
        {
          kind: 'work',
          id: 'w2',
          ms: 41_000,
          steps: [
            edit('src/services/taskStartService.ts', 4),
            command('npx vitest run src/__tests__/renderer/taskStartService.test.tsx'),
            command('npx vitest run --project renderer'),
          ],
        },
        said(
          'a1',
          'Fixed: a task that already has a terminal does not get another, whichever path starts it. 2 files, +35 −0. The test file passes 12 of 12, and the renderer project 418 of 418.',
        ),
      ],
      diff: {
        files: [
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
        ],
      },
    },
    [FLAKY]: {
      nodes: [
        user(
          '`recoverTaskWorktree.test.ts` keeps failing on CI with ENOTEMPTY, maybe one run in fifteen. Make it stop.',
        ),
        {
          kind: 'work',
          id: 'w1',
          ms: 63_000,
          steps: [
            read('src/__tests__/integration/recoverTaskWorktree.test.ts'),
            command(
              'for i in $(seq 30); do npx vitest run src/__tests__/integration/recoverTaskWorktree.test.ts || break; done',
              'failed',
            ),
            edit('src/__tests__/integration/recoverTaskWorktree.test.ts', 2, 1),
            command(
              'for i in $(seq 30); do npx vitest run src/__tests__/integration/recoverTaskWorktree.test.ts || break; done',
            ),
          ],
        },
        said(
          'a1',
          'Run 11 of 30 failed: `afterEach` removed the tmpdir while git still had the worktree registered. It prunes worktrees first now and retries the rm. 1 file, +2 −1; 30 of 30 runs pass.',
        ),
      ],
      diff: {
        files: [
          {
            path: 'src/__tests__/integration/recoverTaskWorktree.test.ts',
            status: 'M',
            additions: 2,
            deletions: 1,
            hunks: [
              {
                header: '@@ -28,5 +28,6 @@ beforeEach(async () => {',
                lines: [
                  context('});', 28, 28),
                  context('', 29, 29),
                  context('afterEach(async () => {', 30, 30),
                  removed('  await fs.rm(tmpDir, { recursive: true, force: true });', 31),
                  added("  execSync('git worktree prune', { cwd: repoDir });", 31),
                  added('  await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });', 32),
                  context('});', 32, 33),
                ],
              },
            ],
          },
        ],
      },
    },
    [RELEASE]: {
      nodes: [
        user(
          'Write a page for what 1.12 adds over 1.11, at website/src/pages/1.12.astro. Take it from the log and the docs, one line a feature. Keep it out of the nav and the sitemap until the release.',
        ),
        {
          kind: 'work',
          id: 'w1',
          ms: 96_000,
          steps: [
            command('git log --oneline v1.11.4..HEAD'),
            read('website/public/llms.txt'),
            read('website/src/pages/changelog.astro'),
            edit('website/src/pages/1.12.astro', 450),
          ],
        },
        said(
          'a0',
          'Drafted from the 347 commits since 1.11.4: nine features, one line each at the top and a paragraph each below. Asks were in 1.11, so theirs covers what is new: the card above the message box and shells outside the sandbox.',
        ),
        { kind: 'working', id: 'doing', phrase: 'Editing website/src/pages/1.12.astro', ms: 22_000 },
      ],
      diff: {
        files: [
          {
            path: 'website/src/pages/1.12.astro',
            status: 'A',
            additions: 450,
            deletions: 0,
            hunks: [
              {
                header: '@@ -0,0 +19,11 @@',
                lines: [
                  added('const features: Feature[] = [', 19),
                  added('  {', 20),
                  added("    id: 'chat',", 21),
                  added("    title: 'Chat runs your board',", 22),
                  added('    line: {', 23),
                  added("      page: 'Plans, starts and follows tasks, and wakes when one needs you.',", 24),
                  added("      hero: 'Plans, starts and follows tasks. There’s one on your left.',", 25),
                  added('    },', 26),
                ],
              },
            ],
          },
        ],
      },
    },
  },
};
