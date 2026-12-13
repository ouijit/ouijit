import type Database from 'better-sqlite3';

export interface DiffFoldRow {
  worktree_path: string;
  /** The writing of the lens the fold is in, or empty outside any lens. */
  lens: string;
  fold: string;
}

export class DiffFoldRepo {
  constructor(private db: Database.Database) {}

  getForWorktree(worktreePath: string): DiffFoldRow[] {
    return this.db.prepare('SELECT * FROM diff_folds WHERE worktree_path = ?').all(worktreePath) as DiffFoldRow[];
  }

  set(row: DiffFoldRow, folded: boolean): void {
    const sql = folded
      ? 'INSERT OR IGNORE INTO diff_folds (worktree_path, lens, fold) VALUES (?, ?, ?)'
      : 'DELETE FROM diff_folds WHERE worktree_path = ? AND lens = ? AND fold = ?';
    this.db.prepare(sql).run(row.worktree_path, row.lens, row.fold);
  }

  deleteLenses(worktreePath: string, lenses: readonly string[]): void {
    if (lenses.length === 0) return;
    const drop = this.db.prepare('DELETE FROM diff_folds WHERE worktree_path = ? AND lens = ?');
    this.db.transaction((all: readonly string[]) => all.forEach((lens) => drop.run(worktreePath, lens)))(lenses);
  }

  deleteForWorktree(worktreePath: string): void {
    this.db.prepare('DELETE FROM diff_folds WHERE worktree_path = ?').run(worktreePath);
  }
}
