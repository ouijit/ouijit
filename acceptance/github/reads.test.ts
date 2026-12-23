import { spawnSync } from 'node:child_process';
import { beforeAll, describe, expect, test } from 'vitest';
import { fakeGh, type FakeGh, type Fixture } from '../harness/fakeGh';
import { addProject, createWorld, startOuid, type Ouid } from '../harness/ouid';

const actor = { login: 'someone', avatarUrl: 'https://avatars/someone' };
const stamp = '2026-12-01T00:00:00Z';
const PR_STATES = ['OPEN', 'CLOSED', 'MERGED'];

function pull(number: number) {
  return {
    number,
    state: PR_STATES[(number - 1) % 3],
    title: `PR ${number}`,
    isDraft: false,
    url: `https://github.com/acme/app/pull/${number}`,
    createdAt: stamp,
    updatedAt: stamp,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    reviewDecision: null,
    headRefName: `branch-${number}`,
    baseRefName: 'main',
    isCrossRepository: false,
    author: actor,
    comments: { totalCount: 0 },
    labels: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [] } } } }] },
    body: `Body of ${number}`,
    headRefOid: `head${number}`,
    baseRefOid: `base${number}`,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    viewerCanUpdate: true,
    viewerCanMergeAsAdmin: false,
    reviewThreads: { nodes: [] },
    timelineItems: { nodes: [] },
  };
}

function issue(number: number) {
  return {
    number,
    state: number % 3 === 1 ? 'CLOSED' : 'OPEN',
    title: `Issue ${number}`,
    stateReason: null,
    url: `https://github.com/acme/app/issues/${number}`,
    createdAt: stamp,
    updatedAt: stamp,
    author: actor,
    body: 'It broke.',
    comments: { totalCount: 0 },
    labels: { nodes: [] },
    assignees: { nodes: [] },
    timelineItems: { nodes: [] },
  };
}

/** 120 pull requests and 45 issues, as GitHub's GraphQL connections page them. */
const fixture: Fixture = {
  owner: 'acme',
  repo: 'app',
  viewer: { login: 'me', avatarUrl: 'https://avatars/me' },
  pulls: Array.from({ length: 120 }, (_, i) => pull(i + 1)),
  issues: Array.from({ length: 45 }, (_, i) => issue(i + 1)),
  updatedMidRead: null,
};

let ouid: Ouid;
let gh: FakeGh;
let project: string;

const ouijit = (...args: string[]) => ouid.cli(['--project', project, ...args]);
async function read<T = unknown>(...args: string[]): Promise<{ json: T; stderr: string }> {
  const result = await ouijit(...args);
  if (result.code !== 0) throw new Error(`ouijit ${args.join(' ')} exited ${result.code}: ${result.stderr}`);
  return { json: result.json as T, stderr: result.stderr };
}
const failure = async (...args: string[]) => {
  const result = await ouijit(...args);
  expect(result.code).not.toBe(0);
  return result.stderr;
};
const setGithub = (on: boolean) =>
  ouid.call('settings:set-global', `experimental:${project}`, JSON.stringify({ github: on }));

beforeAll(async () => {
  const world = createWorld();
  const fake = fakeGh(world, fixture);
  gh = fake.gh;
  ouid = await startOuid(world, { env: fake.env });
  project = await addProject(ouid);
  spawnSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/app.git'], { cwd: project });
  await setGithub(true);
});

type Inbox = {
  total: number;
  truncated: boolean;
  next: string | null;
  needsReview: [];
  mine: [];
  others: { number: number }[];
};
type IssueList = { total: number; truncated: boolean; issues: { number: number; state: string }[] };

