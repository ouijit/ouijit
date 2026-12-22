/**
 * The GitHub feature's main-process entry points.
 *
 * IPC handlers and the REST router both call in here rather than
 * touching `api.ts` / `prDiff.ts` directly, so availability gating, error
 * shaping, and the task-link side effects happen in exactly one place.
 *
 * Every `gh` call runs on the host from the main process, and the REST routes
 * into it are host scope only, so a sandboxed session cannot drive `gh` through
 * Ouijit. Nothing filters the environment a sandboxed shell inherits, though,
 * so a `GITHUB_TOKEN` or Linear key the user exports is readable inside one.
 */

import { randomUUID } from 'node:crypto';
import { getCachedHealth, refreshHealth, currentHealth } from '../healthCheck';
import {
  getTaskByNumber,
  getProjectTasks,
  setTaskGithubPr,
  claimTaskGithubPr,
  setTaskGithubIssue,
  getReviewDraft,
  getReviewDrafts,
  saveReviewDraft,
  reanchorReviewDraft,
  deleteReviewDraft,
  getReviewDraftCounts,
  getGlobalSetting,
  createTask,
  getNextTaskNumber,
  type ReviewDraftRow,
  type TaskMetadata,
} from '../db';
import { experimentalStorageKey, parseExperimentalFlags } from '../experimentalFlags';
import { pushBranch } from '../git';
import { getLogger } from '../logger';
import { getRepoIdentity, invalidateRepoIdentity } from './repoIdentity';
import { repoSlug } from './types';
import { postLens, writeLens } from '../lens/writeLens';
import { readLens, clearLens, type StoredLens } from '../lens/readLens';
import type { DiffSubject } from '../lens/subject';
import { prSubjectKey } from '../lens/subjectKeys';
import type { LensFile, LensSubject } from '../lens/lensPrompt';
import { GithubError, MIN_GH_VERSION, probeGh, probeGhAuth } from './client';
import { reviewSubmitProblem } from './reviewRules';
import { chainOf, pullRequestOf } from './prChain';
import { describeError } from '../utils/describeError';
import {
  fetchInbox,
  searchPullRequests as searchPullRequestsApi,
  searchIssues as searchIssuesApi,
  fetchPullRequest,
  fetchPullRequestFreshness,
  fetchPullRequestFiles,
  fetchIssues,
  fetchIssuesByState,
  fetchIssue,
  fetchUserRepos,
  fetchRepo,
  findPullRequestForBranch,
  fetchOpenPullRequestBranches,
  fetchPullRequestsByNumberOrBranch,
  submitReview,
  replyToReviewComment,
  addIssueComment,
  deleteComment as deleteCommentApi,
  setThreadResolved,
  createPullRequest,
  mergePullRequest,
  closePullRequest,
  leaveMergeQueue,
  type DraftReviewComment,
} from './api';
import { getPrFileDiff, getPrFileVersions, getPrDiffFiles, createPrHeadBranch, prunePrRefs } from './prDiff';
import { parseLensGroups, type LensGroup } from '../lens/lens';
import type {
  PrHead,
  GithubAvailability,
  PullRequestDetail,
  PullRequestFreshness,
  PullRequestFile,
  GithubIssueList,
  GithubIssueListGroup,
  GithubIssueRow,
  PullRequestSummary,
  IssueDetail,
  CommentKind,
  ReviewDraft,
  ReviewEvent,
  MergeOptions,
  RepoIdentity,
  InboxResult,
  PullRequestFilesResult,
  SaveDraftInput,
  SubmitReviewResult,
  TaskFromGithubResult,
  PromoteToTaskResult,
  PrFileVersions,
  UserReposResult,
  ResolvedRepo,
} from './types';
import type { FileDiff, ChangedFile } from '../types';
import { locateInHunks } from '../snippetAnchor';
import { linesOnSide } from '../diffAnchor';

const ghLog = getLogger().scope('github:service');

// ── Availability ─────────────────────────────────────────────────────

export async function isGithubEnabled(projectPath: string): Promise<boolean> {
  const raw = await getGlobalSetting(experimentalStorageKey(projectPath));
  return parseExperimentalFlags(raw).github;
}

/**
 * `gh auth status` is a network call, so it is not part of the startup health
 * probe. It runs here instead, the first time anything asks whether the panel
 * can open, and is then cached for the life of the process like the rest of
 * availability. A recheck re-probes so the `gh auth login` the message asks for
 * takes effect without a restart.
 */
let ghAuth: Promise<boolean> | null = null;

function isGhAuthenticated(recheck: boolean): Promise<boolean> {
  if (recheck || !ghAuth) ghAuth = probeGhAuth();
  return ghAuth;
}

