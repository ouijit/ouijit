import { spawnSync } from 'node:child_process';
import { beforeAll, describe, expect, test } from 'vitest';
import type { Ouid, World } from '../harness/ouid';
import { addProject, createWorld, startOuid, until } from '../harness/ouid';
import type { FakeGh } from './fakeGh';
import { installFakeGh } from './fakeGh';

const LOGIN_SHELL = process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash';

let world: World;
let ouid: Ouid;
let gh: FakeGh;
let project: string;

type Inbox = {
  total: number;
  truncated: boolean;
  next: string | null;
  needsReview: { number: number }[];
  mine: { number: number }[];
  others: { number: number }[];
};
type IssueList = { total: number; truncated: boolean; issues: { number: number; state: string }[] };

const cli = <T>(...args: string[]) => ouid.cli<T>(['--project', project, ...args]);
const run = <T>(...args: string[]) => ouid.run<T>(['--project', project, ...args]);
const pr = (...args: string[]) => cli<Inbox>('pr', ...args);
const issue = (...args: string[]) => cli<IssueList>('issue', ...args);
const github = (on: boolean) =>
  ouid.call('settings:set-global', `experimental:${project}`, JSON.stringify({ github: on }));

const start = () => startOuid(world, { env: { SHELL: LOGIN_SHELL, ZDOTDIR: world.home } });

beforeAll(async () => {
  world = createWorld();
  gh = installFakeGh(world);
  ouid = await start();
  project = await addProject(ouid);
  spawnSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/app.git'], { cwd: project });
}, 60_000);

