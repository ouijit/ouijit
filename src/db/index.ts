/**
 * SQLite-backed storage layer.
 *
 * Exports async wrapper functions that match the exact signatures of the old
 * JSON-based modules (taskMetadata.ts, projectSettings.ts, scanner.ts).
 * Callers just change their import path — no other code changes needed.
 */

import * as path from 'node:path';
import { getDatabase, isDatabaseOpen, _initTestDatabase } from './database';
import { ProjectRepo } from './repos/projectRepo';
import { TaskRepo, type TaskStatus, type TaskRow } from './repos/taskRepo';
import { HookRepo, type HookType } from './repos/hookRepo';
import { GlobalSettingsRepo } from './repos/globalSettingsRepo';
import { ScriptRepo, type ScriptRow } from './repos/scriptRepo';
import { ReviewDraftRepo, type ReviewDraftRow } from './repos/reviewDraftRepo';
import { LinearDraftRepo, type LinearDraftRow } from './repos/linearDraftRepo';
import { DiffLensRepo, type DiffLensRow } from './repos/diffLensRepo';
import { worktreeKeyPrefix } from '../lens/subjectKeys';
import { DiffNoteRepo, type DiffNoteRow } from './repos/diffNoteRepo';
import { AutomationRepo } from './repos/automationRepo';
import { ChatRepo } from './repos/chatRepo';
import { DiffFoldRepo, type DiffFoldRow } from './repos/diffFoldRepo';
import type { ProjectSettings, ScriptHook } from '../projectSettings';
import type { TaskMetadata } from '../taskTypes';
import { SANDBOXABLE_HOOK_TYPES, isSandboxProviderId } from '../sandbox/types';
import { getLogger } from '../logger';
import { taskEvents } from '../taskEvents';

const dbLog = getLogger().scope('db');

// ── Re-exports ───────────────────────────────────────────────────────
export type { TaskStatus } from './repos/taskRepo';
export type { HookType } from './repos/hookRepo';
export type { TaskMetadata } from '../taskTypes';

// ── Lazy singleton repos ─────────────────────────────────────────────

let projectRepo: ProjectRepo | null = null;
let taskRepo: TaskRepo | null = null;
let hookRepo: HookRepo | null = null;
let globalSettingsRepo: GlobalSettingsRepo | null = null;
let scriptRepo: ScriptRepo | null = null;
let reviewDraftRepo: ReviewDraftRepo | null = null;
let linearDraftRepo: LinearDraftRepo | null = null;
let diffLensRepo: DiffLensRepo | null = null;
let diffNoteRepo: DiffNoteRepo | null = null;
let chatRepo: ChatRepo | null = null;
let automationRepo: AutomationRepo | null = null;
let diffFoldRepo: DiffFoldRepo | null = null;

function repos() {
  if (!taskRepo) {
    const db = getDatabase();
    projectRepo = new ProjectRepo(db);
    taskRepo = new TaskRepo(db);
    hookRepo = new HookRepo(db);
    globalSettingsRepo = new GlobalSettingsRepo(db);
    scriptRepo = new ScriptRepo(db);
    reviewDraftRepo = new ReviewDraftRepo(db);
    linearDraftRepo = new LinearDraftRepo(db);
    diffLensRepo = new DiffLensRepo(db);
    diffNoteRepo = new DiffNoteRepo(db);
    chatRepo = new ChatRepo(db);
    automationRepo = new AutomationRepo(db);
    diffFoldRepo = new DiffFoldRepo(db);
  }
  return {
    projectRepo: projectRepo!,
    taskRepo: taskRepo!,
    hookRepo: hookRepo!,
    globalSettingsRepo: globalSettingsRepo!,
    scriptRepo: scriptRepo!,
    reviewDraftRepo: reviewDraftRepo!,
    linearDraftRepo: linearDraftRepo!,
    diffLensRepo: diffLensRepo!,
    diffNoteRepo: diffNoteRepo!,
    chatRepo: chatRepo!,
    automationRepo: automationRepo!,
    diffFoldRepo: diffFoldRepo!,
  };
}