export async function getAvailability(projectPath: string, recheck = false): Promise<GithubAvailability> {
  if (!(await isGithubEnabled(projectPath))) {
    return { available: false, reason: 'flag-off' };
  }

  // A recheck re-probes everything that is otherwise cached for the life of the
  // process. Negative results are cached too, so without one a project opened
  // before `git remote add origin` reads "no remote" until the app restarts,
  // and a gh installed after launch stays missing.
  if (recheck) invalidateRepoIdentity(projectPath);
  const health = recheck ? await refreshHealth() : await currentHealth();

  if (!health.gh) {
    return {
      available: false,
      reason: 'gh-missing',
      message: 'The GitHub CLI is not installed. Install it from cli.github.com, then reopen this panel.',
    };
  }
  if (!health.ghVersionOk) {
    return {
      available: false,
      reason: 'gh-too-old',
      message: `The GitHub CLI is ${health.ghVersion ?? 'an unknown version'}; this needs ${MIN_GH_VERSION} or newer.`,
    };
  }
  if (!(await isGhAuthenticated(recheck))) {
    return {
      available: false,
      reason: 'gh-unauthenticated',
      message: 'The GitHub CLI is not signed in. Run `gh auth login` in a terminal, then refresh.',
    };
  }

  const identity = await getRepoIdentity(projectPath);
  if (!identity) {
    return {
      available: false,
      reason: 'no-remote',
      message: 'This project has no `origin` remote pointing at a GitHub repository.',
    };
  }

  return { available: true, identity };
}

let userRepos: Promise<UserReposResult> | null = null;

/**
 * The repos the import dialog offers. Deliberately outside `getAvailability`:
 * that gate is per-project, and importing is what happens before there is a
 * project to hold a flag or a remote.
 *
 * Kept for the life of the process, except a result reporting a fixable
 * problem — so reopening the dialog is enough to see `gh auth login` land.
 */
export function listUserRepos(): Promise<UserReposResult> {
  if (!userRepos) {
    userRepos = loadUserRepos().then((result) => {
      if (result.message) userRepos = null;
      return result;
    });
  }
  return userRepos;
}

async function loadUserRepos(): Promise<UserReposResult> {
  // A cached negative is re-probed rather than trusted, since the message
  // below tells the user to go install it.
  const gh = getCachedHealth()?.gh || (await probeGh()).installed;
  if (!gh) {
    return { repos: [], message: 'Install the GitHub CLI from cli.github.com to browse your repositories.' };
  }
  if (!(await isGhAuthenticated(true))) {
    return { repos: [], message: 'Run `gh auth login` in a terminal to browse your repositories.' };
  }
  try {
    return { repos: await fetchUserRepos() };
  } catch (error) {
    ghLog.warn('user repo list failed', { error: describeError(error) });
    return { repos: [], message: describeError(error) };
  }
}

/**
 * Whether a repo the import dialog is about to clone exists.
 *
 * Every failure that is not a definite 404 answers `unknown` rather than
 * `not-found`: this gates the clone button, and a rate limit or a dropped
 * connection must not stand between the user and a repo that is really there.
 */
export async function resolveRepo(identity: RepoIdentity): Promise<ResolvedRepo> {
  const health = await currentHealth();
  if (!health.gh || !(await isGhAuthenticated(false))) return { status: 'unknown' };

  try {
    return { status: 'found', repo: await fetchRepo(identity) };
  } catch (error) {
    if (error instanceof GithubError && error.kind === 'not-found') return { status: 'not-found' };
    ghLog.warn('repo resolve failed', { repo: repoSlug(identity), error: describeError(error) });
    return { status: 'unknown' };
  }
}

/**
 * Resolve a project to its repo, throwing the availability message when the
 * feature is not usable. Every read and write path funnels through this so a
 * disabled flag or a missing `gh` can never reach a `gh` invocation.
 */
async function requireIdentity(projectPath: string): Promise<RepoIdentity> {
  const availability = await getAvailability(projectPath);
  if (!availability.available || !availability.identity) {
    throw new GithubError(
      availability.reason === 'gh-unauthenticated' ? 'unauthorized' : 'unknown',
      availability.message ?? 'GitHub is not available for this project',
    );
  }
  return availability.identity;
}

async function identityIfAvailable(projectPath: string): Promise<RepoIdentity | null> {
  const availability = await getAvailability(projectPath);
  return availability.available ? (availability.identity ?? null) : null;
}

// ── Reads ────────────────────────────────────────────────────────────

/** With `after`, the pull requests following that cursor. */
export async function getInbox(
  projectPath: string,
  after?: string,
  list?: Parameters<typeof fetchInbox>[2],
): Promise<InboxResult> {
  const identity = await requireIdentity(projectPath);
  const [inbox, draftCounts, tasks] = await Promise.all([
    fetchInbox(identity, after, list),
    getReviewDraftCounts(projectPath),
    getProjectTasks(projectPath),
  ]);

  const linkedTasks: Record<number, number> = {};
  for (const task of tasks) {
    if (task.githubPrNumber != null) linkedTasks[task.githubPrNumber] = task.taskNumber;
  }

  return { ...inbox, draftCounts, linkedTasks };
}

