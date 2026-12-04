import type Database from 'better-sqlite3';

export interface DiffViewedFileRow {
  worktree_path: string;
  path: string;
  content_hash: string;
}

export class DiffViewedFileRepo {
  constructor(private db: Database.Database) {}

  getForWorktree(worktreePath: string): DiffViewedFileRow[] {
    return this.db
      .prepare('SELECT * FROM diff_viewed_files WHERE worktree_path = ?')
      .all(worktreePath) as DiffViewedFileRow[];
  }

  set(row: DiffViewedFileRow): void {
    this.db
      .prepare(
        `INSERT INTO diff_viewed_files (worktree_path, path, content_hash) VALUES (?, ?, ?)
         ON CONFLICT(worktree_path, path) DO UPDATE SET content_hash = excluded.content_hash`,
      )
      .run(row.worktree_path, row.path, row.content_hash);
  }

  delete(worktreePath: string, paths: readonly string[]): void {
    if (paths.length === 0) return;
    const drop = this.db.prepare('DELETE FROM diff_viewed_files WHERE worktree_path = ? AND path = ?');
    this.db.transaction((all: readonly string[]) => all.forEach((path) => drop.run(worktreePath, path)))(paths);
  }

  deleteForWorktree(worktreePath: string): void {
    this.db.prepare('DELETE FROM diff_viewed_files WHERE worktree_path = ?').run(worktreePath);
  }
}