describe('reading pull requests and issues through gh', () => {
  test('pr list says when it stopped short, --state and --limit reach the rest, and pr view reads one', async () => {
    const open = await read<Inbox>('pr', 'list');
    expect(open.json).toMatchObject({ total: 40, truncated: false, next: null, needsReview: [], mine: [] });
    expect(open.json.others).toHaveLength(40);
    expect(open.stderr).toBe('');

    const closed = await read<Inbox>('pr', 'list', '--state', 'closed');
    expect(closed.json).toMatchObject({ total: 80, truncated: true });
    expect(closed.json.others).toHaveLength(50);
    expect(closed.stderr).toBe('Showing 50 of 80; raise --limit (up to 1000), or re-run, for the rest.\n');

    gh.write({ ...gh.read(), updatedMidRead: 10 });
    const all = (await read<Inbox>('pr', 'list', '--state', 'all', '--limit', '1000')).json;
    expect(all).toMatchObject({ total: 120, truncated: false });
    expect(new Set(all.others.map((p) => p.number)).size).toBe(120);
    expect(all.others).toHaveLength(120);

    gh.write({ ...gh.read(), updatedMidRead: 110 });
    const raced = await read<Inbox>('pr', 'list', '--state', 'all', '--limit', '1000');
    expect(raced.json).toMatchObject({ total: 120, truncated: true });
    expect(raced.json.others).toHaveLength(119);
    expect(raced.stderr).toBe('Showing 119 of 120; raise --limit (up to 1000), or re-run, for the rest.\n');
    gh.write(fixture);

    const merged = (await read<Inbox>('pr', 'list', '--state', 'merged', '--limit', '5')).json;
    expect(merged.others.map((p) => p.number)).toEqual([3, 6, 9, 12, 15]);

    expect(await failure('pr', 'list', '--state', 'draft')).toMatch(/--state must be one of open, closed, merged, all/);
    expect(await failure('pr', 'list', '--limit', '0')).toMatch(/--limit must be between 1 and 1000/);
    expect(await failure('pr', 'list', '--limit', '5abc')).toMatch(/--limit must be between 1 and 1000/);

    expect((await read('pr', 'view', '10')).json).toMatchObject({
      number: 10,
      state: 'open',
      body: 'Body of 10',
      headSha: 'head10',
      baseSha: 'base10',
      checksState: 'success',
      merge: { mergeable: 'MERGEABLE', blockers: [] },
      viewer: 'me',
    });
    expect(await failure('pr', 'view', '999')).toMatch(/Pull request #999 not found/);
  });

  test('issue list pages by state up to --limit, issue view reads one, and a link checks the issue first', async () => {
    const open = await read<IssueList>('issue', 'list');
    expect(open.json).toMatchObject({ total: 30, truncated: false });
    expect(open.json.issues.every((i) => i.state === 'open')).toBe(true);

    const all = await read<IssueList>('issue', 'list', '--state', 'all', '--limit', '40');
    expect(all.json).toMatchObject({ total: 45, truncated: true });
    expect(all.json.issues).toHaveLength(40);
    expect(all.stderr).toBe('Showing 40 of 45; raise --limit (up to 1000), or re-run, for the rest.\n');

    const closed = (await read<IssueList>('issue', 'list', '--state', 'closed')).json;
    expect(closed.issues.map((i) => i.number)).toEqual(
      fixture.issues.filter((i) => i.state === 'CLOSED').map((i) => i.number),
    );

    expect((await read('issue', 'view', '2')).json).toMatchObject({ number: 2, title: 'Issue 2', body: 'It broke.' });
    expect(await failure('issue', 'view', '999')).toMatch(/Issue #999 not found/);

    await read('task', 'create', 'First');
    await read('task', 'create', 'Second');
    expect((await read('issue', 'link', '2', '--task', '1')).json).toEqual({ success: true, taskNumber: 1, issue: 2 });
    expect(await failure('issue', 'link', '2', '--task', '2')).toMatch(/Issue #2 is already linked to task #1/);
    expect(await failure('issue', 'link', '999', '--task', '2')).toMatch(/Issue #999 not found/);
    expect((await read('task', 'get', '1')).json).toMatchObject({ githubIssueNumber: 2 });

    await setGithub(false);
    expect(await failure('issue', 'list')).toMatch(/GitHub/);
    expect(await failure('issue', 'view', '2')).toMatch(/GitHub/);
    expect(await failure('pr', 'list')).toMatch(/GitHub/);
    await setGithub(true);
  });
});

describe('what is kept per pull request without asking GitHub', () => {
  test('review drafts and a lens are kept per pull request, and a link moves a task to another', async () => {
    const draft = (
      await read<{ id: string }>('pr', 'draft', 'add', '12', '--file', 'src/a.ts', '--line', '4', '--body', 'can throw')
    ).json;
    expect(draft).toMatchObject({
      prNumber: 12,
      path: 'src/a.ts',
      line: 4,
      startLine: 4,
      side: 'RIGHT',
      origin: 'cli',
    });
    await read(
      'pr',
      'draft',
      'add',
      '12',
      '--file',
      'src/a.ts',
      '--line',
      '2',
      '--body',
      'earlier',
      '--origin',
      'claude',
    );
    const listed = (await read<Array<{ line: number; origin: string }>>('pr', 'draft', 'list', '12')).json;
    expect(listed.map((d) => [d.line, d.origin])).toEqual([
      [2, 'claude'],
      [4, 'cli'],
    ]);
    expect((await read('pr', 'draft', 'list', '13')).json).toEqual([]);
    expect(await failure('pr', 'draft', 'discard', '13', draft.id)).toMatch(/No draft/);
    await read('pr', 'draft', 'discard', '12', draft.id);
    expect((await read<unknown[]>('pr', 'draft', 'list', '12')).json).toHaveLength(1);

    const lens = (groups: unknown) => JSON.stringify({ headSha: 'head12', groups });
    expect(await failure('pr', 'lens', 'set', '12', '--body', lens([]))).toMatch(/Expected/);
    await read(
      'pr',
      'lens',
      'set',
      '12',
      '--body',
      lens([{ title: 'Auth', slices: [{ path: 'src/a.ts', ranges: [[9, 3]] }, { path: '' }] }]),
    );
    expect((await read('pr', 'lens', 'get', '12', '--head-sha', 'head12')).json).toEqual({
      groups: [{ title: 'Auth', slices: [{ path: 'src/a.ts', ranges: [[3, 9]] }] }],
      lensId: null,
      lensName: null,
      stale: false,
      omitted: 0,
      running: null,
    });
    expect((await read('pr', 'lens', 'get', '12', '--head-sha', 'moved')).json).toMatchObject({
      groups: null,
      stale: true,
    });
    await read('pr', 'lens', 'clear', '12');
    expect((await read('pr', 'lens', 'get', '12', '--head-sha', 'head12')).json).toBeNull();

    await read('pr', 'link', '12', '--task', '2');
    await read('pr', 'link', '15', '--task', '2');
    expect((await read('task', 'get', '2')).json).toMatchObject({ githubPrNumber: 15 });
    expect(await failure('pr', 'link', '12', '--task', '99')).toMatch(/Task not found/);
  });
});
