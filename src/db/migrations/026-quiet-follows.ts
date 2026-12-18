import type Database from 'better-sqlite3';

export function up(db: Database.Database): void {
  const columns = db.prepare("PRAGMA table_info('chat_subscriptions')").all() as { name: string }[];
  if (columns.some((c) => c.name === 'quiet')) return;

  db.exec(`ALTER TABLE chat_subscriptions ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0`);
}
