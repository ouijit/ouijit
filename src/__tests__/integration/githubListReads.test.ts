import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execSync } from 'node:child_process';
import { Command } from 'commander';
import type { BrowserWindow } from 'electron';

import { registerPrCommands } from '../../cli/commands/pr';
import { registerIssueCommands } from '../../cli/commands/issue';
import { requireProject } from '../../cli/detect';
import { startHookServer, stopHookServer } from '../../hookServer';
import { getApiPort } from '../../apiPort';
import { issueToken, revokeAllTokens } from '../../apiAuth';
import { setGlobalSetting, _resetCacheForTesting } from '../../db';
import { experimentalStorageKey } from '../../experimentalFlags';
import { ISSUE_DETAIL_QUERY, MERGE_QUEUE_SCHEMA_QUERY } from '../../github/queries';
import type { ActiveSession } from '../../types';

const { sessions, ghGraphql } = vi.hoisted(() => ({
  sessions: [] as ActiveSession[],
  ghGraphql: vi.fn<typeof import('../../github/client').ghGraphql>(),
}));

vi.mock('../../ptyManager', () => ({
  getActiveSessions: () => sessions,
  isPtyActive: (ptyId: string) => sessions.some((s) => s.ptyId === ptyId),
  callerTerminal: (ptyId: string) => ptyId,
  getPtySpawnContext: (ptyId: string) => {
    const s = sessions.find((x) => x.ptyId === ptyId);
    return s ? { projectPath: s.projectPath, sandbox: s.sandbox } : null;
  },
  getPtyTaskContext: () => null,
}));
vi.mock('../../healthCheck', () => ({
  getCachedHealth: () => ({ gh: true, ghVersionOk: true }),
  currentHealth: async () => ({ gh: true, ghVersionOk: true }),
}));
vi.mock('../../github/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../github/client')>()),
  ghGraphql,
  probeGhAuth: async () => true,
}));

/** 120 pull requests and 45 issues, answered as GitHub's GraphQL connections page them. */
const PR_STATES = ['OPEN', 'CLOSED', 'MERGED'] as const;
const pulls = Array.from({ length: 120 }, (_, i) => ({ number: i + 1, state: PR_STATES[i % 3] }));
const issues = Array.from({ length: 45 }, (_, i) => ({ number: i + 1, state: i % 3 === 0 ? 'CLOSED' : 'OPEN' }));

/** A row updated while the next page is in flight, which moves it to the front of the order. */
let updatedMidRead: number | null = null;

function page<T extends { number: number; state: string }>(
  rows: T[],
  query: string,
  variables: Record<string, unknown>,
) {
  const touched = rows.findIndex((r) => r.number === updatedMidRead);
  if (variables.after && touched >= 0) {
    rows.unshift(...rows.splice(touched, 1));
    updatedMidRead = null;
  }
  const states = /states: \[([A-Z,]+)\]/.exec(query)![1].split(',');
  const first = Number(variables.first);
  if (first > 100) throw new Error('first must be at most 100');
  const matching = rows.filter((r) => states.includes(r.state));
  const start = variables.after ? Number(variables.after) : 0;
  return {
    totalCount: matching.length,
    nodes: matching.slice(start, start + first),
    pageInfo: { hasNextPage: start + first < matching.length, endCursor: String(start + first) },
  };
}

const actor = { login: 'someone', avatarUrl: 'https://avatars/someone' };
const stamp = '2026-12-01T00:00:00Z';

function issueNode(n: { number: number; state: string }) {
  return {
    ...n,
    title: `Issue ${n.number}`,
    stateReason: null,
    url: `https://github.com/acme/app/issues/${n.number}`,
    createdAt: stamp,
    updatedAt: stamp,
    author: actor,
  };
}

ghGraphql.mockImplementation(async (query, variables = {}) => {
  if (query === MERGE_QUEUE_SCHEMA_QUERY) {
    return { pullRequest: { fields: [{ name: 'number' }] }, timelineItem: { enumValues: [] } } as never;
  }
  if (query === ISSUE_DETAIL_QUERY) {
    const found = issues.find((i) => i.number === variables.number);
    return {
      viewer: actor,
      repository: { issue: found ? { ...issueNode(found), body: 'It broke.', timelineItems: { nodes: [] } } : null },
    } as never;
  }
  if (query.includes('pullRequests(')) {
    const connection = page(pulls, query, variables);
    return {
      ...(variables.firstPage && { viewer: { login: 'me' }, reviewRequested: { nodes: [] } }),
      repository: {
        pullRequests: {
          ...connection,
          nodes: connection.nodes.map((p) => ({
            ...p,
            title: `PR ${p.number}`,
            isDraft: false,
            url: `https://github.com/acme/app/pull/${p.number}`,
            createdAt: stamp,
            updatedAt: stamp,
            additions: 1,
            deletions: 0,
            changedFiles: 1,
            reviewDecision: null,
            headRefName: `branch-${p.number}`,
            baseRefName: 'main',
            author: actor,
            comments: { totalCount: 0 },
            labels: { nodes: [] },
            commits: { nodes: [] },
          })),
        },
      },
    } as never;
  }
  if (query.includes('issues(')) {
    const connection = page(issues, query, variables);
    return { repository: { issues: { ...connection, nodes: connection.nodes.map(issueNode) } } } as never;
  }
  throw new Error(`unexpected query ${query}`);
});

