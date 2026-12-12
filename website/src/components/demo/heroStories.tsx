import type { ChatFixtureNode, ChatStep } from '../../ouijit-ui/components/chat/types';
import {
  PlanBody,
  PreviewBody,
  ShellBody,
  type MockDiffPanel,
  type PanelTabFixture,
  type PlanFixture,
} from './MockPanels';
import type { DemoProject } from './MockSidebar';

type DiffFixture = Parameters<typeof MockDiffPanel>[0]['fixture'];
type DiffLine = DiffFixture['files'][number]['hunks'][number]['lines'][number];

/** A task's chat, and beside it either its diff or its tabs. */
interface HeroTask {
  nodes: ChatFixtureNode[];
  diff?: DiffFixture;
  tabs?: { active: string; list: PanelTabFixture[] };
}

export const PROJECT: DemoProject = { name: 'ouijit', initials: 'OU', color: '#4ea1ff' };
export const CHAT_TITLE = '1.12 release';

export const SPAWN = 13;
export const FLAKY = 14;
export const RELEASE = 15;
export const README = 16;
export const HERO_NUMBERS = [SPAWN, FLAKY, RELEASE, README];

const NAMES: Record<number, string> = {
  [SPAWN]: 'Fix the double spawn when a task is started twice',
  [FLAKY]: 'Fix the flaky worktree cleanup test',
  [RELEASE]: 'Write the 1.12 page',
  [README]: 'Refresh the README screenshots',
};
export const nameOf = (n: number) => NAMES[n] ?? SIDE_TASKS[n]?.name ?? '';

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

const user = (text: string, id = 'u1'): ChatFixtureNode => ({ kind: 'user', id, text });
const said = (id: string, text: string): ChatFixtureNode => ({ kind: 'said', id, text });