/** How many steps past what is known one call follows a task's stack; deeper than any real stack. */
const CHAIN_ROUNDS = 8;

/**
 * What `listed` lacks of the pull requests of a project's tasks in flight and the stacks they sit in, however old
 * they are: each task's linked one, or with no link its branch's, and every stack followed to both its ends, a
 * query a step. `kept` is what the last call found, where a stack's walk starts from.
 */
export async function getTaskPullRequestsBeyond(
  projectPath: string,
  listed: PullRequestSummary[],
  kept: PullRequestSummary[],
  trunk?: string,
): Promise<PullRequestSummary[]> {
  const listedNumbers = new Set(listed.map((pr) => pr.number));
  const inFlight = (await getProjectTasks(projectPath)).filter(
    (task) => task.status === 'in_progress' || task.status === 'in_review',
  );
  const identity = await requireIdentity(projectPath);
  const found = new Map<number, PullRequestSummary>();
  const asked = { numbers: new Set<number>(), heads: new Set<string>(), bases: new Set<string>() };
  // Kept ones are asked for afresh, so a base retargeted since is read as it is now.
  let pool = [...listed, ...kept.filter((pr) => !listedNumbers.has(pr.number))];
  for (let round = 0; round < CHAIN_ROUNDS; round++) {
    const ask = { numbers: new Set<number>(), heads: new Set<string>(), bases: new Set<string>() };
    const number = (n: number) => !listedNumbers.has(n) && !asked.numbers.has(n) && ask.numbers.add(n);
    const head = (h: string) =>
      !asked.heads.has(h) && !pool.some((pr) => pr.state === 'open' && pr.headRefName === h) && ask.heads.add(h);
    const base = (b: string) => b !== trunk && !asked.bases.has(b) && ask.bases.add(b);
    for (const task of inFlight) {
      const own = pullRequestOf({ pr: task.githubPrNumber ?? null, branch: task.branch ?? null }, pool);
      if (!own) {
        if (task.githubPrNumber) number(task.githubPrNumber);
        else if (task.branch) head(task.branch);
        if (task.branch) base(task.branch);
        if (task.mergeTarget && task.mergeTarget !== trunk) head(task.mergeTarget);
        continue;
      }
      for (const pr of chainOf(own, pool, trunk)) {
        number(pr.number);
        if (pr.state !== 'open' || pr.fromFork) continue;
        base(pr.headRefName);
        if (pr.baseRefName !== trunk) head(pr.baseRefName);
      }
    }
    if (!ask.numbers.size && !ask.heads.size && !ask.bases.size) break;
    for (const n of ask.numbers) asked.numbers.add(n);
    for (const h of ask.heads) asked.heads.add(h);
    for (const b of ask.bases) asked.bases.add(b);
    const fresh = await fetchPullRequestsByNumberOrBranch(identity, {
      numbers: [...ask.numbers],
      heads: [...ask.heads],
      bases: [...ask.bases],
    });
    for (const pr of fresh) if (!listedNumbers.has(pr.number)) found.set(pr.number, pr);
    pool = [
      ...listed,
      ...found.values(),
      ...kept.filter((pr) => !listedNumbers.has(pr.number) && !found.has(pr.number)),
    ];
  }
  return [...found.values()];
}

export async function getPullRequest(projectPath: string, number: number): Promise<PullRequestDetail> {
  const identity = await requireIdentity(projectPath);
  return fetchPullRequest(identity, number);
}

/**
 * What GitHub has now, for the caller to compare against what is on screen.
 * Main does not know what that is, so the comparison is not made here.
 */
export async function getPullRequestFreshness(projectPath: string, number: number): Promise<PullRequestFreshness> {
  const identity = await requireIdentity(projectPath);
  return fetchPullRequestFreshness(identity, number);
}

/**
 * The changed-file list. GitHub's list is preferred because its rename
 * detection is authoritative, but a failure there falls back to git rather
 * than leaving the view empty — the bytes come from git either way.
 */
export async function getPullRequestFiles(
  projectPath: string,
  number: number,
  baseSha: string,
  headSha: string,
): Promise<PullRequestFilesResult> {
  const identity = await requireIdentity(projectPath);
  try {
    return { files: await fetchPullRequestFiles(identity, number), fromGit: false };
  } catch (error) {
    ghLog.warn('API file list failed, falling back to git', { number, error: describeError(error) });
    const result = await getPrDiffFiles(projectPath, number, baseSha, headSha);
    if (!result.success || !result.files) {
      return { files: [], fromGit: true, error: result.error };
    }
    return { files: result.files.map(fromChangedFile), fromGit: true };
  }
}

function fromChangedFile(file: ChangedFile): PullRequestFile {
  return {
    path: file.path,
    status: file.status === '?' ? 'A' : file.status,
    ...(file.oldPath ? { oldPath: file.oldPath } : {}),
    additions: file.additions,
    deletions: file.deletions,
  };
}

