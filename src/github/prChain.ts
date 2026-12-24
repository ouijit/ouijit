import type { PullRequestSummary } from './types';

/** The pull request a task stands for: the one it is linked to, else the open one from its branch, else the last merged. */
export function pullRequestOf(
  task: { pr: number | null; branch: string | null },
  prs: PullRequestSummary[] | undefined,
): PullRequestSummary | undefined {
  if (!prs) return undefined;
  if (task.pr) return prs.find((pr) => pr.number === task.pr);
  if (!task.branch) return undefined;
  const fromBranch = prs.filter((pr) => pr.headRefName === task.branch);
  const open = fromBranch.filter((pr) => pr.state === 'open');
  const merged = fromBranch
    .filter((pr) => pr.state === 'merged')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return open.find((pr) => !pr.fromFork) ?? open[0] ?? merged.find((pr) => !pr.fromFork) ?? merged[0];
}

/** Every pull request the task is linked to, else the one it stands for by its branch. */
export function pullRequestsOf(
  task: { prs: number[]; branch: string | null },
  prs: PullRequestSummary[],
): PullRequestSummary[] {
  if (task.prs.length) return task.prs.flatMap((number) => prs.find((pr) => pr.number === number) ?? []);
  const own = pullRequestOf({ pr: null, branch: task.branch }, prs);
  return own ? [own] : [];
}

const stackable = (pr: PullRequestSummary) => pr.state === 'open' && !pr.fromFork;

/**
 * The stack `start` belongs to, nearest first: the open pull requests built on its head branch, and the one whose
 * head is its base, followed both ways as far as `prs` goes. Never through `trunk`, the default branch, which every
 * other pull request is built on.
 */
export function chainOf(start: PullRequestSummary, prs: PullRequestSummary[], trunk?: string): PullRequestSummary[] {
  const chain = [start];
  const seen = new Set([start.number]);
  for (let i = 0; i < chain.length; i++) {
    const at = chain[i];
    for (const pr of prs) {
      if (seen.has(pr.number) || !stackable(pr)) continue;
      const builtOn = pr.baseRefName === at.headRefName && at.headRefName !== trunk;
      const under = pr.headRefName === at.baseRefName && at.baseRefName !== trunk;
      if (builtOn || under) {
        seen.add(pr.number);
        chain.push(pr);
      }
    }
  }
  return chain;
}
