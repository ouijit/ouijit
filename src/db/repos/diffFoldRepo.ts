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

  apply(worktreePath: string, removed: readonly string[], added: readonly DiffFoldRow[]): void {
    if (removed.length === 0 && added.length === 0) return;
    const drop = this.db.prepare('DELETE FROM diff_folds WHERE worktree_path = ? AND id = ?');
    const insert = this.db.prepare(
      `INSERT OR REPLACE INTO diff_folds (worktree_path, id, lens, path, content_hash)
       VALUES (@worktree_path, @id, @lens, @path, @content_hash)`,
    );
    this.db.transaction(() => {
      for (const id of removed) drop.run(worktreePath, id);
      for (const row of added) insert.run(row);
    })();
  }

  deleteForWorktree(worktreePath: string): void {
    this.db.prepare('DELETE FROM diff_folds WHERE worktree_path = ?').run(worktreePath);
  }
}