/** One file's hunks, read from the local object database. */
export async function getPullRequestFileDiff(
  projectPath: string,
  number: number,
  baseSha: string,
  headSha: string,
  filePath: string,
  contextLines?: number,
  oldPath?: string,
): Promise<FileDiff | null> {
  return getPrFileDiff(projectPath, number, baseSha, headSha, filePath, contextLines, oldPath);
}

export async function getPullRequestFileVersions(
  projectPath: string,
  number: number,
  baseSha: string,
  headSha: string,
  filePath: string,
  oldPath?: string,
): Promise<PrFileVersions> {
  return getPrFileVersions(projectPath, number, baseSha, headSha, filePath, oldPath);
}

export async function getIssues(
  projectPath: string,
  page?: { group: GithubIssueListGroup; after: string },
): Promise<GithubIssueList> {
  const identity = await requireIdentity(projectPath);
  return fetchIssues(identity, page);
}

export async function listIssues(projectPath: string, states: readonly string[], limit: number) {
  return fetchIssuesByState(await requireIdentity(projectPath), states, limit);
}

export async function searchPullRequests(projectPath: string, query: string): Promise<PullRequestSummary[]> {
  return searchPullRequestsApi(await requireIdentity(projectPath), query);
}

export async function searchIssues(projectPath: string, query: string): Promise<GithubIssueRow[]> {
  return searchIssuesApi(await requireIdentity(projectPath), query);
}

/** One issue and its thread, fetched by number rather than found in the list. */
export async function getIssue(projectPath: string, number: number): Promise<IssueDetail> {
  const identity = await requireIdentity(projectPath);
  return fetchIssue(identity, number);
}

// ── Task linking ─────────────────────────────────────────────────────

/**
 * Attach a PR to a task. Relinking prunes the refs fetched for the previous one,
 * so a long-lived project doesn't accumulate a set per PR ever reviewed.
 */
export async function linkTaskToPr(
  projectPath: string,
  taskNumber: number,
  prNumber: number,
): Promise<{ success: boolean; error?: string }> {
  const previous = (await getTaskByNumber(projectPath, taskNumber))?.githubPrNumber;
  const result = await setTaskGithubPr(projectPath, taskNumber, prNumber);
  if (result.success && previous != null && previous !== prNumber) {
    await prunePrRefs(projectPath, previous);
  }
  return result;
}

export async function linkTaskToIssue(
  projectPath: string,
  taskNumber: number,
  issueNumber: number | null,
): Promise<{ success: boolean; error?: string }> {
  if (issueNumber == null) return setTaskGithubIssue(projectPath, taskNumber, null);
  try {
    await getIssue(projectPath, issueNumber);
  } catch (error) {
    return { success: false, error: describeIssueError(error, issueNumber) };
  }
  const claimed = await issueClaimedBy(projectPath, issueNumber, taskNumber);
  if (claimed != null) return { success: false, error: `Issue #${issueNumber} is already linked to task #${claimed}` };
  return setTaskGithubIssue(projectPath, taskNumber, issueNumber);
}

function describeIssueError(error: unknown, issueNumber: number): string {
  return error instanceof GithubError && error.kind === 'not-found'
    ? `Issue #${issueNumber} not found`
    : describeError(error);
}

async function issueClaimedBy(projectPath: string, issueNumber: number, except?: number): Promise<number | null> {
  const claimed = (await getProjectTasks(projectPath)).find(
    (task) => task.githubIssueNumber === issueNumber && task.taskNumber !== except,
  );
  return claimed?.taskNumber ?? null;
}

/**
 * Matches closed and merged pull requests too, which the project-wide sweep
 * never sees. Reports only a pull request it linked itself, so a task that
 * already had one costs the caller no refresh.
 */
export async function detectPullRequestForTask(
  projectPath: string,
  taskNumber: number,
): Promise<{ prNumber: number | null }> {
  const task = await getTaskByNumber(projectPath, taskNumber);
  if (!task?.branch || task.githubPrNumber != null) return { prNumber: null };

  const identity = await identityIfAvailable(projectPath);
  if (!identity) return { prNumber: null };

  const prNumber = await findPullRequestForBranch(identity, task.branch, projectPath);
  if (prNumber == null) return { prNumber: null };
  if (!(await claimTaskGithubPr(projectPath, taskNumber, prNumber))) return { prNumber: null };
  return { prNumber };
}

/**
 * A sweep is only done once `gh` has answered or timed out, so without a gate
 * repeat requests queue up and each takes a `gh` slot ahead of whatever the user
 * asked for. The floor has to stay under the interval any poller runs at, or it
 * refuses every other tick.
 */
const SWEEP_MIN_INTERVAL_MS = 20_000;
const sweepsInFlight = new Map<string, Promise<{ linked: number }>>();
const sweptAt = new Map<string, number>();

