/**
 * Task lifecycle operations that orchestrate across task metadata, worktrees, and hooks.
 * Extracted from IPC handlers to keep handlers as thin one-liner delegations.
 */

import * as fs from 'node:fs/promises';
import {
  getProjectTasks,
  getTaskByNumber,
  getNextTaskNumber,
  createTask,
  setTaskStatus,
  setTaskDescription,
  getProjectTaskPrompts,
  reorderTask,
  type TaskStatus,
  type TaskMetadata,
} from './db';
import { NAMED_AGENT_IDS, NAMED_AGENTS } from './agents/registry';
import { listWorktrees, startTask } from './worktree';
import type { TaskWithWorkspace, TaskWorktreeResult, WorktreeInfo } from './types';
import { getCachedHealth } from './healthCheck';
import { endSessions } from './ouid/sessions';
import { getLogger } from './logger';
import { deleteOrphanedAttachments, extractAttachmentPaths } from './attachments';

const taskLog = getLogger().scope('task');

/**
 * Remove attachment files referenced by `candidatePaths` that no task
 * description in the project still references, trashed tasks' included.
 * Attachments live under userData, shared by every project's tasks, and a
 * chip can be copy-pasted from one task to another inside a project.
 */
export async function cleanupAttachments(projectPath: string, candidatePaths: readonly string[]): Promise<void> {
  if (candidatePaths.length === 0) return;
  const stillReferenced = new Set(getProjectTaskPrompts(projectPath).flatMap((p) => extractAttachmentPaths(p)));
  await deleteOrphanedAttachments(candidatePaths.filter((p) => !stillReferenced.has(p)));
}

/**
 * Update a task's description and sweep any attachment files the edit
 * dropped. A path is treated as an orphan only if no other task in the
 * project still references it — chips can be copy-pasted between tasks.
 */
export async function updateTaskDescription(
  projectPath: string,
  taskNumber: number,
  description: string,
): Promise<{ success: boolean; error?: string }> {
  const previous = await getTaskByNumber(projectPath, taskNumber);
  const result = await setTaskDescription(projectPath, taskNumber, description);
  if (!result.success) return result;

  const oldPaths = extractAttachmentPaths(previous?.prompt);
  if (oldPaths.length === 0) return result;
  const newPaths = new Set(extractAttachmentPaths(description));
  const removed = oldPaths.filter((p) => !newPaths.has(p));
  await cleanupAttachments(projectPath, removed);
  return result;
}

/**
 * Begin a task: create its worktree and move it to in_progress.
 * Unified entry point for both UI (kanban drag) and CLI (task start).
 */
export async function beginTask(
  projectPath: string,
  taskNumber: number,
  branchName?: string,
): Promise<TaskWorktreeResult> {
  let baseBranch: string | undefined;
  const task = await getTaskByNumber(projectPath, taskNumber);
  if (task?.parentTaskNumber) {
    const parent = await getTaskByNumber(projectPath, task.parentTaskNumber);
    if (parent?.branch) {
      baseBranch = parent.branch;
    } else {
      taskLog.warn('parent task or branch missing, falling back to HEAD', {
        taskNumber,
        parentTaskNumber: task.parentTaskNumber,
      });
    }
  }

  const result = await startTask(projectPath, taskNumber, branchName, baseBranch);
  if (!result.success) return result;

  // Move to in_progress if currently todo (startTask doesn't change status)
  if (task?.status === 'todo') {
    const statusResult = await setTaskStatus(projectPath, taskNumber, 'in_progress');
    if (!statusResult.success) {
      taskLog.error('beginTask: failed to set status', { taskNumber, error: statusResult.error });
    }
  }

  // Surface a non-fatal warning if no supported coding agent is on PATH. The
  // kanban / open terminal handlers route these to a one-time toast.
  const health = getCachedHealth();
  if (health && !NAMED_AGENT_IDS.some((id) => health[id])) {
    const names = Object.values(NAMED_AGENTS).map(({ label, site }) => (site ? `${label} (${site})` : label));
    const anyOfThem = new Intl.ListFormat('en', { type: 'disjunction' }).format(names);
    result.warnings = [
      ...(result.warnings ?? []),
      `No coding agent found on PATH. Install ${anyOfThem} to use AI workflows in this terminal.`,
    ];
  }

  return result;
}

