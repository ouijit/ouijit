import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { _resetCacheForTesting, createTask, setGlobalSetting } from '../../db';
import { experimentalStorageKey } from '../../experimentalFlags';
import { MERGE_QUEUE_SCHEMA_QUERY } from '../../github/queries';
import { _resetOrchestrationForTesting, unwatch, watch } from '../../orchestration/service';
import { taskGit } from '../../orchestration/taskGit';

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

const actor = { login: 'me', avatarUrl: 'https://avatars/me' };
const pull = (number: number, head: string, base: string, extra: Record<string, unknown> = {}) => ({
  number,
  state: 'OPEN',
  title: `PR ${number}`,
  isDraft: false,
  url: `https://github.com/acme/app/pull/${number}`,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  additions: 120,
  deletions: 7,
  changedFiles: 4,
  reviewDecision: 'REVIEW_REQUIRED',
  headRefName: head,
  baseRefName: base,
  author: actor,
  comments: { totalCount: 0 },
  labels: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
  isCrossRepository: false,
  ...extra,
});
const recent = Array.from({ length: 50 }, (_, i) => pull(100 + i, `busy-${i}`, 'main'));
// Most recently updated first, as GitHub lists them: everything after the first 50 is past the general list.
const pulls = [
  pull(51, 'main', 'release'),
  pull(41, 'auth-base', 'main'),
  pull(42, 'auth-ui', 'auth-base'),
  pull(43, 'someone-else', 'main'),
  pull(44, 'auth-ui', 'main'),
  ...recent,
  pull(45, 'opened-with-gh', 'main', { isCrossRepository: true }),
  pull(46, 'opened-with-gh', 'auth-base'),
  pull(47, 'long-running', 'main'),
  pull(48, 'long-running-tests', 'long-running'),
];

ghGraphql.mockImplementation(async (query, variables) => {
  if (query === MERGE_QUEUE_SCHEMA_QUERY) {
    return { pullRequest: { fields: [{ name: 'number' }] }, timelineItem: { enumValues: [] } } as never;
  }
  if (query.includes('issueOrPullRequest') || query.includes('headRefName: $h')) {
    const repository: Record<string, unknown> = { defaultBranchRef: { name: 'main' } };
    for (const [key, value] of Object.entries(variables ?? {})) {
      if (/^n\d+$/.test(key)) repository[key] = pulls.find((pr) => pr.number === value) ?? null;
      if (/^h\d+$/.test(key)) repository[key] = { nodes: pulls.filter((pr) => pr.headRefName === value).slice(0, 5) };
      if (/^b\d+$/.test(key)) repository[key] = { nodes: pulls.filter((pr) => pr.baseRefName === value).slice(0, 10) };
    }
    return { viewer: actor, repository } as never;
  }
  if (query.includes('pullRequests(')) {
    const page = pulls.slice(0, Number(variables?.first));
    return {
      viewer: actor,
      reviewRequested: { nodes: [] },
      repository: {
        defaultBranchRef: { name: 'main' },
        pullRequests: { totalCount: pulls.length, nodes: page, pageInfo: { hasNextPage: true, endCursor: 'next' } },
      },
    } as never;
  }
  throw new Error(`unexpected query ${query.slice(0, 60)}`);
});
const lookups = () =>
  ghGraphql.mock.calls.filter(([query]) => query.includes('issueOrPullRequest') || query.includes('headRefName: $h'));

let repo: string;

beforeAll(async () => {
  _resetCacheForTesting();
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-overview-prs-')));
  execSync(
    'git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init && git remote add origin git@github.com:acme/app.git',
    { cwd: repo },
  );
  await setGlobalSetting(experimentalStorageKey(repo), JSON.stringify({ github: true }));
});

afterAll(() => _resetOrchestrationForTesting());

describe("the Overview's pull requests", () => {
  test("a task's pull request is read only while watched, found by link or else by its pushed branch however old, never by listing the repository, and its card reads its worktree on asking", async () => {
    const worktree = path.join(repo, '..', `${path.basename(repo)}-auth-ui`);
    execSync(`git worktree add -q -b auth-ui "${worktree}"`, { cwd: repo });
    execSync('git -c user.email=t@t -c user.name=t commit -q --allow-empty -m "Draw the login form"', {
      cwd: worktree,
    });
    fs.writeFileSync(path.join(worktree, 'notes.txt'), 'todo');
    execSync('git update-ref refs/remotes/origin/main main', { cwd: repo });
    execSync('git update-ref refs/remotes/origin/auth-base main', { cwd: repo });
    await createTask(repo, 1, 'Auth base', { status: 'in_review', githubPrNumber: 41 });
    await createTask(repo, 2, 'Auth UI', {
      status: 'in_progress',
      githubPrNumber: 42,
      branch: 'auth-ui',
      worktreePath: worktree,
      parentTaskNumber: 1,
    });
    await createTask(repo, 3, 'Not started', { status: 'todo', githubPrNumber: 43 });
    const unlinked = path.join(repo, '..', `${path.basename(repo)}-gh`);
    execSync(`git worktree add -q -b opened-with-gh "${unlinked}"`, { cwd: repo });
    execSync('git update-ref refs/remotes/origin/opened-with-gh opened-with-gh', { cwd: repo });
    await createTask(repo, 4, 'Opened outside', {
      status: 'in_progress',
      branch: 'opened-with-gh',
      worktreePath: unlinked,
    });
    await createTask(repo, 5, 'No pull request yet', { status: 'in_progress', branch: 'nothing-open' });
    await createTask(repo, 6, 'Linked long ago', { status: 'in_progress', githubPrNumber: 47, branch: 'long-running' });
    expect(ghGraphql).not.toHaveBeenCalled();

    await watch('panel');
    const deadline = Date.now() + 5_000;
    let prs: { number: number; base: string; head: string; checks: string; additions: number }[] = [];
    let tasks: { number: number; pr: number | null }[] = [];
    while (prs.length < 5 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      ({ prs, tasks } = (await watch('panel')).parts[0]);
    }
    expect(prs.map((pr) => [pr.number, pr.head, pr.base, pr.checks, pr.additions]).sort()).toEqual([
      [41, 'auth-base', 'main', 'failure', 120],
      [42, 'auth-ui', 'auth-base', 'failure', 120],
      [46, 'opened-with-gh', 'auth-base', 'failure', 120],
      [47, 'long-running', 'main', 'failure', 120],
      [48, 'long-running-tests', 'long-running', 'failure', 120],
    ]);
    expect(tasks.map((task) => [task.number, task.pr]).sort()).toEqual([
      [1, 41],
      [2, 42],
      [4, 46],
      [5, null],
      [6, 47],
    ]);
    expect(ghGraphql.mock.calls.filter(([query]) => query.includes('pullRequests(first:'))).toEqual([]);
    const asked = lookups().flatMap(([, variables]) => Object.values(variables ?? {}));
    expect(asked).toEqual(expect.arrayContaining([41, 42, 47, 'opened-with-gh', 'long-running']));
    expect(asked).not.toContain('nothing-open');
    expect(asked).not.toContain('main');

    expect(await taskGit(repo, 2)).toEqual({
      branch: 'auth-ui',
      base: 'auth-base',
      dirty: 1,
      ahead: 1,
      behind: 0,
      lastSubject: 'Draw the login form',
      lastAt: expect.any(Number),
    });
    expect(await taskGit(repo, 4)).toMatchObject({ branch: 'opened-with-gh', base: 'auth-base' });
    expect(await taskGit(repo, 1)).toBeNull();
    unwatch('panel');
  });
});
