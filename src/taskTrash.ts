import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { trashItem } from './platform';
import {
  clearDiffFolds,
  clearDiffNotes,
  clearParentReferences,
  deleteTaskByNumber,
  deleteWorktreeDiffLenses,
  getTask,
  getTaskByNumber,
  getTrashedTask,
  markTaskRestored,
  markTaskTrashed,
  type TaskMetadata,
} from './db';
import { defaultDiffBase, isTaskWorktree, listWorktrees, recoverTaskWorktree } from './worktree';
import { execGit, mainGitDirOf } from './gitCommand';
import { cleanupAttachments } from './taskLifecycle';
import { extractAttachmentPaths } from './attachments';
import { endTaskSessions } from './ouid/sessions';
import { typedPush } from './ipc/helpers';
import { getLogger } from './logger';
import type { TaskPurgeResult, TaskRestoreResult, TaskTrashResult, TaskTrashRisk } from './trashTypes';

const trashLog = getLogger().scope('trash');

export const TRASH_RETENTION_DAYS = 30;

/**
 * Holds what a trashed task's work was on: its uncommitted changes when it had
 * any, else its branch's tip. Commits stay reachable through it even if the
 * branch is deleted by hand.
 */
function trashRef(taskNumber: number): string {
  return `refs/ouijit/trash/T-${taskNumber}`;
}

async function gitOk(args: string[], dir: string): Promise<string | null> {
  try {
    return (await execGit(args, dir)).stdout.trim();
  } catch {
    return null;
  }
}

/** Null when git could not say. */
async function branchExists(projectPath: string, branch: string): Promise<boolean | null> {
  try {
    await execGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], projectPath);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === 1 ? false : null;
  }
}

/** The count is null when git could not say. */
async function unmergedCommits(
  projectPath: string,
  branch: string,
  mergeTarget?: string,
): Promise<[number | null, string]> {
  const base = (await defaultDiffBase(projectPath, mergeTarget)) ?? 'HEAD';
  const count = await gitOk(['rev-list', '--count', `${base}..refs/heads/${branch}`], projectPath);
  return [count === null ? null : Number(count), base];
}

/** The worktree that goes with the task, or the folder recorded as one that has to stay. */
async function resolveWorktree(
  projectPath: string,
  task: TaskMetadata,
): Promise<{ worktreePath?: string; worktreeKept?: string }> {
  const recorded = task.worktreePath;
  if (recorded && existsSync(recorded)) {
    return (await isTaskWorktree(projectPath, task.taskNumber, recorded))
      ? { worktreePath: recorded }
      : { worktreeKept: recorded };
  }
  if (!task.branch) return {};
  const found = (await listWorktrees(projectPath)).find((w) => w.branch === task.branch)?.path;
  return found && (await isTaskWorktree(projectPath, task.taskNumber, found)) ? { worktreePath: found } : {};
}

/** Null when git could not say. */
async function uncommittedFiles(worktreePath: string): Promise<number | null> {
  const status = await gitOk(['status', '--porcelain', '--untracked-files=all'], worktreePath);
  return status === null ? null : status.split('\n').filter(Boolean).length;
}

export async function taskTrashRisk(projectPath: string, taskNumber: number): Promise<TaskTrashRisk | null> {
  const task = await getTaskByNumber(projectPath, taskNumber);
  if (!task) return null;
  const risk: TaskTrashRisk = {
    unmergedCommits: 0,
    uncommittedFiles: 0,
    descriptionLength: task.prompt?.trim().length ?? 0,
  };
  const hasBranch = task.branch ? await branchExists(projectPath, task.branch) : false;
  if (hasBranch !== false) {
    risk.branch = task.branch;
    [risk.unmergedCommits, risk.base] = await unmergedCommits(projectPath, task.branch!, task.mergeTarget);
  }
  const { worktreePath, worktreeKept } = await resolveWorktree(projectPath, task);
  if (worktreePath) risk.uncommittedFiles = await uncommittedFiles(worktreePath);
  if (worktreeKept) risk.worktreeKept = worktreeKept;
  return risk;
}

/**
 * A commit of everything in the worktree that `git add -A` would take, on top
 * of its HEAD, built in a throwaway index so the worktree's own is untouched.
 * Run against the project's git dir: in the worktree itself, `execGit` points
 * git at the worktree's own index.
 */
