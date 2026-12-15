/**
 * What an agent finds when it looks for pull requests and issues through the
 * CLI, from a sandbox at the default View access.
 *
 * GitHub is replayed from a cassette of real responses from ouijit/ouijit, so
 * the search syntax the routes build is checked against what GitHub answered
 * to it. Re-record after changing a document or a filter with
 * `RECORD_GITHUB=1 GH_TOKEN=$(gh auth token) npx vitest run --project integration trackerReads`;
 * the token goes by env because tests run under a fresh HOME. It only reads.
 */

import { describe, test, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { Command } from 'commander';
import type { BrowserWindow } from 'electron';

import { registerPrCommands } from '../../cli/commands/pr';
import { registerIssueCommands } from '../../cli/commands/issue';
import { registerLinearCommands } from '../../cli/commands/linear';
import { requireProject } from '../../cli/detect';
import { startHookServer, stopHookServer } from '../../hookServer';
import { getApiPort } from '../../apiPort';
import { issueToken, revokeAllTokens } from '../../apiAuth';
import { createTask, setGlobalSetting, _resetCacheForTesting } from '../../db';
import { experimentalStorageKey } from '../../experimentalFlags';
import { invalidateRepoIdentity } from '../../github/repoIdentity';
import { invalidateCredentialCache } from '../../linear/credentials';
import { invalidateScopeOptions, setCredential, setScope } from '../../linear/service';
import { issuesResponse, scopeOptionsResponse, searchResponse, viewerResponse } from './linearResponses';
import type { ActiveSession } from '../../types';

interface Exchange {
  query: string;
  variables: Record<string, unknown>;
  response: unknown;
}

const CASSETTE = path.join(__dirname, 'cassettes', 'github-tracker-reads.json');
const RECORDING = process.env['RECORD_GITHUB'] === '1';

const { sessions, cassette, asked } = vi.hoisted(() => ({
  sessions: [] as ActiveSession[],
  cassette: { exchanges: [] as Exchange[] },
  asked: [] as Array<Record<string, unknown>>,
}));

const queryId = (query: string) => createHash('sha256').update(query).digest('hex').slice(0, 16);

vi.mock('../../ptyManager', () => ({
  getActiveSessions: () => sessions,
  isPtyActive: (ptyId: string) => sessions.some((s) => s.ptyId === ptyId),
  callerTerminal: (ptyId: string) => ptyId,
  getPtySpawnContext: (ptyId: string) => {
    const s = sessions.find((x) => x.ptyId === ptyId);
    return s
      ? { projectPath: s.projectPath, taskId: s.taskId, worktreePath: s.worktreePath, sandbox: s.sandbox }
      : null;
  },
  getPtyTaskContext: (ptyId: string) => {
    const s = sessions.find((x) => x.ptyId === ptyId);
    return s?.taskId != null ? { projectPath: s.projectPath, taskId: s.taskId } : null;
  },
}));
vi.mock('../../healthCheck', () => ({
  getCachedHealth: () => ({ gh: true, ghVersionOk: true }),
  currentHealth: async () => ({ gh: true, ghVersionOk: true }),
}));
vi.mock('../../github/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../github/client')>();
  const ghGraphql: typeof real.ghGraphql = async (query, variables = {}, options) => {
    asked.push(variables);
    const id = queryId(query);
    const key = JSON.stringify(variables);
    const hit = cassette.exchanges.find((e) => e.query === id && JSON.stringify(e.variables) === key);
    if (hit) return hit.response as never;
    if (!RECORDING) throw new Error(`No recorded GitHub response for ${key}; re-record with RECORD_GITHUB=1`);
    const response = await real.ghGraphql(query, variables, options);
    cassette.exchanges.push({ query: id, variables, response });
    return response as never;
  };
  return { ...real, ghGraphql, probeGhAuth: async () => true };
});

if (RECORDING) vi.setConfig({ testTimeout: 60_000 });

cassette.exchanges = !RECORDING && fs.existsSync(CASSETTE) ? JSON.parse(fs.readFileSync(CASSETTE, 'utf8')) : [];

afterAll(() => {
  if (RECORDING) fs.writeFileSync(CASSETTE, JSON.stringify(cassette.exchanges, null, 2) + '\n');
});

const fakeWindow = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow;

let tmpDir: string;
let repoDir: string;

