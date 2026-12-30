import type Database from 'better-sqlite3';

export type TaskStatus = 'todo' | 'in_progress' | 'in_review' | 'done';

export interface TaskRow {
  id: number;
  project_path: string;
  task_number: number;
  name: string;
  status: TaskStatus;
  prompt: string | null;
  branch: string | null;
  worktree_path: string | null;
  merge_target: string | null;
  sort_order: number;
  created_at: string;
  closed_at: string | null;
  parent_task_number: number | null;
  /** The first of `pull_requests`. */
  github_pr_number: number | null;
  /** JSON: the numbers of every linked pull request, in the order they were linked. */
  pull_requests: string;
  github_issue_number: number | null;
  linear_issue_id: string | null;
  linear_issue_identifier: string | null;
  suggested_branch: string | null;
  surface: 'terminal' | 'chat' | null;
  /** JSON: ref name to the SHA it held. */
  protected_refs: string | null;
  trashed_at: string | null;
  /** A commit of the worktree's uncommitted changes when it was trashed, on top of its HEAD then. */
  trashed_changes: string | null;
  /** The automation run whose agent or command created it. */
  created_by_run: string | null;
  /** The automation run whose agent or command started it. */
  started_by_run: string | null;
}

const LIVE = 'trashed_at IS NULL';

const SELECT_TASK = `SELECT tasks.*, (
    SELECT json_group_array(pr_number)
    FROM (SELECT pr_number FROM task_pull_requests WHERE task_id = tasks.id ORDER BY rowid)
  ) AS pull_requests FROM tasks`;

export class TaskRepo {
  constructor(private db: Database.Database) {}

  getAllForProject(projectPath: string): TaskRow[] {
    return this.db
      .prepare(`${SELECT_TASK} WHERE project_path = ? AND ${LIVE} ORDER BY sort_order, id`)
      .all(projectPath) as TaskRow[];
  }

  getTrashed(): TaskRow[] {
    return this.db.prepare(`${SELECT_TASK} WHERE trashed_at IS NOT NULL ORDER BY trashed_at DESC`).all() as TaskRow[];
  }

  /** Every task's description in a project, trashed ones included: a trashed task still holds its attachments. */
  getAllPrompts(projectPath: string): (string | null)[] {
    return (
      this.db.prepare('SELECT prompt FROM tasks WHERE project_path = ?').all(projectPath) as { prompt: string | null }[]
    ).map((row) => row.prompt);
  }

  getByBranch(projectPath: string, branch: string): TaskRow | undefined {
    return this.db
      .prepare(`${SELECT_TASK} WHERE project_path = ? AND branch = ? AND ${LIVE}`)
      .get(projectPath, branch) as TaskRow | undefined;
  }

  /**
   * The task whose worktree is `dir` or holds it. Older versions could record
   * the project folder as a task's worktree, which it never is.
   */
  getByWorktreeDir(dir: string): TaskRow | undefined {
    return this.db
      .prepare(
        `${SELECT_TASK} WHERE ${LIVE} AND worktree_path <> project_path AND (worktree_path = ?
           OR substr(?, 1, length(worktree_path) + 1) = worktree_path || '/')`,
      )
      .get(dir, dir) as TaskRow | undefined;
  }

  getAnyByWorktree(projectPath: string, worktreePath: string): TaskRow | undefined {
    return this.db
      .prepare(`${SELECT_TASK} WHERE project_path = ? AND worktree_path = ? AND worktree_path <> project_path`)
      .get(projectPath, worktreePath) as TaskRow | undefined;
  }

  getByTaskNumber(projectPath: string, taskNumber: number): TaskRow | undefined {
    return this.db
      .prepare(`${SELECT_TASK} WHERE project_path = ? AND task_number = ? AND ${LIVE}`)
      .get(projectPath, taskNumber) as TaskRow | undefined;
  }

  /** Live or trashed. */
  getAnyByTaskNumber(projectPath: string, taskNumber: number): TaskRow | undefined {
    return this.db.prepare(`${SELECT_TASK} WHERE project_path = ? AND task_number = ?`).get(projectPath, taskNumber) as
      | TaskRow
      | undefined;
  }

