import type Database from 'better-sqlite3';

export interface DiffViewedFileRow {
  worktree_path: string;
  path: string;
  /** One part of the file under a lens, or empty for the whole file. */
  section: string;
  content_hash: string;
}

export class DiffViewedFileRepo {
  constructor(private db: Database.Database) {}

  getForWorktree(worktreePath: string): DiffViewedFileRow[] {
    return this.db
      .prepare('SELECT * FROM diff_viewed_files WHERE worktree_path = ?')
      .all(worktreePath) as DiffViewedFileRow[];
  }

  /** Every mark on the file at once, so the parts and the whole cannot disagree. */
  replaceFile(worktreePath: string, path: string, rows: readonly DiffViewedFileRow[]): void {
    const clear = this.db.prepare('DELETE FROM diff_viewed_files WHERE worktree_path = ? AND path = ?');
    const insert = this.db.prepare(
      'INSERT INTO diff_viewed_files (worktree_path, path, section, content_hash) VALUES (?, ?, ?, ?)',
    );
    this.db.transaction(() => {
      clear.run(worktreePath, path);
      for (const row of rows) insert.run(row.worktree_path, row.path, row.section, row.content_hash);
    })();
  }

  delete(rows: readonly DiffViewedFileRow[]): void {
    if (rows.length === 0) return;
    const drop = this.db.prepare('DELETE FROM diff_viewed_files WHERE worktree_path = ? AND path = ? AND section = ?');
    this.db.transaction(() => rows.forEach((row) => drop.run(row.worktree_path, row.path, row.section)))();
  }

  deleteForWorktree(worktreePath: string): void {
    this.db.prepare('DELETE FROM diff_viewed_files WHERE worktree_path = ?').run(worktreePath);
  }
}
