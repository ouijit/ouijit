import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFileSync } from 'node:child_process';
import { setGlobalSetting, _resetCacheForTesting } from '../../db';
import { experimentalStorageKey } from '../../experimentalFlags';
import { GithubError } from '../../github/client';
import {
  DEQUEUE_PULL_REQUEST_MUTATION,
  DISABLE_AUTO_MERGE_MUTATION,
  MERGE_QUEUE_PLACE_QUERY,
  MERGE_QUEUE_SCHEMA_QUERY,
  pullRequestDetailQuery,
  pullRequestFreshnessQuery,
  pullRequestListQuery,
} from '../../github/queries';
import { prHeadRef, prBaseRef } from '../../github/prDiff';
import {
  closePr,
  getInbox,
  getPullRequest,
  getPullRequestFreshness,
  leavePrMergeQueue,
  mergePr,
} from '../../github/service';

const { ghGraphql, ghRest, runGh } = vi.hoisted(() => ({
  ghGraphql: vi.fn<typeof import('../../github/client').ghGraphql>(),
  ghRest: vi.fn<typeof import('../../github/client').ghRest>(),
  runGh: vi.fn<typeof import('../../github/client').runGh>(),
}));

vi.mock('../../healthCheck', () => ({
  getCachedHealth: () => ({ gh: true, ghVersionOk: true }),
  currentHealth: async () => ({ gh: true, ghVersionOk: true }),
}));
vi.mock('../../github/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../github/client')>()),
  ghGraphql,
  ghRest,
  runGh,
  probeGhAuth: async () => true,
}));

/**
 * One pull request on a GitHub server, and gh in front of it, as gh 2.97's
 * merge.go behaves. A server without merge queues is GHES before 3.12: its
 * schema lacks the queue fields and timeline events, and GraphQL rejects a
 * document that names one.
 */
interface FakePr {
  serverHasMergeQueues: boolean;
  queueEnabled: boolean;
  checksPassed: boolean;
  viewerIsAdmin: boolean;
  viewerCanClose: boolean;
  commentsFail: boolean;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  autoMerge: boolean;
  inQueue: boolean;
  events: Array<Record<string, unknown>>;
  comments: string[];
}

let gh: FakePr;

function fakeGh(args: string[]): string {
  const [cmd, sub, number] = args;
  if (cmd !== 'pr' || number !== '7') throw new Error(`unexpected gh ${args.join(' ')}`);
  if (sub === 'close') {
    if (!gh.viewerCanClose) throw new GithubError('unknown', 'GraphQL: Resource not accessible by integration');
    gh.state = 'CLOSED';
    gh.inQueue = false;
    gh.autoMerge = false;
    return '';
  }
  if (sub !== 'merge') throw new Error(`unexpected gh ${args.join(' ')}`);
  if (gh.inQueue) return '';
  if (gh.queueEnabled && args.includes('--delete-branch')) {
    throw new GithubError('unknown', 'X Cannot use `-d` or `--delete-branch` when merge queue enabled');
  }
  if (gh.queueEnabled && !args.includes('--admin')) {
    if (gh.checksPassed) enqueue();
    else gh.autoMerge = true;
    return '';
  }
  if (!['--merge', '--squash', '--rebase'].some((m) => args.includes(m))) {
    throw new GithubError('unknown', '--merge, --rebase, or --squash required when not running interactively');
  }
  gh.state = 'MERGED';
  return '';
}

function enqueue(): void {
  gh.inQueue = true;
  gh.autoMerge = false;
  gh.events.push(event('AddedToMergeQueueEvent'));
}

function event(typename: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    __typename: typename,
    id: `${typename}-${gh.events.length}`,
    createdAt: '2026-12-01T00:00:00Z',
    actor: { login: 'me' },
    ...extra,
  };
}

const QUEUE_ONLY = ['isMergeQueueEnabled', 'isInMergeQueue', 'mergeQueueEntry'];

