import type { ChatFixtureNode, ChatStep } from '../../ouijit-ui/components/chat/types';
import type { MockDiffPanel } from './MockPanels';
import { DEFAULT_CONCEPT, ouijitHero, type ChatConcept } from './chatConcepts';

type DiffFixture = Parameters<typeof MockDiffPanel>[0]['fixture'];
type DiffLine = DiffFixture['files'][number]['hunks'][number]['lines'][number];

export interface HeroTask {
  nodes: ChatFixtureNode[];
  diff: DiffFixture;
}

/** One version of the homepage hero: Chat after it started three tasks, one per state. */
export interface HeroStory {
  concept: ChatConcept;
  title: string;
  unread: number;
  read: number;
  running: number;
  homeNodes: ChatFixtureNode[];
  tasks: Record<number, HeroTask>;
  page: string;
  restTab: 'plan' | 'page';
}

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

function startedAll(concept: ChatConcept, ms: number): ChatFixtureNode {
  const name = (n: number) => concept.tasks.find((t) => t.taskNumber === n)?.name ?? '';
  return {
    kind: 'work',
    id: 'w1',
    ms,
    steps: [
      ...concept.numbers.map((n) => command(`ouijit task create "${name(n)}"`)),
      command(`ouijit task start ${concept.numbers.join(' ')}`),
    ],
  };
}

/* ─── ouijit ──────────────────────────────────────────────────────── */

const [SPAWN, FLAKY, COLD] = ouijitHero.numbers;

const OUIJIT: HeroStory = {
  concept: ouijitHero,
  title: 'Before the beta',
  unread: SPAWN,
  read: FLAKY,
  running: COLD,
  page: ouijitHero.html,
  restTab: 'plan',
  homeNodes: [
    user(
      'Three before the beta: `ouijit task start` on a card that is already starting opens two terminals, the worktree cleanup test keeps flaking on CI, and cold start feels slow again. Can you take them?',
    ),
    startedAll(ouijitHero, 5000),
    said('a1', 'Started all three, each on its own branch.'),
    said(
      'r1',
      '**Fix the double spawn when a task is started twice** is in review. Reproduced as a failing test, then fixed in `taskStartService.ts`: 2 files, +35 −0, renderer tests 418 passed.',
    ),
    said(
      'r2',
      '**Fix the flaky worktree cleanup test** is in review: `recoverTaskWorktree.test.ts` +2 −1, 30 of 30 runs pass.',
    ),
    said(
      'r3',
      '**Cut cold start time** is still running. Its profile puts `importAll` at 610 ms a launch, and it is editing `src/main.ts`.',
    ),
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
    [COLD]: {
      nodes: [
        user(
          'Cold start is about 2.4 s to first paint on my M1. Profile it and cut what you can without changing what launches.',
        ),
        {
          kind: 'work',
          id: 'w1',
          ms: 128_000,
          steps: [
            read('src/main.ts'),
            command('npm run package'),
            command('npx electron --cpu-prof .vite/build/main.js'),
            read('src/services/dataImportService.ts'),
          ],
        },
        said(
          'a0',
          'Profiled: 2.41 s to first paint. `importAll` takes 610 ms on every launch, rereading legacy JSON that was imported long ago. `registerIpcHandlers` is next at 180 ms.',
        ),
        { kind: 'working', id: 'doing', phrase: 'Editing src/main.ts', ms: 22_000 },
      ],
      diff: {
        files: [
          {
            path: 'src/main.ts',
            status: 'M',
            additions: 1,
            deletions: 1,
            hunks: [
              {
                header: "@@ -300,6 +300,6 @@ app.on('ready', async () => {",
                lines: [
                  context('  // end up in the temp DB and displace the fixture.', 300, 300),
                  context('  const db = initDatabase(getDbPath());', 301, 301),
                  removed('  if (!isCaptureMode()) {', 302),
                  added('  if (!isCaptureMode() && !legacyImportDone(db)) {', 302),
                  context(
                    '    await importAll(db, new ProjectRepo(db), new TaskRepo(db), new HookRepo(db));',
                    303,
                    303,
                  ),
                  context('  }', 304, 304),
                ],
              },
            ],
          },
        ],
      },
    },
  },
};

/* ─── trailhead ───────────────────────────────────────────────────── */

const trailhead = DEFAULT_CONCEPT;
const [PROFILE, FLICKER, OFFLINE] = trailhead.numbers;

const TRAILHEAD_REPORTS = {
  [FLICKER]: 'Map flicker fixed: one tile layer across zoom steps, so no blank frames.',
  [PROFILE]: 'Elevation profile added under the map; hovering it moves the marker.',
};

