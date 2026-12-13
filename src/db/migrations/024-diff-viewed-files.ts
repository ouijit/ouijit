import type Database from 'better-sqlite3';

/**
 * Files marked read in a worktree's diff, with a hash of the content that was
 * read.
 *
 * Keep comments outside the parentheses: SQLite stores anything inside them in
 * sqlite_master as part of the table's schema text.
 */
export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS diff_viewed_files (
      worktree_path TEXT NOT NULL,
      path TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      PRIMARY KEY (worktree_path, path)
    );
  `);
}