function schemaResponse() {
  const fields = ['number', 'title', 'autoMergeRequest', ...(gh.serverHasMergeQueues ? QUEUE_ONLY : [])];
  const events = ['ISSUE_COMMENT', 'MERGED_EVENT'];
  if (gh.serverHasMergeQueues) events.push('ADDED_TO_MERGE_QUEUE_EVENT', 'REMOVED_FROM_MERGE_QUEUE_EVENT');
  return {
    pullRequest: { fields: fields.map((name) => ({ name })) },
    timelineItem: { enumValues: events.map((name) => ({ name })) },
  };
}

/** Only what the server has: no merge-queue fields where it has none. */
function served<T extends Record<string, unknown>>(pr: T): T {
  if (gh.serverHasMergeQueues) return pr;
  return Object.fromEntries(Object.entries(pr).filter(([key]) => !QUEUE_ONLY.includes(key))) as T;
}

function summary() {
  return served({
    number: 7,
    title: 'Queue me',
    state: gh.state,
    isDraft: false,
    url: 'https://github.com/acme/app/pull/7',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    reviewDecision: 'APPROVED',
    headRefName: 'feature',
    baseRefName: 'main',
    isInMergeQueue: gh.inQueue,
    author: { login: 'me' },
    comments: { totalCount: 0 },
    labels: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: gh.checksPassed ? 'SUCCESS' : 'PENDING' } } }] },
  });
}

function detailResponse() {
  return {
    viewer: { login: 'me' },
    repository: {
      pullRequest: served({
        ...summary(),
        body: '',
        headRefOid: 'head',
        baseRefOid: 'base',
        mergeable: 'MERGEABLE',
        mergeStateStatus: gh.checksPassed ? 'CLEAN' : 'BLOCKED',
        viewerCanUpdate: true,
        viewerCanMergeAsAdmin: gh.viewerIsAdmin,
        isMergeQueueEnabled: gh.queueEnabled,
        mergeQueueEntry: gh.inQueue ? { state: 'AWAITING_CHECKS' } : null,
        autoMergeRequest: gh.autoMerge ? { enabledAt: '2026-12-01T00:00:00Z' } : null,
        reviewThreads: { nodes: [] },
        timelineItems: { nodes: gh.events },
        commits: {
          nodes: [
            {
              commit: {
                statusCheckRollup: {
                  state: gh.checksPassed ? 'SUCCESS' : 'PENDING',
                  contexts: { nodes: [] },
                },
              },
            },
          ],
        },
      }),
    },
  };
}

ghGraphql.mockImplementation(async (query, variables = {}) => {
  const unknown = /isMergeQueueEnabled|isInMergeQueue|mergeQueueEntry|_MERGE_QUEUE_EVENT|MergeQueueEvent/.exec(query);
  if (!gh.serverHasMergeQueues && unknown) {
    throw new GithubError('unknown', `Field '${unknown[0]}' doesn't exist on type 'PullRequest'`);
  }
  if (query === MERGE_QUEUE_SCHEMA_QUERY) return schemaResponse() as never;
  if (query === pullRequestListQuery(gh.serverHasMergeQueues)) {
    return {
      viewer: { login: 'me' },
      repository: {
        pullRequests: { totalCount: 1, nodes: [summary()], pageInfo: { hasNextPage: false, endCursor: null } },
      },
      reviewRequested: { nodes: [] },
    } as never;
  }
  if (query === pullRequestFreshnessQuery(gh.serverHasMergeQueues)) {
    return {
      repository: {
        pullRequest: served({
          headRefOid: 'head',
          updatedAt: '2026-12-01T00:00:00Z',
          state: gh.state,
          isDraft: false,
          mergeQueueEntry: gh.inQueue ? { state: 'AWAITING_CHECKS' } : null,
        }),
      },
    } as never;
  }
  if (query === DEQUEUE_PULL_REQUEST_MUTATION) {
    expect(variables.id).toBe('PR_node7');
    gh.inQueue = false;
    gh.events.push(event('RemovedFromMergeQueueEvent', { reason: 'manually removed' }));
    return {} as never;
  }
  if (query === DISABLE_AUTO_MERGE_MUTATION) {
    expect(variables.id).toBe('PR_node7');
    if (!gh.inQueue) gh.autoMerge = false;
    return {} as never;
  }
  if (query === pullRequestDetailQuery(gh.serverHasMergeQueues)) return detailResponse() as never;
  if (query === MERGE_QUEUE_PLACE_QUERY) {
    return {
      repository: {
        pullRequest: {
          id: 'PR_node7',
          isInMergeQueue: gh.inQueue,
          autoMergeRequest: gh.autoMerge ? { enabledAt: '2026-12-01T00:00:00Z' } : null,
        },
      },
    } as never;
  }
  throw new Error(`unexpected query ${query}`);
});
runGh.mockImplementation(async (args) => fakeGh(args));
ghRest.mockImplementation(async (path, options = {}) => {
  if (path !== 'repos/acme/app/issues/7/comments' || options.method !== 'POST') {
    throw new Error(`unexpected gh api ${options.method ?? 'GET'} ${path}`);
  }
  if (gh.commentsFail) throw new GithubError('unknown', 'HTTP 403: Unable to create comment because issue is locked');
  const { body } = options.body as { body: string };
  gh.comments.push(body);
  return { id: gh.comments.length, body } as never;
});

