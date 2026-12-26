/** What trashing a task puts at risk. */
export interface TaskTrashRisk {
  branch?: string;
  /** What `unmergedCommits` counts against: the default diff base, else the merge target, else HEAD. */
  base?: string;
  /** Null when git could not say. */
  unmergedCommits: number | null;
  /** Null when git could not say. */
  uncommittedFiles: number | null;
  /** The folder recorded as the task's worktree, when it is not one and so stays where it is. */
  worktreeKept?: string;
  descriptionLength: number;
}

export interface TaskTrashResult {
  success: boolean;
  error?: string;
  trashed?: boolean;
  taskNumber?: number;
  branch?: string;
  /** Kept until the task is deleted for good. */
  branchKept?: boolean;
  /** Null when git could not say. */
  unmergedCommits?: number | null;
  /** Saved as a commit, and put back in the worktree on restore. Null when git could not count them. */
  uncommittedFiles?: number | null;
  worktreeTrashed?: string;
  /** The folder recorded as the task's worktree, when it is not one and so was left where it is. */
  worktreeKept?: string;
  restore?: string;
}

export interface TaskRestoreResult {
  success: boolean;
  error?: string;
  worktreePath?: string;
  /** Set when the saved changes could not be put back, and are left at this ref. */
  changesAt?: string;
}

export interface TaskPurgeResult {
  success: boolean;
  error?: string;
  /** A branch with unmerged commits a retention purge left in place. */
  branchKept?: string;
}

export interface TrashedTaskSummary {
  projectPath: string;
  taskNumber: number;
  name: string;
  branch?: string;
  trashedAt: string;
}

export interface TrashedChatSummary {
  id: string;
  title: string;
  /** Set for a project's own chat; Chat's conversations have none. */
  projectPath?: string;
  trashedAt: string;
  messages: number;
}

export interface TrashContents {
  tasks: TrashedTaskSummary[];
  chats: TrashedChatSummary[];
  retentionDays: number;
}
