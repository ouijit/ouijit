/** What trashing a task puts at risk. */
export interface TaskTrashRisk {
  branch?: string;
  /** What `unmergedCommits` counts against: the default diff base, else the merge target, else HEAD. */
  base?: string;
  unmergedCommits: number;
  uncommittedFiles: number;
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
  unmergedCommits?: number;
  /** Saved as a commit, and put back in the worktree on restore. */
  uncommittedFiles?: number;
  worktreeTrashed?: string;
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
