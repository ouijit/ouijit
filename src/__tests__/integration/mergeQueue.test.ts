import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFileSync } from 'node:child_process';
import { setGlobalSetting, _resetCacheForTesting } from '../../db';
import { experimentalStorageKey } from '../../experimentalFlags';
import { GithubError } from '../../github/client';
import { prHeadRef, prBaseRef } from '../../github/prDiff';
import { getPullRequest, leavePrMergeQueue, mergePr } from '../../github/service';

const { ghGraphql, runGh } = vi.hoisted(() => ({
  ghGraphql: vi.fn<typeof import('../../github/client').ghGraphql>(),
  runGh: vi.fn<typeof import('../../github/client').runGh>(),
}));

vi.mock('../../healthCheck', () => ({
  getCachedHealth: () => ({ gh: true, ghVersionOk: true }),
  currentHealth: async () => ({ gh: true, ghVersionOk: true }),
}));
vi.mock('../../github/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../github/client')>()),
  ghGraphql,
  runGh,
  probeGhAuth: async () => true,
}));

/**
 * One pull request on GitHub, and gh in front of it. `pr merge` follows gh
 * 2.97's merge.go: on a merge-queue branch it refuses `--delete-branch`, then
 * without `--admin` enables auto-merge, which GitHub turns into a queue entry
 * once required checks have passed; `--disable-auto` is a no-op once queued.
 */
interface FakePr {
  queueEnabled: boolean;
  checksPassed: boolean;
  viewerIsAdmin: boolean;
  state: 'OPEN' | 'MERGED';
  autoMerge: boolean;
  inQueue: boolean;
  events: Array<Record<string, unknown>>;
}

let gh: FakePr;

function fakeGh(args: string[]): string {
  const [cmd, sub, number] = args;
  if (cmd !== 'pr' || sub !== 'merge' || number !== '7') throw new Error(`unexpected gh ${args.join(' ')}`);
  if (args.includes('--disable-auto')) {
    if (!gh.inQueue) gh.autoMerge = false;
    return '';
  }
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

function detailResponse() {
  return {
    viewer: { login: 'me' },
    repository: {
      pullRequest: {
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
      },
    },
  };
}

ghGraphql.mockImplementation(async (query, variables = {}) => {
  if (query.includes('dequeuePullRequest')) {
    expect(variables.id).toBe('PR_node7');
    gh.inQueue = false;
    gh.events.push(event('RemovedFromMergeQueueEvent', { reason: 'manually removed' }));
    return {} as never;
  }
  if (query.includes('reviewThreads')) return detailResponse() as never;
  if (query.includes('autoMergeRequest')) {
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

let tmpDir: string;
let repoDir: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' }).trim();
}

function refsExist(): boolean {
  return git('for-each-ref', prHeadRef(7), prBaseRef(7)) !== '';
}

function ghMergeCalls(): string[][] {
  return runGh.mock.calls.map(([args]) => args);
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-merge-queue-'));
  repoDir = path.join(tmpDir, 'project');
  await fs.mkdir(repoDir, { recursive: true });
  git('init');
  git('config', 'user.email', 'test@test.com');
  git('config', 'user.name', 'Test');
  git('commit', '--allow-empty', '-m', 'base');
  git('remote', 'add', 'origin', 'git@github.com:acme/app.git');
  git('update-ref', prHeadRef(7), 'HEAD');
  git('update-ref', prBaseRef(7), 'HEAD');
  _resetCacheForTesting();
  await setGlobalSetting(experimentalStorageKey(repoDir), JSON.stringify({ github: true }));

  gh = {
    queueEnabled: true,
    checksPassed: true,
    viewerIsAdmin: false,
    state: 'OPEN',
    autoMerge: false,
    inQueue: false,
    events: [],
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
    expect(ghMergeCalls()).toEqual([['pr', 'merge', '7', '--repo', 'acme/app']]);
    expect(refsExist()).toBe(true);

    const queued = await getPullRequest(repoDir, 7);
    expect(queued.state).toBe('open');
    expect(queued.inMergeQueue).toBe(true);
    expect(queued.merge.queue).toEqual({ stage: 'queued', entryState: 'AWAITING_CHECKS' });
    // gh no-ops on a queued pull request, so a bypass would claim a merge that never happened.
    expect(queued.merge.canBypass).toBe(false);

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
    expect(ghMergeCalls()).toEqual([['pr', 'merge', '7', '--repo', 'acme/app']]);
    expect(refsExist()).toBe(true);
    expect((await getPullRequest(repoDir, 7)).merge.queue).toEqual({ stage: 'waiting', entryState: null });

    expect(await leavePrMergeQueue(repoDir, 7)).toEqual({ success: true });
    expect(ghMergeCalls().at(-1)).toEqual(['pr', 'merge', '7', '--repo', 'acme/app', '--disable-auto']);
    expect((await getPullRequest(repoDir, 7)).merge.queue).toEqual({ stage: 'idle', entryState: null });
  });

  test('an admin can merge past the queue, with a method and without deleting the branch', async () => {
    gh.viewerIsAdmin = true;
    expect((await getPullRequest(repoDir, 7)).merge.canBypass).toBe(true);

    const options = { via: 'direct', method: 'squash', deleteBranch: false, bypass: true } as const;
    expect(await mergePr(repoDir, 7, options)).toEqual({ success: true });
    expect(ghMergeCalls()).toEqual([['pr', 'merge', '7', '--repo', 'acme/app', '--squash', '--admin']]);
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
  expect(ghMergeCalls()).toEqual([['pr', 'merge', '7', '--repo', 'acme/app', '--rebase', '--delete-branch']]);
  expect(refsExist()).toBe(false);
});
