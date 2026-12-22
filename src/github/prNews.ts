import { getLogger } from '../logger';
import { GithubError, type GithubErrorKind } from './client';
import { getAvailability, getInbox, getTaskPullRequestsBeyond } from './service';
import type { PrChange } from './prChanges';
import type { GithubUnavailableReason, PullRequestSummary } from './types';

const log = getLogger().scope('github');

/** What a pull request's news is read from, poll to poll. */
export type PrState = Pick<
  PullRequestSummary,
  'reviewRequested' | 'reviewDecision' | 'commentCount' | 'checksState' | 'state'
>;

export function prChanges(before: PrState, now: PrState): PrChange[] {
  const changes: PrChange[] = [];
  if (now.reviewRequested && !before.reviewRequested) changes.push('review-requested');
  if (now.reviewDecision !== before.reviewDecision && now.reviewDecision && now.reviewDecision !== 'REVIEW_REQUIRED') {
    changes.push('reviewed');
  }
  if (now.commentCount > before.commentCount) changes.push('commented');
  if (before.checksState === 'pending' && (now.checksState === 'success' || now.checksState === 'failure')) {
    changes.push('checks');
  }
  if (now.state === 'merged' && before.state !== 'merged') changes.push('merged');
  return changes;
}

const PR_CHANGE_WORDS: Record<PrChange, (pr: PullRequestSummary) => string> = {
  'review-requested': (pr) => `#${pr.number} asked for your review`,
  reviewed: (pr) =>
    `#${pr.number} was reviewed: ${pr.reviewDecision === 'APPROVED' ? 'approved' : 'changes requested'}`,
  commented: (pr) => `#${pr.number} got a comment`,
  checks: (pr) => `#${pr.number} finished its checks: ${pr.checksState}`,
  merged: (pr) => `#${pr.number} was merged`,
};

const POLL_MS = 60_000;

export interface PrNews {
  projectPath: string;
  change: PrChange;
  pr: PullRequestSummary;
  /** "#418 asked for your review". */
  words: string;
  /** The same for the same change, poll to poll. */
  id: string;
}

interface Listener {
  /** The projects it hears about; asked before each poll. */
  projects: () => Promise<string[]>;
  hear: (news: PrNews) => void;
  /** Every poll's pull requests, changed or not. */
  read?: (projectPath: string, prs: PullRequestSummary[]) => void;
}

const listeners = new Set<Listener>();
const seen = new Map<string, Map<number, PrState>>();
const latest = new Map<string, PullRequestSummary[]>();
const trunks = new Map<string, string | undefined>();
/** Why a project's pull requests could not be read, by project. */
const troubles = new Map<string, string>();
let timer: NodeJS.Timeout | null = null;

const CAUSES: Partial<Record<GithubUnavailableReason | GithubErrorKind, string>> = {
  'gh-missing': "the GitHub CLI isn't installed",
  'gh-too-old': 'the GitHub CLI is too old',
  'gh-unauthenticated': "the GitHub CLI isn't signed in",
  unauthorized: "the GitHub CLI isn't signed in",
  'rate-limited': "GitHub's rate limit is reached",
  network: "GitHub can't be reached",
  forbidden: "the GitHub token isn't allowed to read them",
};

class Unreadable extends Error {
  constructor(readonly cause: string) {
    super(cause);
  }
}

function causeOf(error: unknown): string {
  if (error instanceof Unreadable) return error.cause;
  const known = error instanceof GithubError ? CAUSES[error.kind] : undefined;
  return known ?? (error instanceof Error ? error.message : String(error)).split('\n')[0];
}

