import type { PullRequestSummary } from '../github/types';

/** The pull request a task stands for: the one it is linked to, else the open one from its branch. */
export function pullRequestOf(
  task: { pr: number | null; branch: string | null },
  prs: PullRequestSummary[] | undefined,
): PullRequestSummary | undefined {
  if (!prs) return undefined;
  if (task.pr) return prs.find((pr) => pr.number === task.pr);
  if (!task.branch) return undefined;
  const fromBranch = prs.filter((pr) => pr.state === 'open' && pr.headRefName === task.branch);
  return fromBranch.find((pr) => !pr.fromFork) ?? fromBranch[0];
}
