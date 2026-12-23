import { getTaskByNumber } from '../db';
import { execGit } from '../gitCommand';
import { taskPullRequestsOf } from '../github/taskPullRequests';
import { pullRequestOf } from '../github/prChain';
import type { OrchTaskGit } from './types';

const read = (args: string[], dir: string) =>
  execGit(args, dir, { timeout: 8000 }).then(
    ({ stdout }) => stdout.trim(),
    () => null,
  );

/** Where a task's worktree stands against the branch its pull request merges into, or its own merge target. */
export async function taskGit(projectPath: string, taskNumber: number): Promise<OrchTaskGit | null> {
  const task = await getTaskByNumber(projectPath, taskNumber);
  if (!task?.worktreePath || !task.branch) return null;
  const pr = pullRequestOf({ pr: task.githubPrNumber ?? null, branch: task.branch }, taskPullRequestsOf(projectPath));
  const base = pr?.baseRefName ?? task.mergeTarget ?? 'main';
  const dir = task.worktreePath;
  const [status, counts, last] = await Promise.all([
    read(['status', '--porcelain'], dir),
    read(['rev-list', '--left-right', '--count', `origin/${base}...HEAD`], dir),
    read(['log', '-1', '--format=%ct%x09%s'], dir),
  ]);
  if (status === null) return null;
  const [behind, ahead] = (counts ?? '').split(/\s+/).map(Number);
  const tab = last ? last.indexOf('\t') : -1;
  return {
    branch: task.branch,
    base,
    dirty: status ? status.split('\n').length : 0,
    ahead: Number.isFinite(ahead) ? ahead : 0,
    behind: Number.isFinite(behind) ? behind : 0,
    lastSubject: tab >= 0 ? last!.slice(tab + 1) : null,
    lastAt: tab >= 0 ? Number(last!.slice(0, tab)) * 1000 : null,
  };
}
