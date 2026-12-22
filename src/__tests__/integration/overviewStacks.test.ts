import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { _resetCacheForTesting, addProject, createTask, setGlobalSetting, setTaskStatus } from '../../db';
import { experimentalStorageKey } from '../../experimentalFlags';
import { MERGE_QUEUE_SCHEMA_QUERY } from '../../github/queries';
import { onPrNews, pullRequestsOf, trunkOf } from '../../github/prNews';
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
}

/** GitHub as the list and lookup queries see it: newest updated first, `first` per page, open-only lookups by branch. */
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
  author: { login: 'me' },
  comments: { totalCount: 0 },
  labels: { nodes: [] },
  commits: { nodes: [] },
});

ghGraphql.mockImplementation(async (query, variables = {}) => {
  if (query === MERGE_QUEUE_SCHEMA_QUERY)
    return { pullRequest: { fields: [] }, timelineItem: { enumValues: [] } } as never;
  if (/pullRequests\(first: \$first/.test(query)) {
    const states = /states: \[([A-Z,]+)\]/.exec(query)?.[1].split(',') ?? ['OPEN'];
    const all = repo.filter((pr) => states.includes(pr.state)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const from = Number(variables.after ?? 0);
    const page = all.slice(from, from + Number(variables.first));
    return {
      viewer: { login: 'me' },
      reviewRequested: { nodes: [] },
      repository: {
        defaultBranchRef: { name: 'main' },
        pullRequests: {
          totalCount: all.length,
          nodes: page.map(raw),
          pageInfo: { hasNextPage: from + page.length < all.length, endCursor: String(from + page.length) },
        },
      },
    } as never;
  }
  if (/issueOrPullRequest|headRefName: \$h|baseRefName: \$b/.test(query)) {
    const repository: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(variables)) {
      if (/^n\d+$/.test(key)) {
        const pr = repo.find((p) => p.number === value);
        repository[key] = pr ? raw(pr) : null;
      } else if (/^h\d+$/.test(key)) {
        repository[key] = {
          nodes: repo
            .filter((p) => p.state === 'OPEN' && p.head === value)
            .slice(0, 5)
            .map(raw),
        };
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
  }
  throw new Error(`unexpected query ${query.slice(0, 80)}`);
});

let tmp: string;
let project: string;

beforeEach(async () => {
  _resetCacheForTesting();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-overview-stacks-')));
  project = path.join(tmp, 'app');
  fs.mkdirSync(project);
  execFileSync('git', ['init', '-q'], { cwd: project });
  execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/app.git'], { cwd: project });
  await addProject(project);
  await setGlobalSetting(experimentalStorageKey(project), JSON.stringify({ github: true }));
  const day = (d: number) => `2026-12-${String(d).padStart(2, '0')}T00:00:00Z`;
  repo = [
    { number: 8975, head: 'eng-8975', base: 'main', state: 'OPEN', updatedAt: day(1) },
    { number: 8976, head: 'eng-8976', base: 'eng-8975', state: 'OPEN', updatedAt: day(2) },
    { number: 8977, head: 'eng-8977', base: 'eng-8976', state: 'OPEN', updatedAt: day(3) },
    ...Array.from({ length: 60 }, (_, i) => ({
      number: 9000 + i,
      head: `other-${i}`,
      base: 'main',
      state: 'OPEN' as const,
      updatedAt: day(10 + (i % 15)),
    })),
  ];
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** What the Overview draws for the task after each of `polls` polls of one open panel. */
async function looks(polls: number): Promise<{ pr: number; solid: boolean }[][]> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const seen: { pr: number; solid: boolean }[][] = [];
  let heard = 0;
  const stop = onPrNews(
    async () => [project],
    () => {},
    () => void heard++,
  );
  try {
    for (let i = 0; i < polls; i++) {
      await vi.advanceTimersByTimeAsync(i === 0 ? 0 : 60_000);
      await vi.waitFor(() => expect(heard).toBe(i + 1));
      const part = await buildLocalPart(new ChatActivity(), pullRequestsOf, trunkOf);
      const task = part.tasks.find((k) => k.status === 'in_progress');
      const t = buildTree({ parts: [part] }, { folds: { [`task:${task?.key}`]: false }, spreads: [] }, 1e4, 0, String);
      const spots = layout(t, 1400, 900, (text) => text.length * 7).spots;
      seen.push(
        part.prs
          .map((pr) => ({ pr, y: spots.get(`pr:${pr.key}`)?.y ?? NaN }))
          .sort((a, b) => a.y - b.y)
          .map(({ pr }) => ({ pr: pr.number, solid: !t.nodes.get(`pr:${pr.key}`)?.dashed })),
      );
    }
  } finally {
    stop();
    vi.useRealTimers();
  }
  return seen;
}

describe("the Overview's stacks", () => {
  test("one task's stack draws whole from the first poll, the same on every poll, head on top, wherever its branch is", async () => {
    let n = 1;
    for (const branch of ['eng-8975', 'eng-8976', 'eng-8977']) {
      await createTask(project, n, 'Policy check stack: ENG-8975, ENG-8976, ENG-8977', {
        status: 'in_progress',
        branch,
      });
      const own = Number(branch.slice(4));
      const drawn = [8977, 8976, 8975].map((pr) => ({ pr, solid: pr === own }));
      expect(await looks(3)).toEqual([drawn, drawn, drawn]);
      await setTaskStatus(project, n++, 'done');
    }
  });

  test('mid-restack, each state draws the same on every poll, whichever branch the task is on', async () => {
    const at = (number: number) => repo.find((pr) => pr.number === number) as FakePr;
    at(8977).base = 'eng-8975';
    await createTask(project, 1, 'Restacking', { status: 'in_progress', branch: 'eng-8977' });
    const forked = await looks(2);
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
      expect(await looks(2)).toEqual([drawn, drawn]);
    }
  });
});