/**
 * Create a new TODO task that will branch from an existing task's branch when started.
 */
export async function createBranchFromTask(
  projectPath: string,
  parentTaskNumber: number,
  name?: string,
): Promise<TaskWorktreeResult> {
  const parent = await getTaskByNumber(projectPath, parentTaskNumber);
  if (!parent) return { success: false, error: 'Parent task not found' };
  if (!parent.branch) return { success: false, error: 'Parent task has no branch' };

  const taskNumber = await getNextTaskNumber(projectPath);
  const displayName = name || 'Untitled';
  const task = await createTask(projectPath, taskNumber, displayName, {
    status: 'todo',
    parentTaskNumber,
    mergeTarget: parent.branch,
  });
  return { success: true, task };
}

/** What a move to Done does with the sessions on the task: ends all but these, or leaves them until its hook has started. */
export type DoneSessions = { keep: string[] } | 'after-hook';

/** Not awaited, since a chat takes a moment to go and its move is already made. */
function endDoneSessions(projectPath: string, taskNumber: number, sessions: DoneSessions): void {
  if (sessions === 'after-hook') return;
  void endSessions({ projectPath, taskNumber }, sessions.keep).catch((error: unknown) =>
    taskLog.error('could not end the sessions of a done task', { taskNumber, error: String(error) }),
  );
}

/**
 * Set task status. Hooks are handled by the renderer (shown in a terminal).
 */
export async function setTaskStatusWithHooks(
  projectPath: string,
  taskNumber: number,
  status: TaskStatus,
  sessions: DoneSessions = { keep: [] },
): Promise<{ success: boolean; error?: string }> {
  const before = await getTaskByNumber(projectPath, taskNumber);
  const result = await setTaskStatus(projectPath, taskNumber, status);
  if (result.success && status === 'done' && before?.status !== 'done') {
    endDoneSessions(projectPath, taskNumber, sessions);
  }
  if (!result.success) {
    taskLog.error('setStatus failed', { taskNumber, status, error: result.error });
  }
  return result;
}

/**
 * Reorder task (status + position). Hooks are handled by the renderer (shown in a terminal).
 */
export async function reorderTaskWithHooks(
  projectPath: string,
  taskNumber: number,
  newStatus: TaskStatus,
  targetIndex: number,
  sessions: DoneSessions = { keep: [] },
): Promise<{ success: boolean; error?: string }> {
  const before = await getTaskByNumber(projectPath, taskNumber);
  const result = await reorderTask(projectPath, taskNumber, newStatus, targetIndex);
  if (result.success && newStatus === 'done' && before?.status !== 'done') {
    endDoneSessions(projectPath, taskNumber, sessions);
  }
  if (!result.success) {
    taskLog.error('reorder failed', { taskNumber, status: newStatus, error: result.error });
  }
  return result;
}

/** A stored task plus its resolved worktree, in the shape the renderer takes. */
function toTaskWithWorkspace(task: TaskMetadata, worktree: WorktreeInfo | undefined): TaskWithWorkspace {
  return { ...task, worktreePath: worktree?.path || task.worktreePath };
}

/**
 * Get all tasks with their resolved worktree paths.
 */
export async function getTasksWithWorkspaces(projectPath: string): Promise<TaskWithWorkspace[]> {
  const worktrees = await listWorktrees(projectPath);
  const tasks = await getProjectTasks(projectPath);
  const worktreeMap = new Map(worktrees.map((wt) => [wt.branch, wt]));

  return tasks.map((task) => toTaskWithWorkspace(task, task.branch ? worktreeMap.get(task.branch) : undefined));
}

/**
 * Get a single task with its resolved worktree path. Only a stored path that
 * is gone asks git where the branch is checked out.
 */
export async function getTaskWithWorkspace(projectPath: string, taskNumber: number): Promise<TaskWithWorkspace | null> {
  const task = await getTaskByNumber(projectPath, taskNumber);
  if (!task) return null;
  if (!task.branch || (task.worktreePath && (await pathExists(task.worktreePath)))) {
    return toTaskWithWorkspace(task, undefined);
  }
  const worktrees = await listWorktrees(projectPath);
  return toTaskWithWorkspace(task, task.branch ? worktrees.find((w) => w.branch === task.branch) : undefined);
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
