import type { TaskStatus } from './db/repos/taskRepo';

export interface TaskMetadata {
  taskNumber: number;
  branch?: string;
  name: string;
  status: TaskStatus;
  createdAt: string;
  closedAt?: string;
  worktreePath?: string;
  mergeTarget?: string;
  prompt?: string;
  order?: number;
  parentTaskNumber?: number;
  /** The first of `githubPrNumbers`. */
  githubPrNumber?: number;
  /** Every linked pull request, in the order they were linked. */
  githubPrNumbers?: number[];
  githubIssueNumber?: number;
  linearIssueId?: string;
  /** `ENG-123`. Stored so a badge can render it without asking Linear. */
  linearIssueIdentifier?: string;
  /**
   * The branch name the task should start on — Linear's suggestion for the
   * issue it came from. Read at start time, so starting costs no round trip and
   * works offline. Provider-neutral: nothing about it is Linear's.
   */
  suggestedBranch?: string;
  /** What the task last opened as. Its hooks are that surface's. */
  surface?: 'terminal' | 'chat';
  /** The automation run whose agent or command created it. */
  createdByRun?: string;
  /** The automation run whose agent or command started it. */
  startedByRun?: string;
}

export type TaskWithWorkspace = TaskMetadata;
