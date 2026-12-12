import type Database from 'better-sqlite3';

export function up(db: Database.Database): void {
  db.exec(`
    ALTER TABLE tasks ADD COLUMN trashed_at TEXT;
    ALTER TABLE tasks ADD COLUMN trashed_changes TEXT;
    ALTER TABLE chat_sessions ADD COLUMN trashed_at TEXT;
  `);
}
