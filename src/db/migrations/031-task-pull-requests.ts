import type Database from 'better-sqlite3';

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_pull_requests (
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      pr_number INTEGER NOT NULL,
      PRIMARY KEY (task_id, pr_number)
    );
    INSERT OR IGNORE INTO task_pull_requests (task_id, pr_number)
      SELECT id, github_pr_number FROM tasks WHERE github_pr_number IS NOT NULL;
  `);
}
