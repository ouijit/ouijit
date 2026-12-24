import type Database from 'better-sqlite3';

/** Projects added side by side shared a place; each gets its own, in the order they were shown. */
export function up(db: Database.Database): void {
  const paths = db.prepare('SELECT path FROM projects ORDER BY sort_order, name COLLATE NOCASE').all() as {
    path: string;
  }[];
  const stmt = db.prepare('UPDATE projects SET sort_order = ? WHERE path = ?');
  paths.forEach(({ path }, i) => stmt.run(i, path));
}