async function poll(projectPath: string): Promise<PrNews[] | null> {
  const availability = await getAvailability(projectPath);
  if (!availability.available) {
    const cause = availability.reason && CAUSES[availability.reason];
    if (cause) throw new Unreadable(cause);
    return null;
  }
  const inbox = await getInbox(projectPath, undefined, { states: ['OPEN', 'MERGED'], limit: 50 });
  const listed = [...inbox.needsReview, ...inbox.mine, ...inbox.others];
  const listedNumbers = new Set(listed.map((pr) => pr.number));
  const kept = (latest.get(projectPath) ?? []).filter((pr) => !listedNumbers.has(pr.number));
  trunks.set(projectPath, inbox.trunk);
  const beyond = await getTaskPullRequestsBeyond(projectPath, listed, kept, inbox.trunk).catch((error: unknown) => {
    log.info("tasks' older pull requests not read", { projectPath, error: String(error) });
    return [];
  });
  const prs = [...listed, ...beyond];
  latest.set(projectPath, prs);
  const before = seen.get(projectPath);
  const next = new Map<number, PrState>();
  const news: PrNews[] = [];
  for (const pr of prs) {
    const now: PrState = {
      reviewRequested: pr.reviewRequested,
      reviewDecision: pr.reviewDecision,
      commentCount: pr.commentCount,
      checksState: pr.checksState,
      state: pr.state,
    };
    next.set(pr.number, now);
    // The first poll learns where things stand; only what changes after it is news.
    if (!before) continue;
    const was = before.get(pr.number);
    const changes = was ? prChanges(was, now) : now.reviewRequested ? (['review-requested'] as PrChange[]) : [];
    for (const change of changes) {
      news.push({
        projectPath,
        change,
        pr,
        words: PR_CHANGE_WORDS[change](pr),
        id: `#${pr.number}:${change}:${pr.updatedAt}`,
      });
    }
  }
  seen.set(projectPath, next);
  return news;
}

async function pollAll(): Promise<void> {
  const wanted = new Map<Listener, string[]>();
  for (const listener of listeners) wanted.set(listener, await listener.projects());
  const projects = new Set([...wanted.values()].flat());
  for (const known of [...seen.keys()]) if (!projects.has(known)) seen.delete(known);
  for (const known of [...latest.keys()]) if (!projects.has(known)) latest.delete(known);
  for (const known of [...trunks.keys()]) if (!projects.has(known)) trunks.delete(known);
  for (const known of [...troubles.keys()]) if (!projects.has(known)) troubles.delete(known);
  for (const projectPath of projects) {
    const had = troubles.get(projectPath);
    const news = await poll(projectPath).then(
      (news) => {
        troubles.delete(projectPath);
        return news ?? [];
      },
      (error: unknown) => {
        log.info('pull requests not read', { projectPath, error: String(error) });
        troubles.set(projectPath, causeOf(error));
        return [];
      },
    );
    for (const item of news) {
      for (const [listener, its] of wanted) if (its.includes(item.projectPath)) listener.hear(item);
    }
    const prs = latest.get(projectPath) ?? (troubles.get(projectPath) !== had ? [] : undefined);
    if (prs) for (const [listener, its] of wanted) if (its.includes(projectPath)) listener.read?.(projectPath, prs);
  }
}

let polling = false;

function schedule(): void {
  if (timer || !listeners.size) return;
  const tick = () => {
    polling = true;
    void pollAll().finally(() => {
      polling = false;
      timer = null;
      if (!listeners.size) return;
      timer = setTimeout(tick, POLL_MS);
      timer.unref?.();
    });
  };
  timer = setTimeout(tick, 0);
  timer.unref?.();
}

/**
 * Hears what changes on the pull requests of the projects `projects` names: asked for review, reviewed,
 * commented on, checks finished, merged. Polls GitHub once a minute while anything listens.
 */
export function onPrNews(projects: Listener['projects'], hear: Listener['hear'], read?: Listener['read']): () => void {
  const listener = { projects, hear, read };
  listeners.add(listener);
  // One that shows what the last poll read has nothing to show until a poll, so it does not wait out the minute.
  if (read && timer && !polling) {
    clearTimeout(timer);
    timer = null;
  }
  schedule();
  return () => {
    listeners.delete(listener);
    if (!listeners.size && timer) {
      clearTimeout(timer);
      timer = null;
      seen.clear();
      latest.clear();
      trunks.clear();
      troubles.clear();
    }
  };
}

/** A project's pull requests as the last poll read them, while anything listens. */
export function pullRequestsOf(projectPath: string): PullRequestSummary[] | undefined {
  return latest.get(projectPath);
}

/** Why pull requests could not be read on the last poll, said for the Overview; null when every project's were. */
export function pullRequestTrouble(): string | null {
  const cause = troubles.values().next().value;
  return cause ? `Pull requests can't be read: ${cause}` : null;
}

/** A project's default branch, as the last poll read it. */
export function trunkOf(projectPath: string): string | undefined {
  return trunks.get(projectPath);
}