describe("a project's GitHub, read through gh", () => {
  test('is unavailable until its flag is on, and then names the repository', async () => {
    expect(await ouid.call('github:availability', project, false)).toEqual({ available: false, reason: 'flag-off' });
    expect((await issue('list')).stderr).toMatch(/GitHub is not enabled for this project/);
    await github(true);
    expect(await ouid.call('github:availability', project, true)).toEqual({
      available: true,
      identity: { host: 'github.com', owner: 'acme', repo: 'app' },
    });
  });

  test('pr list groups review / yours / others, says when it stopped short, and --state and --limit reach the rest', async () => {
    const open = await pr('list');
    expect(open.json).toMatchObject({ total: 40, truncated: false, next: null });
    expect(open.json.mine.map((p) => p.number)).toEqual([1]);
    expect(open.json.needsReview).toEqual([
      expect.objectContaining({
        number: 4,
        reviewRequested: true,
        reviewDecision: 'REVIEW_REQUIRED',
        checksState: 'pending',
      }),
    ]);
    expect(open.json.others).toHaveLength(38);
    expect(open.stderr).toBe('');

    const closed = await pr('list', '--state', 'closed');
    expect(closed.json).toMatchObject({ total: 80, truncated: true });
    expect(closed.json.others).toHaveLength(50);
    expect(closed.stderr).toBe('Showing 50 of 80; raise --limit (up to 1000), or re-run, for the rest.\n');

    gh.moveOnNextPage(10);
    const all = (await pr('list', '--state', 'all', '--limit', '1000')).json;
    expect(all).toMatchObject({ total: 120, truncated: false });
    const every = [...all.needsReview, ...all.mine, ...all.others].map((p) => p.number);
    expect(new Set(every).size).toBe(120);

    gh.moveOnNextPage(110);
    const raced = await pr('list', '--state', 'all', '--limit', '1000');
    expect(raced.json).toMatchObject({ total: 120, truncated: true });
    expect(raced.stderr).toBe('Showing 119 of 120; raise --limit (up to 1000), or re-run, for the rest.\n');
    gh.restoreOrder();

    expect((await pr('list', '--state', 'merged', '--limit', '5')).json.others.map((p) => p.number)).toEqual([
      3, 6, 9, 12, 15,
    ]);
    expect((await pr('list', '--state', 'draft')).stderr).toMatch(/--state must be one of open, closed, merged, all/);
    expect((await pr('list', '--limit', '0')).stderr).toMatch(/--limit must be between 1 and 1000/);
    expect((await pr('list', '--limit', '5abc')).stderr).toMatch(/--limit must be between 1 and 1000/);
    expect(gh.calls().every((args) => !args.includes('first=200'))).toBe(true);
  });

  test('pr view reads one with its threads, timeline, checks and what stands in the way of merging', async () => {
    const view = await run('pr', 'view', '7');
    expect(view).toMatchObject({
      number: 7,
      title: 'PR 7',
      state: 'open',
      author: 'someone',
      body: 'Fixes the login.',
      headSha: 'h'.repeat(40),
      baseSha: 'b'.repeat(40),
      viewer: 'me',
      checksState: 'success',
      merge: {
        mergeable: 'MERGEABLE',
        blockers: ['Blocked by a branch protection rule'],
        hardBlock: null,
        queue: null,
      },
      threads: [
        {
          path: 'auth.ts',
          side: 'RIGHT',
          comments: [expect.objectContaining({ body: 'Why?', databaseId: 11, side: 'RIGHT' })],
        },
      ],
      timeline: [expect.objectContaining({ kind: 'review', reviewState: 'APPROVED' })],
      checks: [
        { name: 'test', conclusion: 'SUCCESS', status: 'COMPLETED', url: 'https://ci/1' },
        { name: 'lint', conclusion: 'SUCCESS', status: 'COMPLETED' },
      ],
    });
    expect((await cli('pr', 'view', '500')).stderr).toMatch(/Pull request #500 not found/);
  });

  test('issue list pages by state up to --limit, and issue view reads one', async () => {
    const open = await issue('list');
    expect(open.json).toMatchObject({ total: 30, truncated: false });
    expect(open.json.issues.every((i) => i.state === 'open')).toBe(true);

    const all = await issue('list', '--state', 'all', '--limit', '40');
    expect(all.json).toMatchObject({ total: 45, truncated: true });
    expect(all.json.issues).toHaveLength(40);
    expect(all.stderr).toBe('Showing 40 of 45; raise --limit (up to 1000), or re-run, for the rest.\n');

    const closed = (await issue('list', '--state', 'closed')).json;
    expect(closed.issues.map((i) => i.number)).toEqual(Array.from({ length: 15 }, (_, i) => i * 3 + 1));

    expect(await run('issue', 'view', '2')).toMatchObject({
      number: 2,
      title: 'Issue 2',
      body: 'It broke.',
      labels: [{ name: 'bug', color: 'ff0000' }],
      assignees: ['me'],
      commentCount: 1,
      viewer: 'me',
      timeline: [
        expect.objectContaining({ kind: 'comment', body: 'Same here', databaseId: 7, author: 'someone' }),
        expect.objectContaining({ kind: 'event', eventType: 'closed', author: 'me' }),
      ],
    });
    expect((await issue('view', '999')).stderr).toMatch(/Issue #999 not found/);

    await github(false);
    expect((await issue('list')).stderr).toMatch(/GitHub/);
    expect((await issue('view', '2')).stderr).toMatch(/GitHub/);
    await github(true);
  });

  test('a task takes a pull request and an issue, and one issue belongs to one task', async () => {
    await run('task', 'create', 'Fix login');
    await run('task', 'create', 'Fix logout');

    expect(await run('pr', 'link', '12', '--task', '1')).toEqual({
      success: true,
      taskNumber: 1,
      prNumber: 12,
    });
    expect(await run('issue', 'link', '2', '--task', '1')).toEqual({
      success: true,
      taskNumber: 1,
      issue: 2,
    });
    expect(await run('task', 'get', '1')).toMatchObject({ githubPrNumber: 12, githubIssueNumber: 2 });
    expect((await cli('issue', 'link', '2', '--task', '2')).stderr).toMatch(/Issue #2 is already linked to task #1/);
    expect((await cli('issue', 'link', '999', '--task', '2')).stderr).toMatch(/Issue #999 not found/);
    expect((await cli('pr', 'link', '12', '--task', '9')).stderr).toMatch(/Task not found/);

    const inbox = (await pr('list')).json as Inbox & { linkedTasks: Record<string, number> };
    expect(inbox.linkedTasks).toEqual({ 12: 1 });
  });

  test('the Overview lists the pull requests of tasks under way and those stacked on them, asking only for branches pushed', async () => {
    const begin = async (name: string, branch: string) =>
      (await run<{ task: { taskNumber: number } }>('task', 'create-and-start', name, '--branch', branch, '--skip-hook'))
        .task.taskNumber;
    const linked = await begin('Linked', 'elsewhere');
    await run('pr', 'link', '28', '--task', String(linked));
    const pushed = await begin('Pushed', 'branch-31');
    spawnSync('git', ['update-ref', 'refs/remotes/origin/branch-31', 'HEAD'], { cwd: project });
    const unpushed = await begin('Unpushed', 'branch-37');
    gh.setPull(34, { baseRefName: 'branch-31' });
    // Task pull requests are read once a minute from startup, so a server started now reads these at once.
    await ouid.shutDown();
    ouid = await start();

    type Part = {
      host: string;
      tasks: { number: number; pr: number | null }[];
      prs: { key: string; number: number }[];
      prTrouble?: string | null;
    };
    const local = async () =>
      (await ouid.call<{ parts: Part[] }>('orchestration:watch', 'acceptance-prs')).parts.find(
        (p) => p.host === 'local',
      )!;
    const part = await until('the pull requests are read', async () => {
      const seen = await local();
      return seen.prs.length >= 3 && seen;
    });
    expect(part.prs.map((p) => p.number).sort((a, b) => a - b)).toEqual([28, 31, 34]);
    expect(part.prs.find((p) => p.number === 34)).toEqual({
      key: `${project}#pr34`,
      projectPath: project,
      number: 34,
      title: 'PR 34',
      state: 'open',
      isDraft: false,
      head: 'branch-34',
      base: 'branch-31',
      additions: 1,
      deletions: 0,
      files: 1,
      checks: 'none',
      review: null,
      url: 'https://github.com/acme/app/pull/34',
    });
    const prOf = (n: number) => part.tasks.find((t) => t.number === n)?.pr;
    expect([prOf(linked), prOf(pushed), prOf(unpushed)]).toEqual([28, 31, null]);
    expect(part.prTrouble ?? null).toBeNull();
    expect(gh.calls().some((args) => args.includes('h0=branch-37') || args.some((a) => a.endsWith('=branch-37')))).toBe(
      false,
    );
    await ouid.call('orchestration:unwatch', 'acceptance-prs');
  });
});
