import type Database from 'better-sqlite3';

export function up(db: Database.Database): void {
  db.exec('DROP TABLE IF EXISTS chat_task_owners');
}
