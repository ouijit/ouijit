import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  _resetCacheForTesting,
  addProject,
  addTaskGithubPr,
  createTask,
  removeTaskGithubPr,
  setGlobalSetting,
  setTaskStatus,
} from '../../db';
import { experimentalStorageKey } from '../../experimentalFlags';
import { MERGE_QUEUE_SCHEMA_QUERY } from '../../github/queries';
import {
  _resetTaskPullRequestsForTesting,
  taskPullRequestsOf,
  trunkOf,
  watchTaskPullRequests,
} from '../../github/taskPullRequests';
import { buildLocalPart, ChatActivity } from '../../orchestration/local';
import { buildTree } from '../../components/orchestration/graph';
import { layout } from '../../components/orchestration/layout';

const { ghGraphql } = vi.hoisted(() => ({ ghGraphql: vi.fn<typeof import('../../github/client').ghGraphql>() }));

vi.mock('../../healthCheck', () => ({
  getCachedHealth: () => ({ gh: true, ghVersionOk: true }),
  currentHealth: async () => ({ gh: true, ghVersionOk: true }),
}));
vi.mock('../../github/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../github/client')>()),
  ghGraphql,
  probeGhAuth: async () => true,
}));

interface FakePr {
  number: number;
  head: string;
  base: string;
  state: 'OPEN' | 'MERGED';
  updatedAt: string;
  author?: string;
}

/** GitHub as the lookup query sees it: by number, from a head in the states asked for, onto a base while open. */
let repo: FakePr[];

const raw = (pr: FakePr) => ({
  number: pr.number,
  title: `PR ${pr.number}`,
  state: pr.state,
  isDraft: false,
  url: `https://github.com/acme/app/pull/${pr.number}`,
  createdAt: pr.updatedAt,
  updatedAt: pr.updatedAt,
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  reviewDecision: null,
  headRefName: pr.head,
  baseRefName: pr.base,
  isCrossRepository: false,
  author: { login: pr.author ?? 'me' },
  comments: { totalCount: 0 },
  labels: { nodes: [] },
  commits: { nodes: [] },
});

ghGraphql.mockImplementation(async (query, variables = {}) => {
  if (query === MERGE_QUEUE_SCHEMA_QUERY)
    return { pullRequest: { fields: [] }, timelineItem: { enumValues: [] } } as never;
  if (!/issueOrPullRequest|headRefName: \$h|baseRefName: \$b/.test(query)) {
    throw new Error(`unexpected query ${query.slice(0, 80)}`);
  }
  const repository: Record<string, unknown> = { defaultBranchRef: { name: 'main' } };
  const newest = (a: FakePr, b: FakePr) => b.updatedAt.localeCompare(a.updatedAt);
  for (const [key, value] of Object.entries(variables)) {
    if (/^n\d+$/.test(key)) {
      const pr = repo.find((p) => p.number === value);
      repository[key] = pr ? raw(pr) : null;
    } else if (/^h\d+$/.test(key)) {
      const states = new RegExp(`h${key.slice(1)}: pullRequests\\(headRefName: \\$${key}, states: \\[([A-Z, ]+)\\]`)
        .exec(query)![1]
        .split(', ');
      const from = repo.filter((p) => states.includes(p.state) && p.head === value).sort(newest);
      repository[key] = { nodes: from.slice(0, 5).map(raw) };
    } else if (/^b\d+$/.test(key)) {
      repository[key] = {
        nodes: repo
          .filter((p) => p.state === 'OPEN' && p.base === value)
          .slice(0, 10)
          .map(raw),
      };
    }
  }
  return { viewer: { login: 'me' }, repository } as never;
});

let tmp: string;
let project: string;