const TRAILHEAD: HeroStory = {
  concept: trailhead,
  title: 'Wasson Peak page',
  unread: PROFILE,
  read: FLICKER,
  running: OFFLINE,
  page: trailhead.html.replace('</head>', '<style>.stamp{display:none}</style></head>'),
  restTab: 'page',
  homeNodes: [
    user(
      'Get the Wasson Peak page ready: the map flickers when you zoom, it needs the elevation profile under the map, and saved trails should work offline.',
    ),
    startedAll(trailhead, 4000),
    said('a1', 'Started all three, each on its own branch.'),
    said(`r${FLICKER}`, TRAILHEAD_REPORTS[FLICKER]),
    said(`r${PROFILE}`, TRAILHEAD_REPORTS[PROFILE]),
    said('end', 'Two are in review; offline caching is still running.'),
  ],
  tasks: {
    [FLICKER]: {
      nodes: [
        user('Tiles flicker every time you zoom the trail map. Find out why and fix it.'),
        {
          kind: 'work',
          id: 'w1',
          ms: 76_000,
          steps: [
            read('src/map/TrailMap.tsx'),
            search('TileLayer key'),
            edit('src/map/TrailMap.tsx', 3, 5),
            command('npm test -- map'),
          ],
        },
        said('a1', TRAILHEAD_REPORTS[FLICKER]),
      ],
      diff: {
        files: [
          {
            path: 'src/map/TrailMap.tsx',
            status: 'M',
            additions: 3,
            deletions: 5,
            hunks: [
              {
                header: '@@ -38,11 +38,9 @@ export function TrailMap',
                lines: [
                  context('  const tiles = useTileSource(style);', 38, 38),
                  removed('  const zoom = useZoom(map);', 39),
                  context('  return (', 40, 39),
                  context('    <MapContainer ref={map} bounds={trail.bbox}>', 41, 40),
                  removed('      <TileLayer key={zoom} source={tiles} />', 42),
                  added('      <TileLayer source={tiles} keepBuffer={2} />', 41),
                  context('      <RouteLine points={trail.points} />', 43, 42),
                  removed('      {zoom > 13 && <Contours />}', 44),
                  added('      <Contours minZoom={13} />', 43),
                  context('    </MapContainer>', 45, 44),
                ],
              },
            ],
          },
        ],
      },
    },
    [PROFILE]: {
      nodes: [
        user('Add an elevation profile under the map on trail pages, with a marker that follows the cursor.'),
        {
          kind: 'work',
          id: 'w1',
          ms: 76_000,
          steps: [
            read('src/lib/gpx.ts'),
            edit('src/trails/ElevationProfile.tsx', 168),
            edit('src/trails/TrailPage.tsx', 9, 2),
            command('npm test -- trails'),
          ],
        },
        said('a1', TRAILHEAD_REPORTS[PROFILE]),
      ],
      diff: {
        files: [
          {
            path: 'src/trails/ElevationProfile.tsx',
            status: 'A',
            additions: 168,
            deletions: 0,
            hunks: [
              {
                header: '@@ -0,0 +1,168 @@',
                lines: [
                  added("import { useTrailCursor } from './useTrailCursor';", 1),
                  added("import { milesAlong, smooth } from '../lib/gpx';", 2),
                  added('', 3),
                  added('export function ElevationProfile({ points }: Props) {', 4),
                  added('  const miles = milesAlong(points);', 5),
                  added('  const ele = smooth(points.map((p) => p.ele), 5);', 6),
                  added('  const { at, setAt } = useTrailCursor();', 7),
                  added('  return (', 8),
                  added('    <svg viewBox="0 0 400 150" onPointerMove={setAt}>', 9),
                  added('      <path d={area(miles, ele)} className="fill" />', 10),
                ],
              },
            ],
          },
        ],
      },
    },
    [OFFLINE]: {
      nodes: [
        user('Cache trail maps so a saved trail still works with no signal.'),
        { kind: 'work', id: 'w1', ms: 76_000, steps: [read('vite.config.ts'), edit('src/sw/tiles.ts', 86)] },
        { kind: 'working', id: 'doing', phrase: 'Editing vite.config.ts', ms: 14_000 },
      ],
      diff: {
        files: [
          {
            path: 'src/sw/tiles.ts',
            status: 'A',
            additions: 86,
            deletions: 0,
            hunks: [
              {
                header: '@@ -0,0 +1,86 @@',
                lines: [
                  added("import { registerRoute } from 'workbox-routing';", 1),
                  added("import { CacheFirst } from 'workbox-strategies';", 2),
                  added('', 3),
                  added('export async function saveTiles(trail: Trail) {', 4),
                  added('  const urls = tilesIn(trail.bbox, { min: 10, max: 15 });', 5),
                  added("  const cache = await caches.open('trail-tiles');", 6),
                  added('  await cache.addAll(urls);', 7),
                  added('}', 8),
                  added('', 9),
                  added("registerRoute(isTile, new CacheFirst({ cacheName: 'trail-tiles' }));", 10),
                ],
              },
            ],
          },
        ],
      },
    },
  },
};

export const HERO_STORIES = { ouijit: OUIJIT, trailhead: TRAILHEAD };
export type HeroId = keyof typeof HERO_STORIES;
export const DEFAULT_HERO: HeroId = 'ouijit';
