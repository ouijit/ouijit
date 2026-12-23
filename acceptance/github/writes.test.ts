import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import type { Ouid } from '../harness/ouid';
import { addProject, createWorld, startOuid } from '../harness/ouid';
import type { FakeGh } from './fakeGh';
import { installFakeGh } from './fakeGh';

const LOGIN_SHELL = process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
const REPO = 'acme/app';

type Result = { success: boolean; error?: string };
type Comment = { databaseId: number; body: string; author: string };
type Detail = {
  state: string;
  threads: { id: string; path: string; line: number; isResolved: boolean; comments: Comment[] }[];
  timeline: { kind: string; body?: string; reviewState?: string; eventType?: string; databaseId?: number }[];
};
type Task = {
  taskNumber: number;
  name: string;
  status: string;
  branch?: string;
  prompt?: string;
  mergeTarget?: string;
};

let ouid: Ouid;
let gh: FakeGh;
let project: string;

const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
};
const call = <T = Result>(channel: string, ...args: unknown[]) => ouid.call<T>(channel, project, ...args);
const detail = (pr: number) => call<Detail>('github:pull-request', pr);
const task = async (n: number) =>
  (await ouid.run<Task>(['--project', project, 'task', 'get', String(n)])) as Task & {
    githubPrNumber?: number;
    githubIssueNumber?: number;
  };
const writesSince = (count: number) => gh.writes().slice(count);

beforeAll(async () => {
  const world = createWorld();
  gh = installFakeGh(world);
  ouid = await startOuid(world, { env: { SHELL: LOGIN_SHELL, ZDOTDIR: world.home } });
  project = await addProject(ouid);
  const remote = path.join(world.root, 'github', 'app.git');
  git(world.root, 'init', '-q', '--bare', remote);
  git(project, 'remote', 'add', 'origin', `git@github.com:${REPO}.git`);
  git(project, 'config', `url.${remote}.pushInsteadOf`, `git@github.com:${REPO}.git`);
  gh.setRemote(remote);
  await ouid.call('settings:set-global', `experimental:${project}`, JSON.stringify({ github: true }));
}, 60_000);