const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' }).trim();
const pushed = (...branches: string[]) => {
  for (const branch of branches) git('update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
};

beforeEach(async () => {
  _resetCacheForTesting();
  _resetTaskPullRequestsForTesting();
  ghGraphql.mockClear();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-overview-stacks-')));
  project = path.join(tmp, 'app');
  fs.mkdirSync(project);
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  git('remote', 'add', 'origin', 'git@github.com:acme/app.git');
  await addProject(project);
  await setGlobalSetting(experimentalStorageKey(project), JSON.stringify({ github: true }));
  const day = (d: number) => `2026-12-${String(d).padStart(2, '0')}T00:00:00Z`;
  repo = [
    { number: 8975, head: 'eng-8975', base: 'main', state: 'OPEN', updatedAt: day(1) },
    { number: 8976, head: 'eng-8976', base: 'eng-8975', state: 'OPEN', updatedAt: day(2) },
    { number: 8977, head: 'eng-8977', base: 'eng-8976', state: 'OPEN', updatedAt: day(3) },
    ...Array.from({ length: 1000 }, (_, i) => ({
      number: 10_000 + i,
      head: `other-${i}`,
      base: 'main',
      state: 'OPEN' as const,
      updatedAt: day(10 + (i % 15)),
    })),
  ];
  pushed('eng-8975', 'eng-8976', 'eng-8977');
});

afterEach(() => {
  _resetTaskPullRequestsForTesting();
  fs.rmSync(tmp, { recursive: true, force: true });
});

type Drawn = { pr: number; solid: boolean }[];

/** What the Overview draws under each task in flight, top to bottom, from what was last read. */
async function draw(): Promise<Map<number, Drawn>> {
  const part = await buildLocalPart(new ChatActivity(), taskPullRequestsOf, trunkOf);
  const folds = Object.fromEntries(part.tasks.map((k) => [`task:${k.key}`, false]));
  const t = buildTree({ parts: [part] }, { folds, spreads: [] }, 1e4, 0, String);
  const spots = layout(t, 1400, 900, (text) => text.length * 7).spots;
  const drawn = new Map<number, Drawn>();
  for (const task of part.tasks) {
    const under = part.prs
      .filter((pr) => t.nodes.get(`pr:${pr.key}`)?.parent === `task:${task.key}`)
      .map((pr) => ({ pr, y: spots.get(`pr:${pr.key}`)?.y ?? NaN }))
      .sort((a, b) => a.y - b.y)
      .map(({ pr }) => ({ pr: pr.number, solid: !t.nodes.get(`pr:${pr.key}`)?.dashed }));
    drawn.set(task.number, under);
  }
  return drawn;
}

/** What one task draws after each of `reads` once-a-minute reads from a fresh start, and the queries each read asked. */
async function looks(task: number, reads: number): Promise<{ drawn: Drawn[]; queries: number[] }> {
  _resetTaskPullRequestsForTesting();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const drawn: Drawn[] = [];
  const queries: number[] = [];
  let heard = 0;
  const stop = watchTaskPullRequests(() => void heard++);
  try {
    for (let i = 0; i < reads; i++) {
      const before = ghGraphql.mock.calls.length;
      await vi.advanceTimersByTimeAsync(i === 0 ? 0 : 60_000);
      await vi.waitFor(() => expect(heard).toBe(i + 1));
      queries.push(ghGraphql.mock.calls.filter(([q], at) => at >= before && q !== MERGE_QUEUE_SCHEMA_QUERY).length);
      drawn.push((await draw()).get(task) ?? []);
    }
  } finally {
    stop();
    vi.useRealTimers();
  }
  return { drawn, queries };
}

describe("the Overview's stacks", () => {
  test("one task's stack draws whole from the first read and the same on every one, head on top, wherever its branch is, asking only about that stack among a thousand open pull requests", async () => {
    let n = 1;
    for (const [branch, queries] of [
      ['eng-8975', 3],
      ['eng-8976', 2],
      ['eng-8977', 3],
    ] as const) {
      await createTask(project, n, 'Policy check stack: ENG-8975, ENG-8976, ENG-8977', {
        status: 'in_progress',
        branch,
      });
      const own = Number(branch.slice(4));
      const drawn = [8977, 8976, 8975].map((pr) => ({ pr, solid: pr === own }));
      expect(await looks(n, 3)).toEqual({ drawn: [drawn, drawn, drawn], queries: [queries, queries, queries] });
      await setTaskStatus(project, n++, 'done');
    }
  });

  test('mid-restack, each state draws the same on every read, whichever branch the task is on', async () => {
    const at = (number: number) => repo.find((pr) => pr.number === number) as FakePr;
    at(8977).base = 'eng-8975';
    await createTask(project, 1, 'Restacking', { status: 'in_progress', branch: 'eng-8977' });
    const forked = (await looks(1, 2)).drawn;
    expect(forked[0].map((d) => d.pr).sort()).toEqual([8975, 8976, 8977]);
    expect(forked[1]).toEqual(forked[0]);
    expect(forked[0].at(-1)).toEqual({ pr: 8975, solid: false });

    at(8977).base = 'eng-8976';
    at(8975).state = 'MERGED';
    at(8976).base = 'main';
    for (const [number, branch] of [
      [2, 'eng-8976'],
      [3, 'eng-8977'],
    ] as const) {
      await setTaskStatus(project, number - 1, 'done');
      await createTask(project, number, 'Restacking', { status: 'in_progress', branch });
      const own = Number(branch.slice(4));
      const drawn = [8977, 8976].map((pr) => ({ pr, solid: pr === own }));
      expect((await looks(number, 2)).drawn).toEqual([drawn, drawn]);
    }
  });

  test("a branch never pushed costs no question, a teammate's pull request a task is built on hangs dashed beneath it, a merged one still shows as the task's, and the last answer draws at once with nothing watching", async () => {
    repo.push(
      {
        number: 8990,
        head: 'search-index',
        base: 'main',
        state: 'OPEN',
        updatedAt: '2026-12-04T00:00:00Z',
        author: 'dana',
      },
      { number: 9010, head: 'eng-9010', base: 'search-index', state: 'OPEN', updatedAt: '2026-12-05T00:00:00Z' },
      { number: 9020, head: 'eng-9020', base: 'main', state: 'MERGED', updatedAt: '2026-12-06T00:00:00Z' },
    );
    pushed('eng-9010', 'eng-9020');
    await createTask(project, 1, 'Policy check stack', { status: 'in_progress', branch: 'eng-8976' });
    await createTask(project, 2, 'Rate limit tweaks', { status: 'in_progress', branch: 'eng-9001' });
    await createTask(project, 3, 'Search filters', { status: 'in_review', branch: 'eng-9010' });
    await createTask(project, 4, 'Shipped', { status: 'in_review', branch: 'eng-9020' });

    const { queries } = await looks(3, 1);
    expect(queries).toEqual([2]);
    const asked = ghGraphql.mock.calls.flatMap(([, variables]) => Object.values(variables ?? {}));
    expect(asked).not.toContain('eng-9001');
    expect(Object.fromEntries(await draw())).toEqual({
      1: [
        { pr: 8977, solid: false },
        { pr: 8976, solid: true },
        { pr: 8975, solid: false },
      ],
      2: [],
      3: [
        { pr: 9010, solid: true },
        { pr: 8990, solid: false },
      ],
      4: [{ pr: 9020, solid: true }],
    });

    const calls = ghGraphql.mock.calls.length;
    expect((await draw()).get(3)).toHaveLength(2);
    expect(ghGraphql.mock.calls.length).toBe(calls);
  });

  test('every pull request linked to a task draws solid under it, each with its own stack, from the first read, and a link taken off leaves', async () => {
    const day = '2026-12-07T00:00:00Z';
    repo.push(
      { number: 9100, head: 'side-fix', base: 'main', state: 'OPEN', updatedAt: day },
      { number: 9101, head: 'side-fix-docs', base: 'side-fix', state: 'OPEN', updatedAt: day },
      { number: 9200, head: 'shipped', base: 'main', state: 'MERGED', updatedAt: day },
    );
    await createTask(project, 1, 'Opened several', {
      status: 'in_progress',
      branch: 'eng-8975',
      githubPrNumber: 8975,
    });
    await addTaskGithubPr(project, 1, 8977);
    await addTaskGithubPr(project, 1, 9100);
    await addTaskGithubPr(project, 1, 9200);
    const stack = [
      { pr: 8977, solid: true },
      { pr: 8976, solid: false },
      { pr: 8975, solid: true },
    ];
    const side = [
      { pr: 9101, solid: false },
      { pr: 9100, solid: true },
    ];
    const drawn = [...stack, ...side, { pr: 9200, solid: true }];
    expect((await looks(1, 2)).drawn).toEqual([drawn, drawn]);

    await removeTaskGithubPr(project, 1, 9100);
    const left = [...stack, { pr: 9200, solid: true }];
    expect((await looks(1, 1)).drawn).toEqual([left]);
  });
});
