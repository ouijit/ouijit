import type Database from 'better-sqlite3';

export interface DiffFoldRow {
  worktree_path: string;
  id: string;
  lens: string;
  path: string | null;
  content_hash: string | null;
}

export class DiffFoldRepo {
  constructor(private db: Database.Database) {}

  getForWorktree(worktreePath: string): DiffFoldRow[] {
    return this.db.prepare('SELECT * FROM diff_folds WHERE worktree_path = ?').all(worktreePath) as DiffFoldRow[];
  }

  save(rows: readonly DiffFoldRow[]): void {
    const insert = this.db.prepare(
      `INSERT OR REPLACE INTO diff_folds (worktree_path, id, lens, path, content_hash)
       VALUES (@worktree_path, @id, @lens, @path, @content_hash)`,
    );
    this.db.transaction(() => rows.forEach((row) => insert.run(row)))();
  }

  delete(worktreePath: string, ids: readonly string[]): void {
    const drop = this.db.prepare('DELETE FROM diff_folds WHERE worktree_path = ? AND id = ?');
    this.db.transaction(() => ids.forEach((id) => drop.run(worktreePath, id)))();
  }

  deleteForWorktree(worktreePath: string): void {
    this.db.prepare('DELETE FROM diff_folds WHERE worktree_path = ?').run(worktreePath);
  }
}
