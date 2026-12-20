import type Database from 'better-sqlite3';

/** A run ends Done or Failed: what it reported and whether it was opened no longer count. */
export function up(db: Database.Database): void {
  db.exec(`UPDATE automation_runs SET outcome = 'done' WHERE outcome NOT IN ('running', 'done', 'failed')`);
  const columns = db.prepare(`SELECT name FROM pragma_table_info('automation_runs')`).all() as { name: string }[];
  for (const column of ['report_path', 'opened_at']) {
    if (columns.some((c) => c.name === column)) db.exec(`ALTER TABLE automation_runs DROP COLUMN ${column}`);
  }
}