let tmpDir: string;
let repoDir: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' }).trim();
}

function refsExist(): boolean {
  return git('for-each-ref', prHeadRef(7), prBaseRef(7)) !== '';
}

function ghCalls(): string[][] {
  return runGh.mock.calls.map(([args]) => args);
}

async function addRepo(remote: string): Promise<void> {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-merge-queue-'));
  repoDir = path.join(tmpDir, 'project');
  await fs.mkdir(repoDir, { recursive: true });
  git('init');
  git('config', 'user.email', 'test@test.com');
  git('config', 'user.name', 'Test');
  git('commit', '--allow-empty', '-m', 'base');
  git('remote', 'add', 'origin', remote);
  git('update-ref', prHeadRef(7), 'HEAD');
  git('update-ref', prBaseRef(7), 'HEAD');
  _resetCacheForTesting();
  await setGlobalSetting(experimentalStorageKey(repoDir), JSON.stringify({ github: true }));
}

beforeEach(async () => {
  await addRepo('git@github.com:acme/app.git');
  gh = {
    serverHasMergeQueues: true,
    queueEnabled: true,
    checksPassed: true,
    viewerIsAdmin: false,
    viewerCanClose: true,
    commentsFail: false,
    state: 'OPEN',
    autoMerge: false,
    inQueue: false,
    events: [],
    comments: [],
  };
  runGh.mockClear();
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('a pull request whose base has a merge queue', () => {
  test('is added to the queue, shown as queued rather than merged, and can be taken out', async () => {
    expect((await getPullRequest(repoDir, 7)).merge.queue).toEqual({ stage: 'idle', entryState: null });

    expect(await mergePr(repoDir, 7, { via: 'queue' })).toEqual({ success: true });
    expect(ghCalls()).toEqual([['pr', 'merge', '7', '--repo', 'acme/app']]);
    expect(refsExist()).toBe(true);

    const queued = await getPullRequest(repoDir, 7);
    expect(queued.state).toBe('open');
    expect(queued.inMergeQueue).toBe(true);
    expect(queued.merge.queue).toEqual({ stage: 'queued', entryState: 'AWAITING_CHECKS' });

    expect(await leavePrMergeQueue(repoDir, 7)).toEqual({ success: true });
    const removed = await getPullRequest(repoDir, 7);
    expect(removed.merge.queue).toEqual({ stage: 'idle', entryState: null });
    expect(removed.timeline.map((t) => t.eventType)).toEqual([
      'added this to the merge queue',
      'removed this from the merge queue: manually removed',
    ]);
  });

  test('with checks pending, waits on auto-merge, and cancelling turns it off', async () => {
    gh.checksPassed = false;

    expect(await mergePr(repoDir, 7, { via: 'queue' })).toEqual({ success: true });
    expect(ghCalls()).toEqual([['pr', 'merge', '7', '--repo', 'acme/app']]);
    expect(refsExist()).toBe(true);
    expect((await getPullRequest(repoDir, 7)).merge.queue).toEqual({ stage: 'waiting', entryState: null });

    expect(await leavePrMergeQueue(repoDir, 7)).toEqual({ success: true });
    expect((await getPullRequest(repoDir, 7)).merge.queue).toEqual({ stage: 'idle', entryState: null });
  });

  test('an admin can merge past the queue, with a method and without deleting the branch', async () => {
    gh.viewerIsAdmin = true;

    const options = { via: 'direct', method: 'squash', deleteBranch: false, bypass: true } as const;
    expect(await mergePr(repoDir, 7, options)).toEqual({ success: true });
    expect(ghCalls()).toEqual([['pr', 'merge', '7', '--repo', 'acme/app', '--squash', '--admin']]);
    expect(refsExist()).toBe(false);
    expect((await getPullRequest(repoDir, 7)).state).toBe('merged');
  });
});

test('without a merge queue, merging is as it was', async () => {
  gh.queueEnabled = false;
  const detail = await getPullRequest(repoDir, 7);
  expect(detail.merge.queue).toBeNull();
  expect(detail.inMergeQueue).toBe(false);

  const options = { via: 'direct', method: 'rebase', deleteBranch: true, bypass: false } as const;
  expect(await mergePr(repoDir, 7, options)).toEqual({ success: true });
  expect(ghCalls()).toEqual([['pr', 'merge', '7', '--repo', 'acme/app', '--rebase', '--delete-branch']]);
  expect(refsExist()).toBe(false);
});

test('a server without merge queues loads and merges pull requests as before', async () => {
  // A different host, since what a server supports is remembered per host.
  await fs.rm(tmpDir, { recursive: true, force: true });
  await addRepo('git@ghe.acme.test:acme/app.git');
  gh.serverHasMergeQueues = false;
  gh.queueEnabled = false;
  ghGraphql.mockClear();

  const detail = await getPullRequest(repoDir, 7);
  expect(detail.title).toBe('Queue me');
  expect(detail.merge.queue).toBeNull();
  expect(detail.inMergeQueue).toBe(false);
  const inbox = await getInbox(repoDir);
  expect([...inbox.mine, ...inbox.others].map((pr) => [pr.number, pr.inMergeQueue])).toEqual([[7, false]]);
  expect((await getPullRequestFreshness(repoDir, 7)).queueEntryState).toBeNull();

  const options = { via: 'direct', method: 'squash', deleteBranch: true, bypass: false } as const;
  expect(await mergePr(repoDir, 7, options)).toEqual({ success: true });
  expect(ghCalls()).toEqual([['pr', 'merge', '7', '--repo', 'acme/app', '--squash', '--delete-branch']]);
  expect(refsExist()).toBe(false);

  const schemaAsks = ghGraphql.mock.calls.filter(([query]) => query === MERGE_QUEUE_SCHEMA_QUERY);
  expect(schemaAsks).toHaveLength(1);
});

test('closing a pull request leaves its queue, drops its diff refs, and comments only once it is closed', async () => {
  expect(await mergePr(repoDir, 7, { via: 'queue' })).toEqual({ success: true });

  gh.viewerCanClose = false;
  expect((await closePr(repoDir, 7, 'Superseded by #9')).success).toBe(false);
  expect(gh.comments).toEqual([]);
  expect(refsExist()).toBe(true);

  gh.viewerCanClose = true;
  gh.commentsFail = true;
  const commentRefused = await closePr(repoDir, 7, 'Superseded by #9');
  expect(commentRefused.success).toBe(false);
  expect(commentRefused.error).toMatch(/^Closed #7, but the comment did not post/);
  expect(refsExist()).toBe(false);
  const detail = await getPullRequest(repoDir, 7);
  expect(detail.state).toBe('closed');
  expect(detail.merge.queue).toEqual({ stage: 'idle', entryState: null });

  gh.commentsFail = false;
  runGh.mockClear();
  expect(await closePr(repoDir, 7, 'Superseded by #9')).toEqual({ success: true });
  expect(ghCalls()).toEqual([['pr', 'close', '7', '--repo', 'acme/app']]);
  expect(gh.comments).toEqual(['Superseded by #9']);

  expect(await closePr(repoDir, 7, '  ')).toEqual({ success: true });
  expect(gh.comments).toEqual(['Superseded by #9']);
});