let tmpDir: string;
let repoDir: string;

async function ouijit(...args: string[]): Promise<{ json: unknown; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((data) => (out.push(String(data)), true));
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((data) => (err.push(String(data)), true));
  const program = new Command();
  program.exitOverride();
  registerPrCommands(program, () => requireProject());
  registerIssueCommands(program, () => requireProject());
  try {
    await program.parseAsync(args, { from: 'user' });
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
  return { json: JSON.parse(out.join('')), stderr: err.join('') };
}

const fakeWindow = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow;

beforeEach(async () => {
  _resetCacheForTesting();
  revokeAllTokens();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-github-lists-'));
  repoDir = path.join(tmpDir, 'project');
  await fs.mkdir(repoDir);
  execSync('git init -q && git remote add origin git@github.com:acme/app.git', { cwd: repoDir });
  await setGlobalSetting(experimentalStorageKey(repoDir), JSON.stringify({ github: true }));
  sessions.splice(0, sessions.length, {
    ptyId: 'pty-agent',
    projectPath: repoDir,
    command: 'zsh',
    label: 'Agent',
    sandbox: { provider: 'nono', settings: repoDir },
  });
  await startHookServer(fakeWindow);
  vi.stubEnv('OUIJIT_API_URL', `http://127.0.0.1:${getApiPort()}`);
  vi.stubEnv('OUIJIT_API_TOKEN', issueToken('pty-agent', 'sandbox'));
  vi.stubEnv('OUIJIT_SESSION_ID', 'pty-agent');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await stopHookServer();
  await fs.rm(tmpDir, { recursive: true, force: true });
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

describe('reading pull requests and issues from a sandbox at View access', () => {
  test('pr list says when it stopped short, and --state and --limit reach the rest', async () => {
    const open = await ouijit('pr', 'list');
    const openInbox = open.json as Inbox;
    expect(openInbox).toMatchObject({ total: 40, truncated: false, next: null, needsReview: [], mine: [] });
    expect(openInbox.others).toHaveLength(40);
    expect(open.stderr).toBe('');

    const closed = await ouijit('pr', 'list', '--state', 'closed');
    expect(closed.json).toMatchObject({ total: 80, truncated: true });
    expect((closed.json as Inbox).others).toHaveLength(50);
    expect(closed.stderr).toBe('Showing 50 of 80; raise --limit (up to 1000), or re-run, for the rest.\n');

    updatedMidRead = 10;
    const all = (await ouijit('pr', 'list', '--state', 'all', '--limit', '1000')).json as Inbox;
    expect(all).toMatchObject({ total: 120, truncated: false });
    expect(new Set(all.others.map((p) => p.number)).size).toBe(120);
    expect(all.others).toHaveLength(120);

    updatedMidRead = 110;
    const raced = await ouijit('pr', 'list', '--state', 'all', '--limit', '1000');
    expect(raced.json).toMatchObject({ total: 120, truncated: true });
    expect((raced.json as Inbox).others).toHaveLength(119);
    expect(raced.stderr).toBe('Showing 119 of 120; raise --limit (up to 1000), or re-run, for the rest.\n');
    pulls.sort((a, b) => a.number - b.number);

    const merged = (await ouijit('pr', 'list', '--state', 'merged', '--limit', '5')).json as Inbox;
    expect(merged.others.map((p) => p.number)).toEqual([3, 6, 9, 12, 15]);

    await expect(ouijit('pr', 'list', '--state', 'draft')).rejects.toThrow(
      /--state must be one of open, closed, merged, all/,
    );
    await expect(ouijit('pr', 'list', '--limit', '0')).rejects.toThrow(/--limit must be between 1 and 1000/);
    await expect(ouijit('pr', 'list', '--limit', '5abc')).rejects.toThrow(/--limit must be between 1 and 1000/);
  });

  test('issue list pages by state up to --limit, and issue view reads one', async () => {
    const open = await ouijit('issue', 'list');
    expect(open.json).toMatchObject({ total: 30, truncated: false });
    expect((open.json as IssueList).issues.every((i) => i.state === 'open')).toBe(true);

    const all = await ouijit('issue', 'list', '--state', 'all', '--limit', '40');
    expect(all.json).toMatchObject({ total: 45, truncated: true });
    expect((all.json as IssueList).issues).toHaveLength(40);
    expect(all.stderr).toBe('Showing 40 of 45; raise --limit (up to 1000), or re-run, for the rest.\n');

    const closed = (await ouijit('issue', 'list', '--state', 'closed')).json as IssueList;
    expect(closed.issues.map((i) => i.number)).toEqual(issues.filter((i) => i.state === 'CLOSED').map((i) => i.number));

    expect((await ouijit('issue', 'view', '2')).json).toMatchObject({ number: 2, title: 'Issue 2', body: 'It broke.' });
    await expect(ouijit('issue', 'view', '999')).rejects.toThrow(/Issue #999 not found/);

    await setGlobalSetting(experimentalStorageKey(repoDir), JSON.stringify({ github: false }));
    await expect(ouijit('issue', 'list')).rejects.toThrow(/GitHub/);
    await expect(ouijit('issue', 'view', '2')).rejects.toThrow(/GitHub/);
  });
});