// ── Test helpers ─────────────────────────────────────────────────────

export function _resetCacheForTesting(): void {
  const db = _initTestDatabase();
  projectRepo = new ProjectRepo(db);
  taskRepo = new TaskRepo(db);
  hookRepo = new HookRepo(db);
  globalSettingsRepo = new GlobalSettingsRepo(db);
  scriptRepo = new ScriptRepo(db);
  reviewDraftRepo = new ReviewDraftRepo(db);
  linearDraftRepo = new LinearDraftRepo(db);
  diffLensRepo = new DiffLensRepo(db);
  diffNoteRepo = new DiffNoteRepo(db);
  chatRepo = new ChatRepo(db);
  automationRepo = new AutomationRepo(db);
  diffFoldRepo = new DiffFoldRepo(db);
}

// ── Row → TaskMetadata conversion ────────────────────────────────────

const STATUS_ORDER: Record<TaskStatus, number> = {
  todo: 0,
  in_progress: 1,
  in_review: 2,
  done: 3,
};

function rowToTask(row: TaskRow): TaskMetadata {
  return {
    taskNumber: row.task_number,
    name: row.name,
    status: row.status,
    createdAt: row.created_at,
    order: row.sort_order,
    ...(row.branch && { branch: row.branch }),
    ...(row.closed_at && { closedAt: row.closed_at }),
    ...(row.worktree_path && { worktreePath: row.worktree_path }),
    ...(row.merge_target && { mergeTarget: row.merge_target }),
    ...(row.prompt && { prompt: row.prompt }),
    ...(row.parent_task_number != null && { parentTaskNumber: row.parent_task_number }),
    // `!= null` rather than truthiness: the conditional-spread style above
    // drops a 0, and nothing guarantees these numbers stay 1-based.
    ...(row.github_pr_number != null && {
      githubPrNumber: row.github_pr_number,
      githubPrNumbers: JSON.parse(row.pull_requests) as number[],
    }),
    ...(row.github_issue_number != null && { githubIssueNumber: row.github_issue_number }),
    ...(row.linear_issue_id && { linearIssueId: row.linear_issue_id }),
    ...(row.linear_issue_identifier && { linearIssueIdentifier: row.linear_issue_identifier }),
    ...(row.suggested_branch && { suggestedBranch: row.suggested_branch }),
    ...(row.surface && { surface: row.surface }),
    ...(row.created_by_run && { createdByRun: row.created_by_run }),
    ...(row.started_by_run && { startedByRun: row.started_by_run }),
  };
}

// ── Ensure project exists (auto-create) ──────────────────────────────

function ensureProject(projectPath: string): void {
  const { projectRepo: pr } = repos();
  if (!pr.getByPath(projectPath)) {
    const name = projectPath.split('/').pop() || projectPath;
    pr.add(projectPath, name);
  }
}

// ── Task metadata functions (match taskMetadata.ts signatures) ───────