export const ASK_PROMPT: ChatFixtureNode = user(
  'Four things before 1.12 ships: starting a task twice opens two terminals, the worktree cleanup test flakes on CI, the 1.12 page needs writing, and the README screenshots still show terminals. Can you take them?',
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

export const STARTED_SAID: ChatFixtureNode = said('a1', 'Started all four, each on its own branch.');

const Box = ({ done = false }: { done?: boolean }) => <input type="checkbox" checked={done} readOnly />;

export const PLAN: PlanFixture = {
  filename: 'release-1.12.md',
  body: (
    <>
      <h1>1.12</h1>
      <p>Ships Thursday.</p>
      <h2>Before the tag</h2>
      <ul>
        <li>
          <Box done /> Beta 34 out to testers
        </li>
        <li>
          <Box /> Double spawn when a task is started twice (T-13)
        </li>
        <li>
          <Box /> Flaky worktree cleanup test (T-14)
        </li>
        <li>
          <Box /> What's new page (T-15)
        </li>
        <li>
          <Box /> README screenshots still show terminals (T-16)
        </li>
        <li>
          <Box /> Merge nono 0.83 (T-11)
        </li>
      </ul>
      <h2>Release</h2>
      <ul>
        <li>
          <Box /> <code>npm run smoke:chat</code> on the packaged build
        </li>
        <li>
          <Box /> Push <code>v1.12.0</code>; the workflow drafts the release
        </li>
        <li>
          <Box /> Publish the draft
        </li>
        <li>
          <Box /> Unhide /1.12: drop noindex, add it to the nav and the sitemap
        </li>
      </ul>
    </>
  ),
};

/** Chat after it split the work into four tasks: one back and unread, two back and read, one still running. */
export const HERO: {
  unread: number;
  read: number[];
  running: number;
  homeNodes: ChatFixtureNode[];
  tasks: Record<number, HeroTask>;
} = {
  unread: SPAWN,
  read: [FLAKY, README],
  running: RELEASE,
  homeNodes: [
    ASK_PROMPT,
    STARTED_ALL,
    STARTED_SAID,
    said('r1', '**Fix the double spawn when a task is started twice** is in review, with a test that reproduces it.'),
    said(
      'r2',
      '**Fix the flaky worktree cleanup test** is in review: three tests removed their tmpdir before pruning the worktree. 30 of 30 runs pass.',
    ),
    said(
      'r4',
      '**Refresh the README screenshots** is in review: all 9 scenes retaken, with the board shot’s alt text saying chats.',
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
        user('Does dragging the card still go through the same check?', 'u2'),
        {
          kind: 'work',
          id: 'w3',
          ms: 12_000,
          steps: [read('src/components/kanban/KanbanBoard.tsx'), search('startTask(')],
        },
        said(
          'a2',
          'Yes. The board checks `startingTaskNumbers` before it calls `startTask`, and `startTask` now checks again, so a drag and a CLI start can race without a second terminal.',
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
        user('Any other tests that remove a tmpdir before pruning?', 'u2'),
        {
          kind: 'work',
          id: 'w2',
          ms: 58_000,
          steps: [
            search('fs.rm(tmpDir'),
            edit('src/__tests__/integration/taskTrash.test.ts', 2, 1),
            edit('src/__tests__/integration/sandboxGitDir.test.ts', 2, 1),
            command('npm run test:watch -- recoverTaskWorktree taskTrash sandboxGitDir'),
          ],
        },
        said(
          'a2',
          'Two: `taskTrash.test.ts` and `sandboxGitDir.test.ts`, fixed the same way. I left vitest watching all three in a tab; it has rerun them 30 times without a failure.',
        ),
      ],
      tabs: {
        active: 'watch',
        list: [
          {
            key: 'watch',
            icon: 'terminal',
            runner: 'running',
            title: 'test:watch',
            body: (
              <ShellBody>
                {[
                  ' RERUN  x30',
                  '',
                  ' ✓ src/__tests__/integration/recoverTaskWorktree.test.ts (7 tests) 1843ms',
                  ' ✓ src/__tests__/integration/taskTrash.test.ts (11 tests) 2210ms',
                  ' ✓ src/__tests__/integration/sandboxGitDir.test.ts (5 tests) 964ms',
                  '',
                  '  Test Files  3 passed (3)',
                  '       Tests  23 passed (23)',
                  '    Duration  3.07s',
                  '',
                  ' PASS  Waiting for file changes...',
                ].join('\n')}
              </ShellBody>
            ),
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
        user('Make the list fit on one screen. The paragraphs can go below it.', 'u2'),
        { kind: 'working', id: 'doing', phrase: 'Editing website/src/pages/1.12.astro', ms: 22_000 },
      ],
      tabs: {
        active: 'page',
        list: [
          {
            key: 'dev',
            icon: 'terminal',
            runner: 'running',
            title: 'website dev',
            body: (
              <ShellBody>
                {[
                  ' astro  v5.16.0 ready in 412 ms',
                  '',
                  ' ┃ Local    http://localhost:4391/',
                  '',
                  ' watching for file changes...',
                  '10:48:12 [200] /1.12 41ms',
                  '10:51:37 [200] /1.12 28ms',
                ].join('\n')}
              </ShellBody>
            ),
          },
          {
            key: 'page',
            icon: 'globe-simple',
            favicon: PREVIEW.favicon,
            title: PREVIEW.title,
            body: (
              <PreviewBody
                fixture={{
                  url: 'localhost:4391/1.12',
                  title: PREVIEW.title,
                  page: (
                    <iframe
                      title={PREVIEW.title}
                      src={PREVIEW.frame}
                      className="absolute inset-0 w-full h-full border-0"
                    />
                  ),
                }}
              />
            ),
          },
        ],
      },
    },
    [README]: {
      nodes: [
        user('Tasks open as chats now, so the README screenshots are out of date. Recapture them.'),
        { kind: 'work', id: 'w1', ms: 214_000, steps: [command('npm run capture'), read('README.md')] },
        said(
          'a1',
          'Recaptured all 9 scenes. Two need another look: the board shot caught a card mid-animation, and its alt text still says terminals.',
        ),
        user('Retake the board once it settles, and fix the alt text.', 'u2'),
        {
          kind: 'work',
          id: 'w2',
          ms: 47_000,
          steps: [edit('scripts/capture/run.mjs', 3), command('npm run capture -- kanban'), edit('README.md', 1, 1)],
        },
        said(
          'a2',
          'Retaken. The capture waits for the board to stop moving before it shoots now, and the alt text says chats. README.md is open beside this.',
        ),
      ],
      tabs: {
        active: 'readme',
        list: [
          {
            key: 'readme',
            icon: 'file-text',
            title: 'README.md',
            body: (
              <PlanBody
                fixture={{
                  filename: 'README.md',
                  body: (
                    <>
                      <h1>Ouijit</h1>
                      <p>
                        Ouijit is a task and terminal manager for running Claude Code, Codex, Pi and OpenCode in
                        parallel. Each task gets its own git worktree and a chat or terminal.
                      </p>
                      <p>
                        <img
                          src="/assets/screenshots/kanban.png"
                          alt="Kanban board with agent chats attached to task cards"
                          style={{ borderRadius: 8 }}
                        />
                      </p>
                      <h2>Tasks and worktrees</h2>
                      <p>
                        Tasks live on a kanban board. Dragging a card between To Do, In Progress, In Review, and Done
                        fires the matching lifecycle hook.
                      </p>
                    </>
                  ),
                }}
              />
            ),
          },
        ],
      },
    },
  },
};

const DOTFILES: DemoProject = { name: 'dotfiles', initials: 'DF', color: '#f0a43a' };

/** Tasks on the board that Chat isn't following, each open as a chat. */
export const SIDE_TASKS: Record<
  number,
  HeroTask & { project: DemoProject; name: string; status: 'in_progress' | 'in_review' }
> = {
  11: {
    project: PROJECT,
    name: 'Bump nono to 0.83',
    status: 'in_review',
    nodes: [
      user('Bump nono to 0.83 in both download scripts, then run the sandbox tests.'),
      {
        kind: 'work',
        id: 'w1',
        ms: 71_000,
        steps: [
          edit('scripts/download-nono.sh', 1, 1),
          edit('scripts/build-linux.sh', 1, 1),
          command('bash scripts/download-nono.sh'),
          command('npx vitest run --project integration sandbox', 'failed'),
          read('src/__tests__/integration/sandboxGitDir.test.ts'),
          edit('src/__tests__/integration/sandboxGitDir.test.ts', 2, 2),
          command('npx vitest run --project integration sandbox'),
        ],
      },
      said(
        'a1',
        'On 0.83.0. Two tests in `sandboxGitDir.test.ts` failed at first: 0.83 words a denied path as `denied: read` where 0.82 said `Operation not permitted`, and they matched the old text. Updated both; the sandbox tests pass, 64 of 64.',
      ),
      user('Is that wording stable, or will it move again?', 'u2'),
      { kind: 'work', id: 'w2', ms: 9_000, steps: [command('nono --help | grep -A2 json')] },
      said(
        'a2',
        'Their 0.83 notes call it the stable format and add `--json` for tools. Matching the text holds for now; moving the tests to `--json` would be its own task.',
      ),
    ],
    diff: {
      files: [
        {
          path: 'src/__tests__/integration/sandboxGitDir.test.ts',
          status: 'M',
          additions: 2,
          deletions: 2,
          hunks: [
            {
              header: "@@ -58,7 +58,7 @@ describe('git inside the sandbox', () => {",
              lines: [
                context("    const result = await runSandboxed(['git', 'status'], { cwd: outside });", 58, 58),
                context('    expect(result.exitCode).not.toBe(0);', 59, 59),
                removed("    expect(result.stderr).toContain('Operation not permitted');", 60),
                added("    expect(result.stderr).toContain('denied: read');", 60),
                context('  });', 61, 61),
                context('', 62, 62),
                context("  it('refuses a write outside the worktree', async () => {", 63, 63),
                removed("    expect((await touchOutside()).stderr).toContain('Operation not permitted');", 64),
                added("    expect((await touchOutside()).stderr).toContain('denied: write');", 64),
              ],
            },
          ],
        },
        {
          path: 'scripts/download-nono.sh',
          status: 'M',
          additions: 1,
          deletions: 1,
          hunks: [
            {
              header: '@@ -2,5 +2,5 @@',
              lines: [
                context('set -euo pipefail', 2, 2),
                context('', 3, 3),
                removed('NONO_VERSION="0.82.0"', 4),
                added('NONO_VERSION="0.83.0"', 4),
                context('DEST="resources/bin"', 5, 5),
              ],
            },
          ],
        },
        {
          path: 'scripts/build-linux.sh',
          status: 'M',
          additions: 1,
          deletions: 1,
          hunks: [
            {
              header: '@@ -32,3 +32,3 @@',
              lines: [context('', 32, 32), removed('NONO_VERSION="0.82.0"', 33), added('NONO_VERSION="0.83.0"', 33)],
            },
          ],
        },
      ],
    },
  },
  3: {
    project: DOTFILES,
    name: 'Move the shell prompt to Starship',
    status: 'in_progress',
    nodes: [
      user("Swap my zsh prompt for Starship. Keep the git branch and the last command's exit code."),
      {
        kind: 'work',
        id: 'w1',
        ms: 52_000,
        steps: [
          read('.zshrc'),
          command('brew install starship'),
          edit('.zshrc', 1, 14),
          edit('.config/starship.toml', 9),
        ],
      },
      said(
        'a1',
        'Replaced the hand-rolled `PROMPT` with `starship init zsh`, and kept the branch and exit code in `starship.toml`. There is a shell open beside this to try it.',
      ),
      user('It hangs for a moment in ~/Code/ouijit. Can you see why?', 'u2'),
      { kind: 'work', id: 'w2', ms: 8_000, steps: [command('cd ~/Code/ouijit && starship timings')] },
      said(
        'a2',
        '`git_status` takes 312 ms there; the other modules are under 5. It walks every worktree under the repo. Turning off its untracked count should bring it under 50.',
      ),
      user('Do it.', 'u3'),
      { kind: 'working', id: 'doing', phrase: 'Editing .config/starship.toml', ms: 3_000 },
    ],
    tabs: {
      active: 'shell',
      list: [
        {
          key: 'shell',
          icon: 'terminal',
          runner: 'running',
          title: 'zsh',
          body: (
            <ShellBody>
              {[
                '~/Code/ouijit on chat-605 [!?] ❯ starship timings',
                '',
                ' Here are the timings of modules in your prompt (>=1ms or output):',
                ' git_status   -  312ms  -   "[!?] "',
                ' git_branch   -    4ms  -   "on chat-605 "',
                ' directory    -   <1ms  -   "~/Code/ouijit "',
                ' character    -   <1ms  -   "❯ "',
                '',
                '~/Code/ouijit on chat-605 [!?] ❯ ',
              ].join('\n')}
            </ShellBody>
          ),
        },
      ],
    },
  },
  4: {
    project: DOTFILES,
    name: 'Pin Node to 22',
    status: 'in_review',
    nodes: [
      user('Pin Node to 22 with mise, globally, and take nvm out.'),
      {
        kind: 'work',
        id: 'w1',
        ms: 39_000,
        steps: [
          read('.zshrc'),
          edit('.config/mise/config.toml', 1, 1),
          edit('.zshrc', 0, 6),
          command('mise install'),
          command('zsh -i -c "node --version"'),
        ],
      },
      said(
        'a1',
        'Pinned 22 in mise and took nvm’s six lines out of `.zshrc`; a new shell prints v22.12.0. `~/.nvm` is still on disk, 1.4 GB.',
      ),
      user('Delete it.', 'u2'),
      { kind: 'work', id: 'w2', ms: 3_000, steps: [command('rm -rf ~/.nvm')] },
      said('a2', 'Deleted.'),
    ],
    diff: {
      files: [
        {
          path: '.zshrc',
          status: 'M',
          additions: 0,
          deletions: 6,
          hunks: [
            {
              header: '@@ -18,9 +18,3 @@',
              lines: [
                context('eval "$(mise activate zsh)"', 18, 18),
                context('', 19, 19),
                removed('export NVM_DIR="$HOME/.nvm"', 20),
                removed('[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"', 21),
                removed('[ -s "$NVM_DIR/bash_completion" ] && . "$NVM_DIR/bash_completion"', 22),
                removed('autoload -U add-zsh-hook', 23),
                removed('add-zsh-hook chpwd load-nvmrc', 24),
                removed('load-nvmrc', 25),
                context('', 26, 20),
              ],
            },
          ],
        },
        {
          path: '.config/mise/config.toml',
          status: 'M',
          additions: 1,
          deletions: 1,
          hunks: [
            {
              header: '@@ -1,3 +1,3 @@',
              lines: [
                context('[tools]', 1, 1),
                removed('node = "latest"', 2),
                added('node = "22"', 2),
                context('python = "3.12"', 3, 3),
              ],
            },
          ],
        },
      ],
    },
  },
};

/** The sidebar's order: each project's tasks as they're listed under it. */
export const SIDE_ORDER: { project: DemoProject; numbers: number[] }[] = [
  { project: PROJECT, numbers: [11] },
  { project: DOTFILES, numbers: [3, 4] },
];