export function detectPullRequestsForProject(projectPath: string): Promise<{ linked: number }> {
  const inFlight = sweepsInFlight.get(projectPath);
  if (inFlight) return inFlight;
  const last = sweptAt.get(projectPath);
  if (last != null && Date.now() - last < SWEEP_MIN_INTERVAL_MS) return Promise.resolve({ linked: 0 });

  const sweep = sweepPullRequests(projectPath).finally(() => sweepsInFlight.delete(projectPath));
  sweepsInFlight.set(projectPath, sweep);
  sweptAt.set(projectPath, Date.now());
  return sweep;
}

async function sweepPullRequests(projectPath: string): Promise<{ linked: number }> {
  // Read first so a project with nothing unlinked returns before any subprocess.
  const tasks = await getProjectTasks(projectPath);
  const unlinkedByBranch = new Map<string, TaskMetadata>();
  for (const task of tasks) {
    if (task.githubPrNumber != null || !task.branch) continue;
    const claimant = unlinkedByBranch.get(task.branch);
    if (claimant == null || (claimant.status === 'done' && task.status !== 'done')) {
      unlinkedByBranch.set(task.branch, task);
    }
  }
  if (unlinkedByBranch.size === 0) return { linked: 0 };

  const identity = await identityIfAvailable(projectPath);
  if (!identity) return { linked: 0 };

  const openPrs = await fetchOpenPullRequestBranches(identity, projectPath);
  let linked = 0;
  for (const pr of openPrs) {
    const task = unlinkedByBranch.get(pr.headRefName);
    if (task == null) continue;
    if (await claimTaskGithubPr(projectPath, task.taskNumber, pr.number)) linked++;
  }
  return { linked };
}

// ── Review drafts ────────────────────────────────────────────────────

function toDraft(row: ReviewDraftRow, head?: string): ReviewDraft {
  return {
    id: row.id,
    projectPath: row.project_path,
    prNumber: row.pr_number,
    path: row.path,
    line: row.line,
    side: row.side,
    startLine: row.start_line ?? row.line,
    // A draft with no head recorded predates any of this being tracked, which
    // is not evidence that it cannot be placed.
    ...(head && row.head_sha && row.head_sha !== head ? { unplaceable: true } : {}),
    body: row.body,
    createdAt: row.created_at,
    origin: row.origin,
    ...(row.reply_to_thread_id ? { replyToThreadId: row.reply_to_thread_id } : {}),
    ...(row.reply_to_comment_id != null ? { replyToCommentId: row.reply_to_comment_id } : {}),
  };
}

/**
 * The drafts on a pull request, each followed into the diff at `head` first.
 *
 * Given no head — the CLI and REST callers, which have no diff on screen to
 * anchor against — the drafts are returned as they were stored.
 */
export async function listDrafts(projectPath: string, prNumber: number, head?: PrHead): Promise<ReviewDraft[]> {
  const rows = await getReviewDrafts(projectPath, prNumber);
  if (head) await reanchorDrafts(projectPath, prNumber, rows, head);
  return rows.map((row) => toDraft(row, head?.headSha));
}

/**
 * Moves drafts written against an earlier head onto the lines their code sits
 * at now. One that cannot be found keeps its old anchor and head, which is what
 * `toDraft` reads to mark it unplaceable; deleting it would discard writing
 * over a force-push that may yet be undone.
 */
async function reanchorDrafts(
  projectPath: string,
  prNumber: number,
  rows: ReviewDraftRow[],
  head: PrHead,
): Promise<void> {
  const diffs = new Map<string, FileDiff | null>();

  for (const row of rows) {
    if (row.head_sha === head.headSha || !row.snippet || row.reply_to_comment_id != null) continue;

    if (!diffs.has(row.path)) {
      diffs.set(
        row.path,
        await getPrFileDiff(projectPath, prNumber, head.baseSha, head.headSha, row.path).catch(
          (): FileDiff | null => null,
        ),
      );
    }

    const found = locateInHunks(linesOnSide(diffs.get(row.path), row.side), row.snippet, row.start_line ?? row.line);
    if (!found) continue;

    row.start_line = found.startLine;
    row.line = found.line;
    row.head_sha = head.headSha;
    await reanchorReviewDraft(row.id, found.startLine, found.line, head.headSha);
  }
}

export async function saveDraft(projectPath: string, input: SaveDraftInput): Promise<ReviewDraft> {
  const existing = input.id ? await getReviewDraft(input.id) : null;
  // The write below is an upsert on a globally unique id, so an id from another
  // project would be moved here rather than rejected. CLI and REST callers
  // supply the id, so it is checked.
  if (existing && (existing.project_path !== projectPath || existing.pr_number !== input.prNumber)) {
    throw new Error(`Draft ${input.id} belongs to another pull request`);
  }
  const row = await saveReviewDraft({
    id: input.id ?? randomUUID(),
    project_path: projectPath,
    pr_number: input.prNumber,
    path: input.path,
    line: input.line,
    side: input.side,
    start_line: input.startLine ?? input.line,
    snippet: input.snippet ?? null,
    head_sha: input.headSha ?? null,
    body: input.body,
    reply_to_thread_id: input.replyToThreadId ?? null,
    reply_to_comment_id: input.replyToCommentId ?? null,
    // Preserve the original timestamp on edit so drafts keep their write order.
    created_at: existing?.created_at ?? new Date().toISOString(),
    // An edit with no stated origin came from the renderer, and rewriting the
    // body makes that user the author.
    origin: input.origin ?? 'human',
  });
  return toDraft(row);
}

