import type Database from 'better-sqlite3';

export function up(db: Database.Database): void {
  const columns = db.prepare(`SELECT name FROM pragma_table_info('automation_runs')`).all() as { name: string }[];
  for (const [column, type] of [
    ['output', 'TEXT'],
    ['exit_code', 'INTEGER'],
  ]) {
    if (!columns.some((c) => c.name === column)) db.exec(`ALTER TABLE automation_runs ADD COLUMN ${column} ${type}`);
  }
}
