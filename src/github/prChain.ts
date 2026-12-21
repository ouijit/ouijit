import type { PullRequestSummary } from './types';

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

/** Where a chain may go on past `prs`: the branches nothing known is built on, and the bases no known one has as its head. */
export function chainEnds(
  chain: PullRequestSummary[],
  prs: PullRequestSummary[],
  trunk?: string,
): { builtOn: string[]; headOf: string[] } {
  const bases = new Set(prs.filter(stackable).map((pr) => pr.baseRefName));
  const heads = new Set(prs.filter(stackable).map((pr) => pr.headRefName));
  return {
    builtOn: chain
      .filter((pr) => stackable(pr) && pr.headRefName !== trunk && !bases.has(pr.headRefName))
      .map((pr) => pr.headRefName),
    headOf: chain
      .filter((pr) => stackable(pr) && pr.baseRefName !== trunk && !heads.has(pr.baseRefName))
      .map((pr) => pr.baseRefName),
  };
}