  trash(projectPath: string, taskNumber: number, at: string, changes: string | null): void {
    this.db
      .prepare('UPDATE tasks SET trashed_at = ?, trashed_changes = ? WHERE project_path = ? AND task_number = ?')
      .run(at, changes, projectPath, taskNumber);
  }

  /** Back at the end of the column it left. */
  restore(projectPath: string, taskNumber: number): void {
    this.db.transaction(() => {
      const row = this.getAnyByTaskNumber(projectPath, taskNumber);
      if (!row) return;
      const maxOrder = this.db
        .prepare(`SELECT MAX(sort_order) as max_order FROM tasks WHERE project_path = ? AND status = ? AND ${LIVE}`)
        .get(projectPath, row.status) as { max_order: number | null };
      this.db
        .prepare('UPDATE tasks SET trashed_at = NULL, trashed_changes = NULL, sort_order = ? WHERE id = ?')
        .run((maxOrder?.max_order ?? -1) + 1, row.id);
    })();
  }

  getNextTaskNumber(projectPath: string): number {
    const counter = this.db
      .prepare('SELECT next_task_number FROM project_counters WHERE project_path = ?')
      .get(projectPath) as { next_task_number: number } | undefined;
    return counter?.next_task_number ?? 1;
  }

  create(
    projectPath: string,
    taskNumber: number,
    name: string,
    options?: {
      status?: TaskStatus;
      branch?: string;
      mergeTarget?: string;
      prompt?: string;
      worktreePath?: string;
      createdAt?: string;
      parentTaskNumber?: number;
      githubPrNumber?: number;
      githubIssueNumber?: number;
      linearIssueId?: string;
      linearIssueIdentifier?: string;
      suggestedBranch?: string;
    },
  ): TaskRow {
    return this.db.transaction(() => {
      const status = options?.status ?? 'in_progress';

      const maxOrder = this.db
        .prepare('SELECT MAX(sort_order) as max_order FROM tasks WHERE project_path = ? AND status = ?')
        .get(projectPath, status) as { max_order: number | null };
      const sortOrder = (maxOrder?.max_order ?? -1) + 1;

      this.db
        .prepare(
          `
        INSERT INTO tasks (project_path, task_number, name, status, prompt, branch, worktree_path, merge_target, sort_order, created_at, parent_task_number, github_pr_number, github_issue_number, linear_issue_id, linear_issue_identifier, suggested_branch)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          projectPath,
          taskNumber,
          name,
          status,
          options?.prompt ?? null,
          options?.branch ?? null,
          options?.worktreePath ?? null,
          options?.mergeTarget ?? null,
          sortOrder,
          options?.createdAt ?? new Date().toISOString(),
          options?.parentTaskNumber ?? null,
          options?.githubPrNumber ?? null,
          options?.githubIssueNumber ?? null,
          options?.linearIssueId ?? null,
          options?.linearIssueIdentifier ?? null,
          options?.suggestedBranch ?? null,
        );
      if (options?.githubPrNumber != null) this.addPullRequest(projectPath, taskNumber, options.githubPrNumber);

      this.db
        .prepare('UPDATE project_counters SET next_task_number = MAX(next_task_number, ? + 1) WHERE project_path = ?')
        .run(taskNumber, projectPath);

      return this.getByTaskNumber(projectPath, taskNumber)!;
    })();
  }

  updateStatus(projectPath: string, taskNumber: number, status: TaskStatus): void {
    this.db.transaction(() => {
      const task = this.getByTaskNumber(projectPath, taskNumber);
      if (!task) return;

      const oldStatus = task.status;
      const closedAt = status === 'done' ? new Date().toISOString() : null;

      if (oldStatus !== status) {
        const maxOrder = this.db
          .prepare(
            'SELECT MAX(sort_order) as max_order FROM tasks WHERE project_path = ? AND status = ? AND task_number != ?',
          )
          .get(projectPath, status, taskNumber) as { max_order: number | null };
        const newOrder = (maxOrder?.max_order ?? -1) + 1;

        this.db
          .prepare('UPDATE tasks SET status = ?, closed_at = ?, sort_order = ? WHERE id = ?')
          .run(status, closedAt, newOrder, task.id);

        const oldColumnTasks = this.db
          .prepare(
            'SELECT id FROM tasks WHERE project_path = ? AND status = ? AND task_number != ? ORDER BY sort_order, id',
          )
          .all(projectPath, oldStatus, taskNumber) as { id: number }[];
        const updateOrder = this.db.prepare('UPDATE tasks SET sort_order = ? WHERE id = ?');
        for (let i = 0; i < oldColumnTasks.length; i++) {
          updateOrder.run(i, oldColumnTasks[i].id);
        }
      } else {
        this.db.prepare('UPDATE tasks SET status = ?, closed_at = ? WHERE id = ?').run(status, closedAt, task.id);
      }
    })();
  }

  updateBranch(projectPath: string, taskNumber: number, branch: string): void {
    this.db
      .prepare('UPDATE tasks SET branch = ? WHERE project_path = ? AND task_number = ?')
      .run(branch, projectPath, taskNumber);
  }

  updateWorktreePath(projectPath: string, taskNumber: number, worktreePath: string): void {
    this.db
      .prepare('UPDATE tasks SET worktree_path = ? WHERE project_path = ? AND task_number = ?')
      .run(worktreePath, projectPath, taskNumber);
  }

  updateProtectedRefs(projectPath: string, taskNumber: number, refs: string): void {
    this.db
      .prepare('UPDATE tasks SET protected_refs = ? WHERE project_path = ? AND task_number = ?')
      .run(refs, projectPath, taskNumber);
  }

  setRun(projectPath: string, taskNumber: number, column: 'created_by_run' | 'started_by_run', runId: string): void {
    this.db
      .prepare(`UPDATE tasks SET ${column} = ? WHERE project_path = ? AND task_number = ?`)
      .run(runId, projectPath, taskNumber);
  }

  updateSurface(projectPath: string, taskNumber: number, surface: 'terminal' | 'chat'): void {
    this.db
      .prepare('UPDATE tasks SET surface = ? WHERE project_path = ? AND task_number = ?')
      .run(surface, projectPath, taskNumber);
  }

  updateMergeTarget(projectPath: string, taskNumber: number, mergeTarget: string | null): void {
    this.db
      .prepare('UPDATE tasks SET merge_target = ? WHERE project_path = ? AND task_number = ?')
      .run(mergeTarget, projectPath, taskNumber);
  }

  updateParentTaskNumber(projectPath: string, taskNumber: number, parentTaskNumber: number | null): void {
    this.db
      .prepare('UPDATE tasks SET parent_task_number = ? WHERE project_path = ? AND task_number = ?')
      .run(parentTaskNumber, projectPath, taskNumber);
  }

  addPullRequest(projectPath: string, taskNumber: number, prNumber: number): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO task_pull_requests (task_id, pr_number)
             SELECT id, ? FROM tasks WHERE project_path = ? AND task_number = ?`,
        )
        .run(prNumber, projectPath, taskNumber);
      this.syncGithubPrNumber(projectPath, taskNumber);
    })();
  }