async function ouijit(...args: string[]): Promise<{ json: any; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((data) => out.push(String(data)) > 0);
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((data) => err.push(String(data)) > 0);
  const program = new Command();
  program.exitOverride();
  const project = () => requireProject();
  registerPrCommands(program, project);
  registerIssueCommands(program, project);
  registerLinearCommands(program, project);
  try {
    await program.parseAsync(args, { from: 'user' });
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
  return { json: JSON.parse(out.join('')), stderr: err.join('') };
}

beforeEach(async () => {
  _resetCacheForTesting();
  revokeAllTokens();
  invalidateCredentialCache();
  invalidateScopeOptions();
  asked.length = 0;
  tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ouijit-tracker-reads-'));
  repoDir = path.join(tmpDir, 'project');
  await fsp.mkdir(repoDir);
  execSync('git init -q && git remote add origin https://github.com/ouijit/ouijit.git', { cwd: repoDir });
  invalidateRepoIdentity(repoDir);
  await setGlobalSetting(experimentalStorageKey(repoDir), JSON.stringify({ github: true, linear: true }));

  sessions.splice(0, sessions.length, {
    ptyId: 'pty-agent',
    projectPath: repoDir,
    command: 'claude',
    label: 'Agent',
    sandbox: { provider: 'nono', settings: repoDir },
  });
  vi.stubEnv('OUIJIT_API_TOKEN', issueToken('pty-agent', 'sandbox'));
  vi.stubEnv('OUIJIT_SESSION_ID', 'pty-agent');

  await startHookServer(fakeWindow);
  vi.stubEnv('OUIJIT_API_URL', `http://127.0.0.1:${getApiPort()}`);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await stopHookServer();
  await fsp.rm(tmpDir, { recursive: true, force: true });
});

describe('finding pull requests and issues from a sandbox', () => {
  test("pull requests by gh's filters, paged past the first page, cut to the limit and said so when capped", async () => {
    await createTask(repoDir, 1, 'Shell startup', { githubPrNumber: 365 });

    const openQuery = 'repo:ouijit/ouijit is:pr is:open sort:updated-desc';
    const open = await ouijit('pr', 'list');
    expect(asked.at(-1)).toMatchObject({ search: openQuery, first: 30 });
    expect(open.json.pullRequests.length).toBeGreaterThan(0);
    expect(open.json.pullRequests.every((pr: { state: string }) => pr.state === 'open')).toBe(true);
    expect(open.json).toMatchObject({ truncated: false, total: open.json.pullRequests.length });
    expect(open.json.pullRequests[0]).not.toHaveProperty('reviewRequested');
    expect(open.stderr).toBe('');

    const merged = await ouijit('pr', 'list', '-s', 'merged', '-A', 'sbysb', '-L', '3');
    expect(merged.json.pullRequests).toHaveLength(3);
    expect(merged.json.pullRequests.every((pr: { state: string; author: string }) => pr.state === 'merged')).toBe(true);
    expect(merged.json.pullRequests.every((pr: { author: string }) => pr.author === 'sbysb')).toBe(true);
    expect(merged.json.truncated).toBe(true);
    expect(merged.json.total).toBeGreaterThan(3);
    expect(merged.stderr).toContain(`showing 3 of ${merged.json.total} matches. Raise --limit`);

    asked.length = 0;
    const many = await ouijit('pr', 'list', '--state', 'all', '--limit', '60');
    expect(asked.map(({ first, after }) => ({ first, paged: after != null }))).toEqual([
      { first: 50, paged: false },
      { first: 10, paged: true },
    ]);
    expect(many.json.pullRequests).toHaveLength(60);
    expect(new Set(many.json.pullRequests.map((pr: { number: number }) => pr.number)).size).toBe(60);
    expect(many.json.truncated).toBe(true);

    const linked = await ouijit('pr', 'search', '365', '--limit', '1');
    expect(linked.json.pullRequests).toEqual([
      expect.objectContaining({ number: 365, state: 'merged', taskNumber: 1, draftCount: 0 }),
    ]);

    await expect(ouijit('pr', 'search', 'fix OR is:private')).rejects.toThrow(/leave out OR/);
    // Should search text get past that, a hit from another repository fails the search rather than show its
    // count. The open list's recorded answer stands in, with one hit moved, rather than recording the user's
    // other repositories.
    const recorded = cassette.exchanges.find((e) => e.variables.search === openQuery)!;
    const escaped = structuredClone(recorded);
    escaped.variables = { ...recorded.variables, search: openQuery.replace(' sort:', ' escaped sort:') };
    const [moved] = (escaped.response as { search: { nodes: Array<{ repository: object }> } }).search.nodes;
    moved.repository = { nameWithOwner: 'acme/secret' };
    cassette.exchanges.unshift(escaped);
    await expect(ouijit('pr', 'search', 'escaped', '--state', 'open')).rejects.toThrow(
      /reached outside ouijit\/ouijit/,
    );
    cassette.exchanges.shift();

    await expect(ouijit('pr', 'search', 'repo:acme/secret')).rejects.toThrow(/stays in this project's repository/);
    await expect(ouijit('pr', 'list', '--author', 'sbysb is:closed')).rejects.toThrow(/is not a GitHub login/);
    await expect(ouijit('pr', 'list', '-H', 'a" OR "b')).rejects.toThrow(/is not a branch name/);
    await expect(ouijit('pr', 'list', '-l', 'x\\', '-l', ' OR repo:acme/secret')).rejects.toThrow(/cannot contain/);
    await expect(ouijit('pr', 'list', '--state', 'draft')).rejects.toThrow(/--state must be one of/);
    await expect(ouijit('pr', 'list', '--limit', '1001')).rejects.toThrow(/between 1 and 1000/);
  });

  test('GitHub issues are listed, searched across every state, and read one at a time', async () => {
    const found = await ouijit('issue', 'search', 'sandbox');
    expect(asked.at(-1)).toMatchObject({ search: 'repo:ouijit/ouijit is:issue sandbox sort:updated-desc' });
    expect(found.json.issues.some((issue: { state: string }) => issue.state === 'closed')).toBe(true);

    const closed = await ouijit('issue', 'list', '-s', 'closed', '-L', '2');
    expect(closed.json.issues).toHaveLength(2);
    expect(closed.json.issues.every((issue: { state: string }) => issue.state === 'closed')).toBe(true);
    expect(closed.json.truncated).toBe(true);
    expect(closed.stderr).toContain('showing 2 of');

    const mine = await ouijit('issue', 'list', '-a', '@me', '-l', 'good first issue', '-l', 'bug', '-S', 'crash');
    expect(asked.at(-1)).toMatchObject({
      search:
        'repo:ouijit/ouijit is:issue is:open assignee:@me label:"good first issue" label:"bug" crash sort:updated-desc',
    });
    expect(mine.json).toMatchObject({ truncated: false });

    const { number } = found.json.issues.find((issue: { state: string }) => issue.state === 'closed');
    const issue = await ouijit('issue', 'view', String(number));
    expect(issue.json).toMatchObject({ number, state: 'closed' });
    expect(typeof issue.json.body).toBe('string');
    expect(Array.isArray(issue.json.timeline)).toBe(true);
  });

  test('Linear search reaches past the panel, says when it is capped, and says what to do before a scope is set', async () => {
    const replies: Array<{ match: string; body: unknown }> = [
      { match: 'organization', body: viewerResponse() },
      { match: 'issueLabels', body: scopeOptionsResponse() },
      { match: 'triage: issues', body: issuesResponse({ startedNext: 'cursor-2' }) },
      { match: 'searchIssues', body: searchResponse({ totalCount: 12, next: 'cursor-9' }) },
    ];
    const linearAsked: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const sent = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
        linearAsked.push(sent.variables);
        const hit = replies.find((r) => sent.query.includes(r.match));
        if (!hit) throw new Error(`No recorded Linear response for: ${sent.query.slice(0, 60)}`);
        return new Response(JSON.stringify(hit.body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );
    await setCredential('lin_api_test');
    await expect(ouijit('linear', 'search', 'onboarding')).rejects.toThrow(/Choose one in its Issues panel/);
    await expect(ouijit('linear', 'list')).rejects.toThrow(/Choose one in its Issues panel/);

    await setScope(repoDir, { kind: 'team', teamId: 'team-eng', name: 'Engineering' });
    const found = await ouijit('linear', 'search', 'onboarding', '-L', '1');
    expect(linearAsked.at(-1)).toMatchObject({ term: 'onboarding', first: 1 });
    expect(found.json).toMatchObject({ total: 12, truncated: true });
    expect(found.json.issues.map((i: { identifier: string }) => i.identifier)).toEqual(['ENG-5']);
    expect(found.stderr).toContain('showing 1 of 12 matches');

    const groups = await ouijit('linear', 'list');
    expect(groups.stderr).toContain('started hold more issues than shown');
    expect(groups.stderr).toContain('ouijit linear search');
  });
});