describe('writing to GitHub through gh', () => {
  test('a review sends its replies first and the rest as one submission, and a refused one keeps only what did not land', async () => {
    const draft = (fields: Record<string, unknown>) =>
      call('github:save-draft', { prNumber: 7, side: 'RIGHT', snippet: null, headSha: null, ...fields });
    await draft({
      path: 'auth.ts',
      line: 2,
      body: 'Because of the cookie.',
      replyToThreadId: 't1',
      replyToCommentId: 11,
    });
    await draft({ path: 'auth.ts', line: 5, startLine: 3, body: 'Split this up.' });
    await draft({ path: 'auth.ts', line: 9, body: 'And this.' });

    expect(await call('github:submit-review', 7, 'REQUEST_CHANGES', '')).toEqual({
      success: false,
      error: 'GitHub needs a summary to request changes. Write one, or comment instead.',
    });
    expect(gh.writes()).toEqual([]);

    const sent = await call<Result & { url?: string }>('github:submit-review', 7, 'COMMENT', '');
    expect(sent).toEqual({
      success: true,
      url: expect.stringMatching(/^https:\/\/github\.com\/acme\/app\/pull\/7#pullrequestreview-\d+$/),
    });
    expect(gh.writes()).toEqual([
      {
        args: ['api', `repos/${REPO}/pulls/7/comments/11/replies`, '--method', 'POST', '--input', '-'],
        body: { body: 'Because of the cookie.' },
      },
      {
        args: ['api', `repos/${REPO}/pulls/7/reviews`, '--method', 'POST', '--input', '-'],
        body: {
          event: 'COMMENT',
          comments: [
            { path: 'auth.ts', line: 5, side: 'RIGHT', start_line: 3, start_side: 'RIGHT', body: 'Split this up.' },
            { path: 'auth.ts', line: 9, side: 'RIGHT', body: 'And this.' },
          ],
        },
      },
    ]);
    expect(await call('github:drafts', 7)).toEqual([]);
    const after = await detail(7);
    expect(after.threads.find((t) => t.id === 't1')!.comments.map((c) => c.body)).toEqual([
      'Why?',
      'Because of the cookie.',
    ]);
    expect(after.threads.filter((t) => t.id !== 't1').map((t) => [t.path, t.line, t.comments[0].body])).toEqual([
      ['auth.ts', 5, 'Split this up.'],
      ['auth.ts', 9, 'And this.'],
    ]);

    const before = gh.writes().length;
    await draft({ path: 'auth.ts', line: 2, body: 'One more thing.', replyToThreadId: 't1', replyToCommentId: 11 });
    await draft({ path: 'gone.ts', line: 1, body: 'This file left the diff.' });
    const refused = await call('github:submit-review', 7, 'APPROVE', 'Looks good');
    expect(refused).toEqual({ success: false, error: expect.stringMatching(/Unprocessable Entity \(HTTP 422\)/) });
    expect(writesSince(before).map((w) => w.args[1])).toEqual([`repos/${REPO}/pulls/7/comments/11/replies`]);
    expect((await call<{ path: string }[]>('github:drafts', 7)).map((d) => d.path)).toEqual(['gone.ts']);

    const discard = (await call<{ id: string }[]>('github:drafts', 7))[0].id;
    await call('github:discard-draft', discard);
    expect(await call('github:submit-review', 1, 'APPROVE', 'Mine')).toEqual({
      success: false,
      error: expect.stringMatching(/Unprocessable Entity \(HTTP 422\)/),
    });
    expect(await call('github:submit-review', 7, 'APPROVE', '')).toEqual({ success: true, url: expect.any(String) });
    expect(gh.writes().at(-1)).toEqual({
      args: ['api', `repos/${REPO}/pulls/7/reviews`, '--method', 'POST', '--input', '-'],
      body: { event: 'APPROVE' },
    });
    expect((await detail(7)).timeline).toContainEqual(
      expect.objectContaining({ kind: 'review', reviewState: 'APPROVED', author: 'me' }),
    );
  });

  test('a comment, a reply, resolving a thread and deleting comments reach GitHub, and the pull request shows each', async () => {
    const before = gh.writes().length;
    expect(await call('github:comment', 8, '   ')).toEqual({ success: false, error: 'Comment is empty' });
    expect(await call('github:reply-to-thread', 8, 11, '')).toEqual({ success: false, error: 'Reply is empty' });
    expect(gh.writes()).toHaveLength(before);

    expect(await call('github:comment', 8, 'Shipping this today.')).toEqual({ success: true });
    expect(await call('github:reply-to-thread', 8, 11, 'Fixed in the next commit.')).toEqual({ success: true });
    expect(await call('github:resolve-thread', 't1', true)).toEqual({ success: true });
    expect(writesSince(before)).toEqual([
      {
        args: ['api', `repos/${REPO}/issues/8/comments`, '--method', 'POST', '--input', '-'],
        body: { body: 'Shipping this today.' },
      },
      {
        args: ['api', `repos/${REPO}/pulls/8/comments/11/replies`, '--method', 'POST', '--input', '-'],
        body: { body: 'Fixed in the next commit.' },
      },
      { args: ['api', 'graphql', '-f', expect.stringContaining('resolveReviewThread'), '-f', 'threadId=t1'] },
    ]);

    let pr = await detail(8);
    const comment = pr.timeline.find((item) => item.kind === 'comment' && item.body === 'Shipping this today.')!;
    const thread = pr.threads.find((t) => t.id === 't1')!;
    expect(thread.isResolved).toBe(true);
    const reply = thread.comments.find((c) => c.body === 'Fixed in the next commit.')!;
    expect(reply.author).toBe('me');

    expect(await call('github:resolve-thread', 't1', false)).toEqual({ success: true });
    expect(await call('github:resolve-thread', 'nope', true)).toEqual({
      success: false,
      error: "Could not resolve to a node with the global id of 'nope'",
    });
    expect(await call('github:delete-comment', 'issue', comment.databaseId)).toEqual({ success: true });
    expect(await call('github:delete-comment', 'review', reply.databaseId)).toEqual({ success: true });
    expect(await call('github:delete-comment', 'issue', 7)).toEqual({
      success: false,
      error: 'Your GitHub token lacks permission for this action.',
    });
    expect(
      gh
        .writes()
        .slice(-3)
        .map((w) => w.args.slice(0, 4)),
    ).toEqual([
      ['api', 'graphql', '-f', expect.stringContaining('unresolveReviewThread')],
      ['api', `repos/${REPO}/issues/comments/${comment.databaseId}`, '--method', 'DELETE'],
      ['api', `repos/${REPO}/pulls/comments/${reply.databaseId}`, '--method', 'DELETE'],
    ]);

    pr = await detail(8);
    expect(pr.threads.find((t) => t.id === 't1')).toMatchObject({ isResolved: false, comments: [{ body: 'Why?' }] });
    expect(pr.timeline.some((item) => item.body === 'Shipping this today.')).toBe(false);
  });

  test('merging and closing go through gh pr, refusals come back in its words, and the merge queue can be left', async () => {
    const merge = (pr: number, options: Record<string, unknown>) => call('github:merge-pr', pr, options);
    const direct = { via: 'direct', method: 'squash', deleteBranch: true, bypass: false };

    expect(await merge(7, direct)).toEqual({
      success: false,
      error: expect.stringContaining('is not mergeable: the base branch policy prohibits the merge.'),
    });
    expect(await merge(7, { via: 'queue' })).toEqual({
      success: false,
      error: '--merge, --rebase, or --squash required when not running interactively',
    });
    const before = gh.writes().length;
    expect(await merge(7, { ...direct, bypass: true })).toEqual({ success: true });
    expect(writesSince(before)).toEqual([
      { args: ['pr', 'merge', '7', '--repo', REPO, '--squash', '--delete-branch', '--admin'] },
    ]);
    expect((await detail(7)).state).toBe('merged');
    expect(await call('github:close-pr', 7, '')).toEqual({
      success: false,
      error: expect.stringContaining("can't be closed because it was already merged"),
    });

    expect(await call('github:close-pr', 10, 'Superseded by #12.')).toEqual({ success: true });
    expect(writesSince(before + 1)).toEqual([
      { args: ['pr', 'close', '10', '--repo', REPO] },
      {
        args: ['api', `repos/${REPO}/issues/10/comments`, '--method', 'POST', '--input', '-'],
        body: { body: 'Superseded by #12.' },
      },
    ]);
    const closed = await detail(10);
    expect(closed.state).toBe('closed');
    expect(closed.timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'comment', body: 'Superseded by #12.' }),
        expect.objectContaining({ kind: 'event', eventType: 'closed' }),
      ]),
    );

    gh.setQueue(13, 'queued');
    gh.setQueue(16, 'auto');
    expect(await call('github:leave-merge-queue', 13)).toEqual({ success: true });
    expect(await call('github:leave-merge-queue', 16)).toEqual({ success: true });
    expect(await call('github:leave-merge-queue', 500)).toEqual({
      success: false,
      error: 'Pull request #500 not found',
    });
    expect(gh.writes().slice(-2)).toEqual([
      { args: ['api', 'graphql', '-f', expect.stringContaining('dequeuePullRequest'), '-f', 'id=PR_13'] },
      { args: ['api', 'graphql', '-f', expect.stringContaining('disablePullRequestAutoMerge'), '-f', 'id=PR_16'] },
    ]);
  });

  test("a task's branch is pushed and opened as a pull request that closes its issue, and the task takes its number", async () => {
    await ouid.run(['--project', project, 'task', 'create', 'Bare card']);
    expect(await call('github:create-pr', 1, {})).toEqual({
      success: false,
      error: 'Task has no branch to open a pull request from',
    });
    expect(await call('github:create-pr', 99, {})).toEqual({ success: false, error: 'Task not found' });

    const started = await ouid.run<{ task: Task }>([
      '--project',
      project,
      'task',
      'create-and-start',
      'Fix login',
      '--prompt',
      'Sessions expire early.',
      '--skip-hook',
    ]);
    const n = started.task.taskNumber;
    expect(await call('github:link-task-issue', n, 2)).toEqual({ success: true });
    const { branch, mergeTarget } = await task(n);

    const before = gh.writes().length;
    const opened = await call<Result & { url?: string; prNumber?: number }>('github:create-pr', n, { draft: true });
    expect(opened).toEqual({ success: true, url: 'https://github.com/acme/app/pull/121', prNumber: 121 });
    expect(writesSince(before)).toEqual([
      {
        args: [
          'pr',
          'create',
          '--repo',
          REPO,
          '--head',
          branch,
          '--title',
          'Fix login',
          '--body',
          'Sessions expire early.\n\nFixes #2',
          '--base',
          mergeTarget,
          '--draft',
        ],
      },
    ]);
    expect(git(project, 'rev-parse', `${branch}@{upstream}`)).toBe(git(project, 'rev-parse', branch!));
    expect(await task(n)).toMatchObject({ githubPrNumber: 121 });
    expect(await detail(121)).toMatchObject({ state: 'open', title: 'Fix login', isDraft: true, headRefName: branch });

    expect(await call('github:create-pr', n, { title: 'Again', body: 'Fixes #2 already' })).toEqual({
      success: false,
      error: expect.stringContaining(
        `a pull request for branch "${branch}" into branch "${mergeTarget}" already exists`,
      ),
    });
  });

  test('an issue and a pull request each become a task once', async () => {
    const fromIssue = await call<Result & { taskNumber?: number }>('github:task-from-issue', 5);
    expect(fromIssue).toEqual({ success: true, taskNumber: expect.any(Number) });
    expect(await task(fromIssue.taskNumber!)).toMatchObject({
      name: 'Issue 5',
      status: 'todo',
      prompt: 'It broke.\n\nhttps://github.com/acme/app/issues/5',
      githubIssueNumber: 5,
    });
    expect(await call('github:task-from-issue', 5)).toEqual({
      success: false,
      error: `Issue #5 is already linked to task #${fromIssue.taskNumber}`,
    });
    expect(await call('github:task-from-issue', 999)).toEqual({ success: false, error: 'Issue #999 not found' });

    const head = git(project, 'rev-parse', 'HEAD');
    gh.setPull(20, { headRefOid: head, baseRefOid: head, headRefName: 'feature/login', baseRefName: 'main' });
    const fromPr = await call<Result & { taskNumber?: number; mergeTarget?: string; headRef?: string }>(
      'github:task-from-pr',
      20,
    );
    expect(fromPr).toEqual({
      success: true,
      taskNumber: expect.any(Number),
      mergeTarget: 'main',
      headRef: 'feature/login',
    });
    expect(git(project, 'rev-parse', 'refs/heads/feature/login')).toBe(head);
    expect(await task(fromPr.taskNumber!)).toMatchObject({
      name: 'PR #20: PR 20',
      status: 'todo',
      prompt: 'Fixes the login.\n\nhttps://github.com/acme/app/pull/20',
      mergeTarget: 'main',
      githubPrNumber: 20,
    });
    expect(await call('github:task-from-pr', 20)).toEqual({
      success: false,
      error: `Task #${fromPr.taskNumber} is already linked to pull request #20`,
    });
    expect(await call('github:task-from-pr', 500)).toEqual({ success: false, error: 'Pull request #500 not found' });
  });

  test('the files a reviewer has viewed are kept per pull request, and a new head clears them', async () => {
    expect(await call('github:viewed-files', 7, 'a'.repeat(40))).toEqual([]);
    expect(await call('github:set-file-viewed', 7, 'a'.repeat(40), 'auth.ts', true)).toEqual(['auth.ts']);
    expect(await call('github:set-file-viewed', 7, 'a'.repeat(40), 'b.ts', true)).toEqual(['auth.ts', 'b.ts']);
    expect(await call('github:set-file-viewed', 7, 'a'.repeat(40), 'auth.ts', false)).toEqual(['b.ts']);
    expect(await call('github:viewed-files', 7, 'a'.repeat(40))).toEqual(['b.ts']);
    expect(await call('github:viewed-files', 8, 'a'.repeat(40))).toEqual([]);
    expect(await call('github:viewed-files', 7, 'c'.repeat(40))).toEqual([]);
    expect(await call('github:set-file-viewed', 7, 'c'.repeat(40), 'auth.ts', true)).toEqual(['auth.ts']);
  });
});