  /** False when it was not linked. */
  removePullRequest(projectPath: string, taskNumber: number, prNumber: number): boolean {
    return this.db.transaction(() => {
      const { changes } = this.db
        .prepare(
          `DELETE FROM task_pull_requests
             WHERE pr_number = ? AND task_id = (SELECT id FROM tasks WHERE project_path = ? AND task_number = ?)`,
        )
        .run(prNumber, projectPath, taskNumber);
      this.syncGithubPrNumber(projectPath, taskNumber);
      return changes > 0;
    })();
  }

  private syncGithubPrNumber(projectPath: string, taskNumber: number): void {
    this.db
      .prepare(
        `UPDATE tasks SET github_pr_number =
             (SELECT pr_number FROM task_pull_requests WHERE task_id = tasks.id ORDER BY rowid LIMIT 1)
           WHERE project_path = ? AND task_number = ?`,
      )
      .run(projectPath, taskNumber);
  }

  /**
   * Checks and links in one transaction, so a caller that decided to claim after
   * a slow network read cannot add to a link made in the meantime.
   */
  claimGithubPrNumber(projectPath: string, taskNumber: number, prNumber: number): boolean {
    return this.db.transaction(() => {
      const free = this.db
        .prepare(
          `SELECT 1 FROM tasks
             WHERE project_path = ? AND task_number = ? AND github_pr_number IS NULL
               AND NOT EXISTS (
                 SELECT 1 FROM task_pull_requests JOIN tasks holder ON holder.id = task_id
                 WHERE holder.project_path = ? AND pr_number = ? AND holder.${LIVE})`,
        )
        .get(projectPath, taskNumber, projectPath, prNumber);
      if (free) this.addPullRequest(projectPath, taskNumber, prNumber);
      return !!free;
    })();
  }