export async function getProjectTasks(projectPath: string): Promise<TaskMetadata[]> {
  const { taskRepo: tr } = repos();
  const rows = tr.getAllForProject(projectPath);
  return rows.map(rowToTask).sort((a, b) => {
    const statusA = STATUS_ORDER[a.status];
    const statusB = STATUS_ORDER[b.status];
    if (statusA !== statusB) return statusA - statusB;
    const orderA = a.order ?? Number.MAX_SAFE_INTEGER;
    const orderB = b.order ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export async function getTask(projectPath: string, branch: string): Promise<TaskMetadata | null> {
  const { taskRepo: tr } = repos();
  const row = tr.getByBranch(projectPath, branch);
  return row ? rowToTask(row) : null;
}

export async function getTaskByNumber(projectPath: string, taskNumber: number): Promise<TaskMetadata | null> {
  const { taskRepo: tr } = repos();
  const row = tr.getByTaskNumber(projectPath, taskNumber);
  return row ? rowToTask(row) : null;
}

/** False once it is in the trash or deleted. */
export function taskExists(projectPath: string, taskNumber: number): boolean {
  return !!repos().taskRepo.getByTaskNumber(projectPath, taskNumber);
}

/** In the trash or not. */
export function taskNumberOfWorktree(projectPath: string, worktreePath: string): number | null {
  return repos().taskRepo.getAnyByWorktree(projectPath, worktreePath)?.task_number ?? null;
}

export interface TrashedTask extends TaskMetadata {
  projectPath: string;
  trashedAt: string;
  trashedChanges?: string;
}

function rowToTrashedTask(row: TaskRow): TrashedTask {
  return {
    ...rowToTask(row),
    projectPath: row.project_path,
    trashedAt: row.trashed_at!,
    ...(row.trashed_changes && { trashedChanges: row.trashed_changes }),
  };
}

export function getTrashedTasks(): TrashedTask[] {
  return repos().taskRepo.getTrashed().map(rowToTrashedTask);
}

export function getTrashedTask(projectPath: string, taskNumber: number): TrashedTask | null {
  const row = repos().taskRepo.getAnyByTaskNumber(projectPath, taskNumber);
  return row?.trashed_at ? rowToTrashedTask(row) : null;
}

/** Its chats go to the trash with it. */
export function markTaskTrashed(projectPath: string, taskNumber: number, changes: string | null): string {
  const at = new Date().toISOString();
  const { taskRepo: tr, chatRepo: cr } = repos();
  getDatabase().transaction(() => {
    tr.trash(projectPath, taskNumber, at, changes);
    cr.trashForTask(projectPath, taskNumber, at);
  })();
  return at;
}

export function markTaskRestored(projectPath: string, taskNumber: number): void {
  const { taskRepo: tr, chatRepo: cr } = repos();
  getDatabase().transaction(() => {
    tr.restore(projectPath, taskNumber);
    cr.restoreForTask(projectPath, taskNumber);
  })();
}

export function getProjectTaskPrompts(projectPath: string): (string | null)[] {
  return repos().taskRepo.getAllPrompts(projectPath);
}

/** The task whose worktree holds `dir`. Undefined, rather than a throw, until the database is open. */
export function getTaskHoldingPath(dir: string): { projectPath: string; worktreePath: string } | undefined {
  if (!isDatabaseOpen()) return undefined;
  const row = repos().taskRepo.getByWorktreeDir(dir);
  return row?.worktree_path ? { projectPath: row.project_path, worktreePath: row.worktree_path } : undefined;
}

export async function setTaskProtectedRefs(
  projectPath: string,
  taskNumber: number,
  refs: Record<string, string>,
): Promise<void> {
  repos().taskRepo.updateProtectedRefs(projectPath, taskNumber, JSON.stringify(refs));
}

/** Undefined for a task started before Ouijit recorded them, and until the database is open. */
export function getTaskProtectedRefs(projectPath: string, branch: string): Record<string, string> | undefined {
  if (!isDatabaseOpen()) return undefined;
  const json = repos().taskRepo.getByBranch(projectPath, branch)?.protected_refs;
  return json ? (JSON.parse(json) as Record<string, string>) : undefined;
}

export async function getNextTaskNumber(projectPath: string): Promise<number> {
  ensureProject(projectPath);
  const { taskRepo: tr } = repos();
  return tr.getNextTaskNumber(projectPath);
}

export async function createTask(
  projectPath: string,
  taskNumber: number,
  name: string,
  options?: {
    branch?: string;
    status?: TaskStatus;
    mergeTarget?: string;
    prompt?: string;
    worktreePath?: string;
    parentTaskNumber?: number;
    githubPrNumber?: number;
    githubIssueNumber?: number;
    linearIssueId?: string;
    linearIssueIdentifier?: string;
    suggestedBranch?: string;
  },
): Promise<TaskMetadata> {
  ensureProject(projectPath);
  const { taskRepo: tr } = repos();

  // Idempotent: an existing task is returned rather than replaced.
  const existing = tr.getAnyByTaskNumber(projectPath, taskNumber);
  if (existing) return rowToTask(existing);

  const row = tr.create(projectPath, taskNumber, name, options);
  return rowToTask(row);
}

export async function setTaskStatus(
  projectPath: string,
  taskNumber: number,
  status: TaskStatus,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    const row = tr.getByTaskNumber(projectPath, taskNumber);
    if (!row) return { success: false, error: 'Task not found' };

    tr.updateStatus(projectPath, taskNumber, status);
    if (row.status !== status) taskEvents.emit('status', { projectPath, taskNumber, from: row.status, to: status });
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function setTaskMergeTarget(
  projectPath: string,
  taskNumber: number,
  mergeTarget: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    const row = tr.getByTaskNumber(projectPath, taskNumber);
    if (!row) return { success: false, error: 'Task not found' };

    tr.updateMergeTarget(projectPath, taskNumber, mergeTarget);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function setTaskSurface(
  projectPath: string,
  taskNumber: number,
  surface: 'terminal' | 'chat',
): Promise<{ success: boolean; error?: string }> {
  const { taskRepo: tr } = repos();
  if (!tr.getByTaskNumber(projectPath, taskNumber)) return { success: false, error: 'Task not found' };
  tr.updateSurface(projectPath, taskNumber, surface);
  return { success: true };
}

/** A task an automation run created or started records that run. */
export function setTaskRun(projectPath: string, taskNumber: number, how: 'created' | 'started', runId: string): void {
  repos().taskRepo.setRun(projectPath, taskNumber, how === 'created' ? 'created_by_run' : 'started_by_run', runId);
}

export async function setTaskParent(
  projectPath: string,
  taskNumber: number,
  parentTaskNumber: number | null,
  mergeTarget?: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    const row = tr.getByTaskNumber(projectPath, taskNumber);
    if (!row) return { success: false, error: 'Task not found' };

    if (parentTaskNumber === taskNumber) return { success: false, error: 'Task cannot be its own parent' };

    // Prevent cycles: walk up from proposed parent to root
    if (parentTaskNumber != null) {
      let current: number | null = parentTaskNumber;
      const visited = new Set<number>();
      while (current != null) {
        if (current === taskNumber) return { success: false, error: 'Cannot create a cycle' };
        if (visited.has(current)) break;
        visited.add(current);
        const parentRow = tr.getByTaskNumber(projectPath, current);
        current = parentRow?.parent_task_number ?? null;
      }
    }

    tr.updateParentTaskNumber(projectPath, taskNumber, parentTaskNumber);
    // Always update mergeTarget to prevent stale values from a previous parent
    tr.updateMergeTarget(projectPath, taskNumber, mergeTarget ?? null);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function clearParentReferences(projectPath: string, parentTaskNumber: number): Promise<void> {
  const { taskRepo: tr } = repos();
  tr.clearParentReferences(projectPath, parentTaskNumber);
}

export async function setTaskWorktreePath(
  projectPath: string,
  taskNumber: number,
  worktreePath: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    const row = tr.getByTaskNumber(projectPath, taskNumber);
    if (!row) return { success: false, error: 'Task not found' };

    tr.updateWorktreePath(projectPath, taskNumber, worktreePath);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function setTaskBranch(
  projectPath: string,
  taskNumber: number,
  branch: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    const row = tr.getByTaskNumber(projectPath, taskNumber);
    if (!row) return { success: false, error: 'Task not found' };

    tr.updateBranch(projectPath, taskNumber, branch);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function setTaskName(
  projectPath: string,
  taskNumber: number,
  name: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    const row = tr.getByTaskNumber(projectPath, taskNumber);
    if (!row) return { success: false, error: 'Task not found' };

    tr.updateName(projectPath, taskNumber, name);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function setTaskDescription(
  projectPath: string,
  taskNumber: number,
  description: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    const row = tr.getByTaskNumber(projectPath, taskNumber);
    if (!row) return { success: false, error: 'Task not found' };

    tr.updatePrompt(projectPath, taskNumber, description || null);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

/**
 * Separate from the issue link because the two are set at different points in a
 * task's life — the issue when the task is created from one, the PR when one is
 * opened or detected.
 */
/** Adds to the pull requests the task already has. */
export async function addTaskGithubPr(
  projectPath: string,
  taskNumber: number,
  prNumber: number,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    if (!tr.getByTaskNumber(projectPath, taskNumber)) return { success: false, error: 'Task not found' };
    tr.addPullRequest(projectPath, taskNumber, prNumber);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function removeTaskGithubPr(
  projectPath: string,
  taskNumber: number,
  prNumber: number,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    if (!tr.getByTaskNumber(projectPath, taskNumber)) return { success: false, error: 'Task not found' };
    if (!tr.removePullRequest(projectPath, taskNumber, prNumber)) {
      return { success: false, error: `Pull request #${prNumber} is not linked to task #${taskNumber}` };
    }
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function claimTaskGithubPr(projectPath: string, taskNumber: number, prNumber: number): Promise<boolean> {
  const { taskRepo: tr } = repos();
  return tr.claimGithubPrNumber(projectPath, taskNumber, prNumber);
}

/** All three Linear fields move together; null clears them. */
export async function setTaskLinearIssue(
  projectPath: string,
  taskNumber: number,
  issue: { id: string; identifier: string; suggestedBranch?: string } | null,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    if (!tr.getByTaskNumber(projectPath, taskNumber)) return { success: false, error: 'Task not found' };
    tr.updateLinearIssue(projectPath, taskNumber, issue);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function setTaskGithubIssue(
  projectPath: string,
  taskNumber: number,
  issueNumber: number | null,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    if (!tr.getByTaskNumber(projectPath, taskNumber)) return { success: false, error: 'Task not found' };
    tr.updateGithubIssueNumber(projectPath, taskNumber, issueNumber);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

// ── Review drafts ────────────────────────────────────────────────────

export type { ReviewDraftRow } from './repos/reviewDraftRepo';

export async function getReviewDrafts(projectPath: string, prNumber: number): Promise<ReviewDraftRow[]> {
  const { reviewDraftRepo: rr } = repos();
  return rr.getForPr(projectPath, prNumber);
}

export async function getReviewDraft(id: string): Promise<ReviewDraftRow | undefined> {
  const { reviewDraftRepo: rr } = repos();
  return rr.get(id);
}

export async function saveReviewDraft(
  row: Omit<ReviewDraftRow, 'created_at' | 'origin'> & { created_at?: string; origin?: string },
): Promise<ReviewDraftRow> {
  const { reviewDraftRepo: rr } = repos();
  return rr.save(row);
}

export async function reanchorReviewDraft(id: string, startLine: number, line: number, headSha: string): Promise<void> {
  const { reviewDraftRepo: rr } = repos();
  rr.reanchor(id, startLine, line, headSha);
}

export async function deleteReviewDraft(id: string): Promise<void> {
  const { reviewDraftRepo: rr } = repos();
  rr.delete(id);
}

export async function getReviewDraftCounts(projectPath: string): Promise<Record<number, number>> {
  const { reviewDraftRepo: rr } = repos();
  return Object.fromEntries(rr.countsByPr(projectPath));
}

// ── Linear comment drafts ────────────────────────────────────────────

export type { LinearDraftRow } from './repos/linearDraftRepo';

export async function getLinearDrafts(projectPath: string, issueId?: string): Promise<LinearDraftRow[]> {
  const { linearDraftRepo: lr } = repos();
  return issueId ? lr.getForIssue(projectPath, issueId) : lr.getForProject(projectPath);
}

export async function findLinearDraft(projectPath: string, id: string): Promise<LinearDraftRow | undefined> {
  return repos().linearDraftRepo.find(projectPath, id);
}

export async function saveLinearDraft(
  row: Omit<LinearDraftRow, 'created_at' | 'origin' | 'project_path' | 'issue_id'> & {
    projectPath: string;
    issueId: string;
    origin?: string;
  },
): Promise<LinearDraftRow> {
  const { linearDraftRepo: lr } = repos();
  return lr.save({
    id: row.id,
    project_path: row.projectPath,
    issue_id: row.issueId,
    body: row.body,
    ...(row.origin ? { origin: row.origin } : {}),
  });
}

export async function deleteLinearDraft(id: string): Promise<void> {
  const { linearDraftRepo: lr } = repos();
  lr.delete(id);
}

// ── Diff notes ───────────────────────────────────────────────────────

export type { DiffNoteRow } from './repos/diffNoteRepo';

export async function getDiffNotes(worktreePath: string): Promise<DiffNoteRow[]> {
  const { diffNoteRepo: dr } = repos();
  return dr.getForWorktree(worktreePath);
}

export async function saveDiffNote(row: DiffNoteRow): Promise<void> {
  const { diffNoteRepo: dr } = repos();
  dr.save(row);
}

export async function deleteDiffNote(id: string): Promise<void> {
  const { diffNoteRepo: dr } = repos();
  dr.delete(id);
}

export async function deleteDiffNotes(ids: readonly string[]): Promise<void> {
  const { diffNoteRepo: dr } = repos();
  dr.deleteMany(ids);
}

export async function moveDiffNote(id: string, startLine: number, line: number): Promise<void> {
  const { diffNoteRepo: dr } = repos();
  dr.move(id, startLine, line);
}

export async function clearDiffNotes(worktreePath: string): Promise<void> {
  const { diffNoteRepo: dr } = repos();
  dr.deleteForWorktree(worktreePath);
}

// ── Diff folds ───────────────────────────────────────────────────────

export async function getDiffFolds(worktreePath: string): Promise<DiffFoldRow[]> {
  return repos().diffFoldRepo.getForWorktree(worktreePath);
}

export async function applyDiffFolds(
  worktreePath: string,
  removed: readonly string[],
  added: readonly DiffFoldRow[],
): Promise<void> {
  repos().diffFoldRepo.apply(worktreePath, removed, added);
}

export async function clearDiffFolds(worktreePath: string): Promise<void> {
  repos().diffFoldRepo.deleteForWorktree(worktreePath);
}

// ── Lenses ───────────────────────────────────────────────────────────

export type { DiffLensRow } from './repos/diffLensRepo';

/** The groups of every lens written over the worktree, one per comparison. */
export async function getWorktreeLensGroups(worktreePath: string): Promise<string[]> {
  return repos().diffLensRepo.groupsUnderKeyPrefix(worktreeKeyPrefix(worktreePath));
}

export async function getDiffLens(projectPath: string, subjectKey: string): Promise<DiffLensRow | undefined> {
  const { diffLensRepo: dl } = repos();
  return dl.get(projectPath, subjectKey);
}

export async function saveDiffLens(
  projectPath: string,
  subjectKey: string,
  pin: string,
  groups: string,
  lens: { id: string; name: string } | null,
  omitted?: number,
): Promise<void> {
  const { diffLensRepo: dl } = repos();
  dl.save(projectPath, subjectKey, pin, groups, lens, omitted);
}

export async function deleteWorktreeDiffLenses(projectPath: string, worktreePath: string): Promise<void> {
  const { diffLensRepo: dl } = repos();
  dl.deleteByKeyPrefix(projectPath, worktreeKeyPrefix(worktreePath));
}

export async function startDiffLensRun(projectPath: string, subjectKey: string, lensId: string): Promise<void> {
  const { diffLensRepo: dl } = repos();
  dl.startRun(projectPath, subjectKey, lensId);
}

export async function endDiffLensRun(projectPath: string, subjectKey: string): Promise<void> {
  const { diffLensRepo: dl } = repos();
  dl.endRun(projectPath, subjectKey);
}

export async function deleteDiffLens(projectPath: string, subjectKey: string): Promise<{ success: boolean }> {
  const { diffLensRepo: dl } = repos();
  dl.delete(projectPath, subjectKey);
  return { success: true };
}

export async function deleteTaskByNumber(
  projectPath: string,
  taskNumber: number,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr, chatRepo: cr } = repos();
    tr.delete(projectPath, taskNumber);
    cr.deleteForTask(projectPath, taskNumber);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

export async function reorderTask(
  projectPath: string,
  taskNumber: number,
  newStatus: TaskStatus,
  targetIndex: number,
): Promise<{ success: boolean; error?: string }> {
  try {
    const { taskRepo: tr } = repos();
    const row = tr.getByTaskNumber(projectPath, taskNumber);
    if (!row) return { success: false, error: 'Task not found' };

    tr.reorder(projectPath, taskNumber, newStatus, targetIndex);
    if (row.status !== newStatus) {
      taskEvents.emit('status', { projectPath, taskNumber, from: row.status, to: newStatus });
    }
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

// ── Project settings functions (match projectSettings.ts signatures) ─

export async function getProjectSettings(projectPath: string): Promise<ProjectSettings> {
  const { hookRepo: hr } = repos();
  const hookRows = hr.getForProject(projectPath);

  const hooks: ProjectSettings['hooks'] = {};
  for (const row of hookRows) {
    hooks[row.type as keyof typeof hooks] = {
      id: row.id,
      type: row.type,
      name: row.name,
      command: row.command,
      restartIfRunning: row.restart_if_running === 1,
      ...(row.description && { description: row.description }),
      ...(isSandboxProviderId(row.sandbox) && { sandbox: row.sandbox }),
    } as ScriptHook;
  }

  return {
    customCommands: [],
    hooks,
  };
}

export async function getHooks(projectPath: string): Promise<{
  start?: ScriptHook;
  continue?: ScriptHook;
  run?: ScriptHook;
  review?: ScriptHook;
  done?: ScriptHook;
  editor?: ScriptHook;
}> {
  const settings = await getProjectSettings(projectPath);
  return settings.hooks || {};
}

export async function getHook(projectPath: string, hookType: HookType): Promise<ScriptHook | undefined> {
  const hooks = await getHooks(projectPath);
  return hooks[hookType];
}

export async function saveHook(projectPath: string, hook: ScriptHook): Promise<{ success: boolean }> {
  try {
    ensureProject(projectPath);
    const { hookRepo: hr } = repos();
    hr.save(
      projectPath,
      hook.type as HookType,
      hook.name,
      hook.command,
      hook.id,
      hook.description,
      hook.restartIfRunning,
      SANDBOXABLE_HOOK_TYPES.includes(hook.type) && isSandboxProviderId(hook.sandbox) ? hook.sandbox : null,
    );
    return { success: true };
  } catch (error) {
    dbLog.error('failed to save hook', { error: error instanceof Error ? error.message : String(error) });
    return { success: false };
  }
}

export async function deleteHook(projectPath: string, hookType: HookType): Promise<{ success: boolean }> {
  try {
    const { hookRepo: hr } = repos();
    hr.deleteByType(projectPath, hookType);
    return { success: true };
  } catch (error) {
    dbLog.error('failed to delete hook', { error: error instanceof Error ? error.message : String(error) });
    return { success: false };
  }
}

// ── Project management functions ─────────────────────────────────────

export async function getAllProjects(): Promise<{ path: string; name: string; addedAt: string }[]> {
  const { projectRepo: pr } = repos();
  return pr.getAll().map((row) => ({ path: row.path, name: row.name, addedAt: row.added_at }));
}

export function isProjectRegistered(folderPath: string): boolean {
  return !!repos().projectRepo.getByPath(folderPath);
}

export async function addProject(folderPath: string): Promise<void> {
  const name = path.basename(folderPath);
  const { projectRepo: pr } = repos();
  pr.add(folderPath, name);
}

export async function updateProjectPath(oldPath: string, newPath: string): Promise<void> {
  const { projectRepo: pr } = repos();
  pr.updatePath(oldPath, newPath);
}

export async function setProjectIconColor(projectPath: string, color: string | null): Promise<{ success: boolean }> {
  try {
    const { projectRepo: pr } = repos();
    pr.setIconColor(projectPath, color);
    return { success: true };
  } catch (error) {
    dbLog.error('failed to set project icon color', {
      error: error instanceof Error ? error.message : String(error),
    });
    return { success: false };
  }
}

export async function removeProject(folderPath: string): Promise<{ success: boolean }> {
  const { projectRepo: pr, chatRepo: cr } = repos();
  getDatabase().transaction(() => {
    pr.remove(folderPath);
    // Added back, its task numbers start over at 1.
    cr.unfollowTasksIn(folderPath);
  })();
  return { success: true };
}

export async function reorderProjects(paths: string[]): Promise<{ success: boolean }> {
  try {
    const { projectRepo: pr } = repos();
    pr.reorder(paths);
    return { success: true };
  } catch (error) {
    dbLog.error('failed to reorder projects', { error: error instanceof Error ? error.message : String(error) });
    return { success: false };
  }
}

// ── Global settings functions ────────────────────────────────────────

export async function getGlobalSetting(key: string): Promise<string | undefined> {
  const { globalSettingsRepo: gr } = repos();
  return gr.get(key);
}

export async function setGlobalSetting(key: string, value: string): Promise<{ success: boolean }> {
  try {
    const { globalSettingsRepo: gr } = repos();
    gr.set(key, value);
    return { success: true };
  } catch (error) {
    dbLog.error('failed to set global setting', { key, error: error instanceof Error ? error.message : String(error) });
    return { success: false };
  }
}

export function globalSettingsStartingWith(prefix: string): Array<{ key: string; value: string }> {
  return repos().globalSettingsRepo.startingWith(prefix);
}

export function deleteGlobalSetting(key: string): void {
  repos().globalSettingsRepo.delete(key);
}

// ── Script functions ────────────────────────────────────────────────

export interface Script {
  id: string;
  name: string;
  command: string;
  sortOrder: number;
  restartIfRunning: boolean;
}

function rowToScript(row: ScriptRow): Script {
  return {
    id: row.id,
    name: row.name,
    command: row.command,
    sortOrder: row.sort_order,
    restartIfRunning: row.restart_if_running === 1,
  };
}

export async function getScripts(projectPath: string): Promise<Script[]> {
  const { scriptRepo: sr } = repos();
  return sr.getAll(projectPath).map(rowToScript);
}

export async function saveScript(projectPath: string, script: Script): Promise<{ success: boolean; script?: Script }> {
  try {
    ensureProject(projectPath);
    const { scriptRepo: sr } = repos();
    const row = sr.save(projectPath, script.name, script.command, script.id || undefined, script.restartIfRunning);
    return { success: true, script: rowToScript(row) };
  } catch (error) {
    dbLog.error('failed to save script', { error: error instanceof Error ? error.message : String(error) });
    return { success: false };
  }
}

export async function deleteScript(projectPath: string, scriptId: string): Promise<{ success: boolean }> {
  try {
    const { scriptRepo: sr } = repos();
    sr.delete(projectPath, scriptId);
    return { success: true };
  } catch (error) {
    dbLog.error('failed to delete script', { error: error instanceof Error ? error.message : String(error) });
    return { success: false };
  }
}

export async function reorderScripts(projectPath: string, scriptIds: string[]): Promise<{ success: boolean }> {
  try {
    const { scriptRepo: sr } = repos();
    sr.reorder(projectPath, scriptIds);
    return { success: true };
  } catch (error) {
    dbLog.error('failed to reorder scripts', { error: error instanceof Error ? error.message : String(error) });
    return { success: false };
  }
}

// ── Chat sessions ────────────────────────────────────────────────────

export function getChatRepo(): ChatRepo {
  return repos().chatRepo;
}

export function getAutomationRepo(): AutomationRepo {
  return repos().automationRepo;
}
