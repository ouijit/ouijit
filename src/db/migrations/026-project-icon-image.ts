import type Database from 'better-sqlite3';

export function up(db: Database.Database): void {
  const columns = db.prepare("PRAGMA table_info('projects')").all() as { name: string }[];
  if (columns.some((c) => c.name === 'icon_image')) return;

  db.exec(`ALTER TABLE projects ADD COLUMN icon_image TEXT`);
}