/** A draft's id is unique on its own, so the project it belongs to is not asked for. */
/** Discards a draft only from the project, and the pull request when one is named, that it belongs to. */
export async function discardDraft(
  projectPath: string,
  draftId: string,
  prNumber?: number,
): Promise<{ success: boolean }> {
  const draft = await getReviewDraft(draftId);
  if (!draft || draft.project_path !== projectPath || (prNumber !== undefined && draft.pr_number !== prNumber)) {
    return { success: false };
  }
  await deleteReviewDraft(draftId);
  return { success: true };
}

// ── Lenses ────────────────────────────────────────────────────────

class PullRequestSubject implements DiffSubject {
  readonly key: string;
  readonly emptyMessage = 'This pull request has no files to group';
  readonly whenStale = 'drop' as const;
  /** Resolved by `listFiles`, which every later step of a write runs after. */
  private detail: PullRequestDetail | null = null;

  constructor(
    readonly projectPath: string,
    private prNumber: number,
    /** The head the caller is looking at. Reads have one; writes fetch their own. */
    private headSha?: string,
  ) {
    this.key = prSubjectKey(prNumber);
  }

  async listFiles(): Promise<{ files: LensFile[]; error?: string }> {
    this.detail = await getPullRequest(this.projectPath, this.prNumber);
    if (!this.detail) return { files: [], error: 'Could not read the pull request' };

    return getPullRequestFiles(this.projectPath, this.prNumber, this.detail.baseSha, this.detail.headSha);
  }

  diffFor(file: LensFile): Promise<FileDiff | null> {
    const detail = this.require();
    return getPullRequestFileDiff(
      this.projectPath,
      this.prNumber,
      detail.baseSha,
      detail.headSha,
      file.path,
      undefined,
      file.oldPath,
    );
  }

  /**
   * A force-push moves the head, and the hunks the lens points at go with it. The
   * freshly fetched head wins, so a write pins to what it read rather than to
   * what the pane was showing.
   */
  pin(): Promise<string> {
    const headSha = this.detail?.headSha ?? this.headSha;
    if (!headSha) throw new Error('The pull request has not been read yet');
    return Promise.resolve(headSha);
  }

  describe(): LensSubject {
    const detail = this.require();
    return {
      lead: 'You are grouping the changes in a pull request so a reviewer can read them in a sensible order.',
      heading: `# Pull request #${detail.number}: ${detail.title}`,
      body: detail.body,
    };
  }

  private require(): PullRequestDetail {
    if (!this.detail) throw new Error('The pull request has not been read yet');
    return this.detail;
  }
}

export function writeLensWithAgent(
  projectPath: string,
  prNumber: number,
  lensId: string,
): Promise<{ success: boolean; error?: string }> {
  return writeLens(new PullRequestSubject(projectPath, prNumber), lensId);
}

/** The lens stored for a pull request, if it still describes this head. */
export function getPullRequestLens(projectPath: string, prNumber: number, headSha: string): Promise<StoredLens | null> {
  return readLens(new PullRequestSubject(projectPath, prNumber, headSha));
}

/** A lens posted over the CLI, by an agent that read the diff itself. */
export async function setPullRequestLens(
  projectPath: string,
  prNumber: number,
  headSha: string,
  body: unknown,
): Promise<{ success: boolean; error?: string; groups?: LensGroup[] }> {
  const groups = parseLensGroups(body);
  if (!groups) {
    return { success: false, error: 'Expected {"groups":[{"title","slices":[{"path","ranges"}]}]}' };
  }
  await postLens(new PullRequestSubject(projectPath, prNumber, headSha), groups);
  return { success: true, groups };
}

export function clearPullRequestLens(projectPath: string, prNumber: number): Promise<{ success: boolean }> {
  return clearLens(new PullRequestSubject(projectPath, prNumber));
}

// ── Writes ───────────────────────────────────────────────────────────

/**
 * Sends every batched draft as one review. Replies to existing threads cannot
 * ride inside the reviews payload, so they go first as individual calls; the
 * rest travel in the single `POST /pulls/{n}/reviews`.
 *
 * Each draft is deleted as its own write lands, and by id. A failure part way
 * through — one stale anchor is enough for a 422 — then keeps the unsent
 * writing without re-posting replies GitHub already has, and leaves anything
 * written during the submit alone.
 */
