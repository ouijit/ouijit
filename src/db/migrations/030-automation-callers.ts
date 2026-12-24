import type Database from 'better-sqlite3';

function addColumns(db: Database.Database, table: string, columns: string[]): void {
  const have = (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[]).map(
    (c) => c.name,
  );
  for (const column of columns) {
    if (!have.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  }
}

export function up(db: Database.Database): void {
  const caller = ['caller_session', 'caller_run', 'caller_automation'];
  addColumns(db, 'automation_deliveries', caller);
  addColumns(db, 'automation_runs', caller);
  addColumns(db, 'tasks', ['created_by_run', 'started_by_run']);
}