async function commitUncommitted(projectPath: string, worktreePath: string, taskNumber: number): Promise<string> {
  const gitDir = mainGitDirOf(projectPath);
  if (!gitDir) throw new Error(`${projectPath} has no git directory`);
  const head = (await execGit(['rev-parse', 'HEAD'], worktreePath)).stdout.trim();
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-trash-'));
  const env = {
    ...process.env,
    GIT_INDEX_FILE: path.join(scratch, 'index'),
    GIT_AUTHOR_NAME: 'Ouijit',
    GIT_AUTHOR_EMAIL: 'trash@ouijit.local',
    GIT_COMMITTER_NAME: 'Ouijit',
    GIT_COMMITTER_EMAIL: 'trash@ouijit.local',
  };
  const git = (args: string[]) =>
    execGit([`--git-dir=${gitDir}`, `--work-tree=${worktreePath}`, ...args], projectPath, { env });
  try {
    await git(['read-tree', head]);
    await git(['add', '-A']);
    const tree = (await git(['write-tree'])).stdout.trim();
    const message = `Uncommitted changes of T-${taskNumber} when it was trashed`;
    return (await git(['commit-tree', tree, '-p', head, '-m', message])).stdout.trim();
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

/**
 * What an earlier restore could not put back, for a task that still has no
 * worktree. Trashing it again would otherwise drop the ref that holds it.
 */
async function changesStillParked(projectPath: string, taskNumber: number, branch: string): Promise<string | null> {
  const parked = await gitOk(['rev-parse', '--verify', '--quiet', trashRef(taskNumber)], projectPath);
  if (!parked) return null;
  const over = await gitOk(['rev-parse', '--verify', '--quiet', `${parked}^`], projectPath);
  return over && over === (await gitOk(['rev-parse', `refs/heads/${branch}`], projectPath)) ? parked : null;
}

/**
 * Moves a task to the trash: its row, description, attachments and chats are
 * kept, its branch is left where it is, and its worktree goes to the system
 * Trash after its uncommitted changes are saved as a commit. What runs on it
 * ends. A folder recorded as its worktree that is not one is left alone.
 */
export async function trashTask(projectPath: string, taskNumber: number): Promise<TaskTrashResult> {
  const task = await getTaskByNumber(projectPath, taskNumber);
  if (!task) return { success: false, error: 'Task not found' };

  const result: TaskTrashResult = {
    success: true,
    trashed: true,
    taskNumber,
    restore: `ouijit task restore ${taskNumber}`,
  };
  const hasBranch = !!task.branch && (await branchExists(projectPath, task.branch));
  if (hasBranch) {
    result.branch = task.branch;
    result.branchKept = true;
    [result.unmergedCommits] = await unmergedCommits(projectPath, task.branch!, task.mergeTarget);
  }

  const { worktreePath, worktreeKept } = await resolveWorktree(projectPath, task);
  if (worktreeKept) {
    trashLog.warn('leaving a folder that is not the task worktree', { taskNumber, worktreeKept });
    result.worktreeKept = worktreeKept;
  }
  let changes: string | null = null;
  if (worktreePath) {
    result.uncommittedFiles = await uncommittedFiles(worktreePath);
    if (result.uncommittedFiles !== 0) {
      try {
        changes = await commitUncommitted(projectPath, worktreePath, taskNumber);
      } catch (error) {
        trashLog.error('could not save uncommitted changes', { taskNumber, error: String(error) });
        return { success: false, error: `Could not save the worktree's uncommitted changes: ${String(error)}` };
      }
    }
  } else if (hasBranch) {
    changes = await changesStillParked(projectPath, taskNumber, task.branch!);
  }
  const pinned = changes ?? (hasBranch ? `refs/heads/${task.branch}` : null);
  if (pinned) await execGit(['update-ref', trashRef(taskNumber), pinned], projectPath);

  await endTaskSessions(projectPath, taskNumber);

  if (worktreePath) {
    trashLog.info('trashing task worktree', { taskNumber, worktreePath });
    try {
      await trashItem(worktreePath);
      await execGit(['worktree', 'prune'], projectPath);
    } catch (error) {
      trashLog.error('trashItem failed', { taskNumber, error: String(error) });
      return { success: false, error: `Failed to move worktree to trash: ${String(error)}` };
    }
    result.worktreeTrashed = worktreePath;
  }

  await clearParentReferences(projectPath, taskNumber);
  markTaskTrashed(projectPath, taskNumber, changes);
  typedPush('work:gone', { projectPath, taskNumber });
  return result;
}

/**
 * Brings a task back from the trash. A task that had a worktree gets one
 * again, from its branch, with the changes that were uncommitted put back.
 */
export async function restoreTask(projectPath: string, taskNumber: number): Promise<TaskRestoreResult> {
  const trashed = getTrashedTask(projectPath, taskNumber);
  if (!trashed) return { success: false, error: 'No such task in the trash' };
  const ref = trashRef(taskNumber);
  const pinned = await gitOk(['rev-parse', '--verify', '--quiet', ref], projectPath);

  if (trashed.branch && !(await branchExists(projectPath, trashed.branch)) && pinned) {
    const tip = trashed.trashedChanges ? `${pinned}^` : pinned;
    await execGit(['branch', trashed.branch, tip], projectPath);
  }

  markTaskRestored(projectPath, taskNumber);
  const result: TaskRestoreResult = { success: true };

  if (trashed.worktreePath && trashed.branch && (await branchExists(projectPath, trashed.branch))) {
    const recovered = await recoverTaskWorktree(projectPath, taskNumber);
    if (!recovered.success) {
      trashLog.warn('restored without a worktree', { taskNumber, error: recovered.error });
      if (trashed.trashedChanges) result.changesAt = ref;
    } else {
      result.worktreePath = recovered.worktreePath;
      if (trashed.trashedChanges && !(await applyChanges(recovered.worktreePath!, trashed.trashedChanges))) {
        result.changesAt = ref;
      }
    }
  } else if (trashed.trashedChanges) {
    result.changesAt = ref;
  }

  if (!result.changesAt && pinned) await gitOk(['update-ref', '-d', ref], projectPath);
  return result;
}

/** Only onto the HEAD the changes were saved over: on any other, they would undo whatever moved it. */
async function applyChanges(worktreePath: string, changes: string): Promise<boolean> {
  const head = await gitOk(['rev-parse', 'HEAD'], worktreePath);
  const parent = await gitOk(['rev-parse', `${changes}^`], worktreePath);
  if (!head || head !== parent) return false;
  await execGit(['read-tree', '--reset', '-u', changes], worktreePath);
  await execGit(['reset', '-q'], worktreePath);
  return true;
}

/**
 * Deletes a trashed task for good. Its branch goes too when `deleteBranch`,
 * or when nothing on it is unmerged; otherwise it is left as a plain branch.
 */
export async function purgeTask(
  projectPath: string,
  taskNumber: number,
  { deleteBranch }: { deleteBranch: boolean },
): Promise<TaskPurgeResult> {
  const trashed = getTrashedTask(projectPath, taskNumber);
  if (!trashed) return { success: false, error: 'No such task in the trash' };

  await endTaskSessions(projectPath, taskNumber);

  let branchKept: string | undefined;
  const branch = trashed.branch;
  if (branch && !(await getTask(projectPath, branch)) && (await branchExists(projectPath, branch))) {
    const [unmerged] = await unmergedCommits(projectPath, branch, trashed.mergeTarget);
    if (deleteBranch || unmerged === 0) {
      if ((await gitOk(['branch', '-D', branch], projectPath)) === null) branchKept = branch;
    } else {
      branchKept = branch;
    }
  }
  await gitOk(['update-ref', '-d', trashRef(taskNumber)], projectPath);

  if (trashed.worktreePath) {
    await clearDiffNotes(trashed.worktreePath);
    await clearDiffFolds(trashed.worktreePath);
    await deleteWorktreeDiffLenses(projectPath, trashed.worktreePath);
  }
  const deleted = await deleteTaskByNumber(projectPath, taskNumber);
  if (deleted.success) {
    typedPush('work:gone', { projectPath, taskNumber });
    await cleanupAttachments(projectPath, extractAttachmentPaths(trashed.prompt));
  }
  return { ...deleted, ...(branchKept && { branchKept }) };
}

export function expired(trashedAt: string, now: number): boolean {
  return now - Date.parse(trashedAt) > TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
}
