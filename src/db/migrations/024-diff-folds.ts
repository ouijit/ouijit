import type Database from 'better-sqlite3';

/**
 * What a reader has folded away in a worktree's diff. A Viewed mark keeps the
 * hash of the file it was made on; a fold inside a lens keeps that lens's
 * writing, or '' outside one.
 *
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