export async function submitPullRequestReview(
  projectPath: string,
  prNumber: number,
  event: ReviewEvent,
  body: string,
): Promise<SubmitReviewResult> {
  const identity = await requireIdentity(projectPath);
  const drafts = await getReviewDrafts(projectPath, prNumber);

  const replies = drafts.filter((d) => d.reply_to_comment_id != null);
  const newThreadDrafts = drafts.filter((d) => d.reply_to_comment_id == null);
  const newThreads: DraftReviewComment[] = newThreadDrafts.map((d) => ({
    path: d.path,
    line: d.line,
    side: d.side,
    ...(d.start_line != null && d.start_line !== d.line ? { start_line: d.start_line, start_side: d.side } : {}),
    body: d.body,
  }));

  const problem = reviewSubmitProblem(event, body, newThreads.length + replies.length);
  if (problem) return { success: false, error: problem };

  try {
    for (const reply of replies) {
      await replyToReviewComment(identity, prNumber, reply.reply_to_comment_id!, reply.body);
      await deleteReviewDraft(reply.id);
    }
    const result = await submitReview(identity, prNumber, event, body, newThreads);
    for (const draft of newThreadDrafts) {
      await deleteReviewDraft(draft.id);
    }
    return { success: true, url: result.url };
  } catch (error) {
    return { success: false, error: describeError(error) };
  }
}

export async function commentOnPullRequest(
  projectPath: string,
  prNumber: number,
  body: string,
): Promise<{ success: boolean; error?: string }> {
  if (!body.trim()) return { success: false, error: 'Comment is empty' };
  try {
    const identity = await requireIdentity(projectPath);
    await addIssueComment(identity, prNumber, body);
    return { success: true };
  } catch (error) {
    return { success: false, error: describeError(error) };
  }
}

/**
 * The detail query asks `viewerCanDelete` per comment and the UI only offers
 * this where it is true, so a refusal here means the answer has changed.
 */
export async function deleteComment(
  projectPath: string,
  kind: CommentKind,
  commentId: number,
): Promise<{ success: boolean; error?: string }> {
  try {
    const identity = await requireIdentity(projectPath);
    await deleteCommentApi(identity, kind, commentId);
    return { success: true };
  } catch (error) {
    return { success: false, error: describeError(error) };
  }
}

export async function replyToThread(
  projectPath: string,
  prNumber: number,
  commentId: number,
  body: string,
): Promise<{ success: boolean; error?: string }> {
  if (!body.trim()) return { success: false, error: 'Reply is empty' };
  try {
    const identity = await requireIdentity(projectPath);
    await replyToReviewComment(identity, prNumber, commentId, body);
    return { success: true };
  } catch (error) {
    return { success: false, error: describeError(error) };
  }
}

export async function resolveThread(
  projectPath: string,
  threadId: string,
  resolved: boolean,
): Promise<{ success: boolean; error?: string }> {
  try {
    const identity = await requireIdentity(projectPath);
    await setThreadResolved(identity, threadId, resolved);
    return { success: true };
  } catch (error) {
    return { success: false, error: describeError(error) };
  }
}

export interface CreatePrFromTaskResult {
  success: boolean;
  error?: string;
  url?: string;
  prNumber?: number;
}

/**
 * Pushes the task's branch and opens a pull request for it, through
 * `gh pr create` so the repo's PR template and closing keywords (`Fixes #123`)
 * behave as they would from GitHub's UI. A task made from an issue gets that
 * keyword appended.
 */
export async function createPullRequestForTask(
  projectPath: string,
  taskNumber: number,
  options: { title?: string; body?: string; base?: string; draft?: boolean } = {},
): Promise<CreatePrFromTaskResult> {
  const task = await getTaskByNumber(projectPath, taskNumber);
  if (!task) return { success: false, error: 'Task not found' };
  if (!task.branch) return { success: false, error: 'Task has no branch to open a pull request from' };

  let identity: RepoIdentity;
  try {
    identity = await requireIdentity(projectPath);
  } catch (error) {
    return { success: false, error: describeError(error) };
  }

  const push = await pushBranch(projectPath, task.branch);
  if (!push.success) return { success: false, error: push.error };

  const body = buildPrBody(options.body ?? task.prompt ?? '', task.githubIssueNumber, task.linearIssueIdentifier);

  try {
    const result = await createPullRequest(identity, projectPath, {
      title: options.title || task.name,
      body,
      base: options.base ?? task.mergeTarget,
      head: task.branch,
      draft: options.draft,
    });
    if (result.number != null) await setTaskGithubPr(projectPath, taskNumber, result.number);
    return { success: true, url: result.url, prNumber: result.number ?? undefined };
  } catch (error) {
    return { success: false, error: describeError(error) };
  }
}

/**
 * Append what a linked issue needs to hear about this pull request.
 *
 * GitHub takes a closing keyword. Linear takes the bare identifier, and reads
 * it through its own GitHub integration — this is not a write to Linear. Both
 * are skipped where the body already carries them.
 */
export function buildPrBody(body: string, issueNumber?: number, linearIdentifier?: string): string {
  let out = body;
  if (issueNumber != null && !new RegExp(`\\b(closes|fixes|resolves)\\s+#${issueNumber}\\b`, 'i').test(out)) {
    out = append(out, `Fixes #${issueNumber}`);
  }
  if (linearIdentifier && !new RegExp(`\\b${linearIdentifier}\\b`, 'i').test(out)) {
    out = append(out, linearIdentifier);
  }
  return out;
}

