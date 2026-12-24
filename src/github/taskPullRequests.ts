import { getAllProjects, getProjectTasks } from '../db';
import { execGit } from '../gitCommand';
import { getLogger } from '../logger';
import { GithubError, type GithubErrorKind } from './client';
import { getAvailability, getTaskPullRequests } from './service';
import type { GithubUnavailableReason, PullRequestSummary } from './types';

const log = getLogger().scope('github');

const REFRESH_MS = 60_000;

const CAUSES: Partial<Record<GithubUnavailableReason | GithubErrorKind, string>> = {
  'gh-missing': "the GitHub CLI isn't installed",
  'gh-too-old': 'the GitHub CLI is too old',
  'gh-unauthenticated': "the GitHub CLI isn't signed in",
  unauthorized: "the GitHub CLI isn't signed in",
  'rate-limited': "GitHub's rate limit is reached",
  network: "GitHub can't be reached",
  forbidden: "the GitHub token isn't allowed to read them",
};

function causeOf(error: unknown): string {
  const known = error instanceof GithubError ? CAUSES[error.kind] : undefined;
  return known ?? (error instanceof Error ? error.message : String(error)).split('\n')[0];
}

interface Read {
  prs: PullRequestSummary[];
  trunk?: string;
}

/** The last answer per project. Kept with nothing watching, so a panel reopened, or an app restarted around ouid, draws at once. */
const reads = new Map<string, Read>();
/** Why a project's pull requests could not be read, by project. */
const troubles = new Map<string, string>();
const listeners = new Set<() => void>();
let timer: NodeJS.Timeout | null = null;
let refreshing = false;
let lastAt = 0;

/** The branches some remote has, by name without the remote: a branch never pushed cannot have a pull request. */
async function pushedBranches(projectPath: string): Promise<Set<string>> {
  const { stdout } = await execGit(['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes'], projectPath, {
    timeout: 8000,
  });
  return new Set(stdout.split('\n').filter(Boolean));
}

async function refreshProject(projectPath: string, tasks: { prs: number[]; branch: string | null }[]) {
  try {
    const availability = await getAvailability(projectPath);
    if (!availability.available) {
      reads.delete(projectPath);
      const cause = availability.reason && CAUSES[availability.reason];
      if (cause) troubles.set(projectPath, cause);
      else troubles.delete(projectPath);
      return;
    }
    const pushed = await pushedBranches(projectPath);
    const asking = tasks.filter((task) => task.prs.length || (task.branch && pushed.has(task.branch)));
    reads.set(
      projectPath,
      asking.length
        ? await getTaskPullRequests(projectPath, asking)
        : { prs: [], trunk: reads.get(projectPath)?.trunk },
    );
    troubles.delete(projectPath);
  } catch (error) {
    log.info('pull requests not read', { projectPath, error: String(error) });
    troubles.set(projectPath, causeOf(error));
  }
}

async function refreshAll(): Promise<void> {
  lastAt = Date.now();
  const projects = (await getAllProjects()).map((p) => p.path).filter((p) => !p.startsWith('ssh://'));
  const inFlight = new Map<string, { prs: number[]; branch: string | null }[]>();
  await Promise.all(
    projects.map(async (projectPath) => {
      const tasks = (await getProjectTasks(projectPath))
        .filter((task) => task.status === 'in_progress' || task.status === 'in_review')
        .filter((task) => task.githubPrNumber || task.branch)
        .map((task) => ({ prs: task.githubPrNumbers ?? [], branch: task.branch ?? null }));
      if (tasks.length) inFlight.set(projectPath, tasks);
    }),
  );
  for (const known of [...reads.keys()]) if (!inFlight.has(known)) reads.delete(known);
  for (const known of [...troubles.keys()]) if (!inFlight.has(known)) troubles.delete(known);
  await Promise.all([...inFlight].map(([projectPath, tasks]) => refreshProject(projectPath, tasks)));
  for (const heard of listeners) heard();
}

function schedule(): void {
  if (timer || refreshing || !listeners.size) return;
  timer = setTimeout(
    () => {
      timer = null;
      refreshing = true;
      void refreshAll().finally(() => {
        refreshing = false;
        schedule();
      });
    },
    Math.max(0, lastAt + REFRESH_MS - Date.now()),
  );
  timer.unref?.();
}

/**
 * Reads the pull requests of every local project's tasks in progress or in review, and the stacks they sit in,
 * once a minute while anything watches; `heard` is called after each read.
 */
export function watchTaskPullRequests(heard: () => void): () => void {
  listeners.add(heard);
  // A read that failed is tried again now, rather than leaving its cause up for the rest of the minute.
  if (troubles.size) {
    if (timer) clearTimeout(timer);
    timer = null;
    lastAt = 0;
  }
  schedule();
  return () => {
    listeners.delete(heard);
    if (!listeners.size && timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

/** A project's task pull requests as last read. */
export function taskPullRequestsOf(projectPath: string): PullRequestSummary[] | undefined {
  return reads.get(projectPath)?.prs;
}

/** A project's default branch, as last read. */
export function trunkOf(projectPath: string): string | undefined {
  return reads.get(projectPath)?.trunk;
}

/** Why pull requests could not be read on the last read, said for the Overview; null when every project's were. */
export function pullRequestTrouble(): string | null {
  const cause = troubles.values().next().value;
  return cause ? `Pull requests can't be read: ${cause}` : null;
}

export function _resetTaskPullRequestsForTesting(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  refreshing = false;
  lastAt = 0;
  reads.clear();
  troubles.clear();
  listeners.clear();
}
