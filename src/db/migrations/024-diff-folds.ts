import type Database from 'better-sqlite3';

/**
 * What a reader has folded away in a worktree's diff: files marked read, or one
 * part of a file under a lens, with a hash of the content that was read; and
 * parts and folders closed.
 *
 * Keep comments outside the parentheses: SQLite stores anything inside them in
 * sqlite_master as part of the table's schema text.
 */
export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS diff_viewed_files (
      worktree_path TEXT NOT NULL,
      path TEXT NOT NULL,
      section TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      PRIMARY KEY (worktree_path, path, section)
    );
    CREATE TABLE IF NOT EXISTS diff_folds (
      worktree_path TEXT NOT NULL,
      lens TEXT NOT NULL,
      fold TEXT NOT NULL,
      PRIMARY KEY (worktree_path, lens, fold)
    );
  `);
}
