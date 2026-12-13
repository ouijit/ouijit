import type Database from 'better-sqlite3';

/**
 * Keep comments outside the parentheses: SQLite stores anything inside them in
 * sqlite_master as part of the table's schema text.
 */
export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS diff_folds (
      worktree_path TEXT NOT NULL,
      id TEXT NOT NULL,
      lens TEXT NOT NULL,
      path TEXT,
      content_hash TEXT,
      PRIMARY KEY (worktree_path, id)
    );
  `);
}