  updateGithubIssueNumber(projectPath: string, taskNumber: number, issueNumber: number | null): void {
    this.db
      .prepare('UPDATE tasks SET github_issue_number = ? WHERE project_path = ? AND task_number = ?')
      .run(issueNumber, projectPath, taskNumber);
  }

  /** All three move together: an identifier without its id names nothing. */
  updateLinearIssue(
    projectPath: string,
    taskNumber: number,
    issue: { id: string; identifier: string; suggestedBranch?: string } | null,
  ): void {
    this.db
      .prepare(
        'UPDATE tasks SET linear_issue_id = ?, linear_issue_identifier = ?, suggested_branch = ? WHERE project_path = ? AND task_number = ?',
      )
      .run(issue?.id ?? null, issue?.identifier ?? null, issue?.suggestedBranch ?? null, projectPath, taskNumber);
  }

  updateName(projectPath: string, taskNumber: number, name: string): void {
    this.db
      .prepare('UPDATE tasks SET name = ? WHERE project_path = ? AND task_number = ?')
      .run(name, projectPath, taskNumber);
  }

  updatePrompt(projectPath: string, taskNumber: number, prompt: string | null): void {
    this.db
      .prepare('UPDATE tasks SET prompt = ? WHERE project_path = ? AND task_number = ?')
      .run(prompt, projectPath, taskNumber);
  }

  reorder(projectPath: string, taskNumber: number, newStatus: TaskStatus, targetIndex: number): void {
    this.db.transaction(() => {
      const task = this.getByTaskNumber(projectPath, taskNumber);
      if (!task) return;

      const oldStatus = task.status;
      const closedAt = newStatus === 'done' ? new Date().toISOString() : oldStatus === 'done' ? null : task.closed_at;

      const columnTasks = this.db
        .prepare(
          'SELECT id, task_number FROM tasks WHERE project_path = ? AND status = ? AND task_number != ? ORDER BY sort_order, id',
        )
        .all(projectPath, newStatus, taskNumber) as { id: number; task_number: number }[];

      const clampedIndex = Math.max(0, Math.min(targetIndex, columnTasks.length));
      columnTasks.splice(clampedIndex, 0, { id: task.id, task_number: taskNumber });

      // Prepare once, reuse in loop
      const updateOrder = this.db.prepare('UPDATE tasks SET sort_order = ? WHERE id = ?');

      for (let i = 0; i < columnTasks.length; i++) {
        updateOrder.run(i, columnTasks[i].id);
      }

      this.db.prepare('UPDATE tasks SET status = ?, closed_at = ? WHERE id = ?').run(newStatus, closedAt, task.id);

      if (oldStatus !== newStatus) {
        const oldColumnTasks = this.db
          .prepare(
            'SELECT id FROM tasks WHERE project_path = ? AND status = ? AND task_number != ? ORDER BY sort_order, id',
          )
          .all(projectPath, oldStatus, taskNumber) as { id: number }[];
        for (let i = 0; i < oldColumnTasks.length; i++) {
          updateOrder.run(i, oldColumnTasks[i].id);
        }
      }
    })();
  }

  clearParentReferences(projectPath: string, parentTaskNumber: number): void {
    this.db
      .prepare(
        'UPDATE tasks SET parent_task_number = NULL, merge_target = NULL WHERE project_path = ? AND parent_task_number = ?',
      )
      .run(projectPath, parentTaskNumber);
  }

  delete(projectPath: string, taskNumber: number): void {
    this.db.prepare('DELETE FROM tasks WHERE project_path = ? AND task_number = ?').run(projectPath, taskNumber);
  }
}