function append(body: string, line: string): string {
  return body.trim() ? `${body.trim()}\n\n${line}` : line;
}

export async function mergePr(
  projectPath: string,
  prNumber: number,
  options: MergeOptions,
): Promise<{ success: boolean; error?: string }> {
  try {
    const identity = await requireIdentity(projectPath);
    await mergePullRequest(identity, prNumber, { ...options, cwd: projectPath });
    // The refs were only ever there to render the diff; a merged PR is history.
    // A queued one is still open, and the queue may yet hand it back.
    if (options.via === 'direct') await prunePrRefs(projectPath, prNumber);
    return { success: true };
  } catch (error) {
    return { success: false, error: describeError(error) };
  }
}

/**
 * Not `gh pr close --comment`, which comments first: a close refused for lack of
 * permission leaves the comment posted, and a retry posts it again.
 */
export async function closePr(
  projectPath: string,
  prNumber: number,
  comment: string,
): Promise<{ success: boolean; error?: string }> {
  let identity: RepoIdentity;
  try {
    identity = await requireIdentity(projectPath);
    await closePullRequest(identity, prNumber);
  } catch (error) {
    return { success: false, error: describeError(error) };
  }
  await prunePrRefs(projectPath, prNumber);
  if (!comment.trim()) return { success: true };
  try {
    await addIssueComment(identity, prNumber, comment);
    return { success: true };
  } catch (error) {
    return { success: false, error: `Closed #${prNumber}, but the comment did not post: ${describeError(error)}` };
  }
}

export async function leavePrMergeQueue(
  projectPath: string,
  prNumber: number,
): Promise<{ success: boolean; error?: string }> {
  try {
    const identity = await requireIdentity(projectPath);
    await leaveMergeQueue(identity, prNumber);
    return { success: true };
  } catch (error) {
    return { success: false, error: describeError(error) };
  }
}

// ── Issue to task, PR to task ────────────────────────────────────────

/**
 * A todo carrying the issue body as its description, linked back so a PR opened
 * from it later closes the issue.
 */
export async function createTaskFromIssue(projectPath: string, issueNumber: number): Promise<TaskFromGithubResult> {
  // By number, not by searching the open list: a closed issue, or one past the
  // list limit, is still something you can turn into a task.
  let issue: IssueDetail;
  try {
    issue = await getIssue(projectPath, issueNumber);
  } catch (error) {
    return { success: false, error: describeIssueError(error, issueNumber) };
  }

  const claimed = await issueClaimedBy(projectPath, issueNumber);
  if (claimed != null) return { success: false, error: `Issue #${issueNumber} is already linked to task #${claimed}` };

  const taskNumber = await getNextTaskNumber(projectPath);
  const description = issue.body.trim() ? `${issue.body.trim()}\n\n${issue.url}` : issue.url;
  await createTask(projectPath, taskNumber, issue.title, {
    status: 'todo',
    prompt: description,
    githubIssueNumber: issueNumber,
  });
  return { success: true, taskNumber };
}

/**
 * The metadata half of turning a review session into a checked-out task; the
 * caller creates the worktree at the PR head from the returned refs.
 *
 * `mergeTarget` is set to the PR's base branch. Everywhere else it means
 * whatever branch HEAD was on when the task started, which for a teammate's PR
 * is almost never the right base.
 */
export async function prepareTaskFromPullRequest(projectPath: string, prNumber: number): Promise<PromoteToTaskResult> {
  let pr: PullRequestDetail;
  try {
    pr = await getPullRequest(projectPath, prNumber);
  } catch (error) {
    return { success: false, error: describeError(error) };
  }

  const existing = (await getProjectTasks(projectPath)).find((t) => t.githubPrNumber === prNumber);
  if (existing) {
    return { success: false, error: `Task #${existing.taskNumber} is already linked to pull request #${prNumber}` };
  }

  // Before the task exists: a worktree can only be built at the PR head once
  // that head is on a local branch, and failing now leaves nothing half-made.
  const head = await createPrHeadBranch(projectPath, prNumber, pr.baseSha, pr.headSha, pr.headRefName);
  if (!head.success || !head.branch) {
    return { success: false, error: head.error ?? `Could not fetch pull request #${prNumber}` };
  }

  const taskNumber = await getNextTaskNumber(projectPath);
  await createTask(projectPath, taskNumber, `PR #${pr.number}: ${pr.title}`, {
    status: 'todo',
    prompt: pr.body.trim() ? `${pr.body.trim()}\n\n${pr.url}` : pr.url,
    mergeTarget: pr.baseRefName,
    githubPrNumber: prNumber,
  });

  return {
    success: true,
    taskNumber,
    mergeTarget: pr.baseRefName,
    headRef: head.branch,
  };
}
