import * as fs from 'node:fs';
import * as path from 'node:path';
import Database from 'better-sqlite3';
import { up as migration001 } from './migrations/001-initial';
import { up as migration002 } from './migrations/002-add-review-hook';
import { up as migration003 } from './migrations/003-add-tags';
import { up as migration004 } from './migrations/004-global-settings';
import { up as migration005 } from './migrations/005-project-sort-order';
import { up as migration006 } from './migrations/006-add-scripts';
import { up as migration007 } from './migrations/007-remove-sandbox-config';
import { up as migration008 } from './migrations/008-add-parent-task';
import { up as migration009 } from './migrations/009-rename-cleanup-hook-to-done';
import { up as migration010 } from './migrations/010-project-icon-color';
import { up as migration011 } from './migrations/011-drop-project-icon-data-url';
import { up as migration012 } from './migrations/012-per-runnable-restart';
import { up as migration013 } from './migrations/013-drop-task-sandboxed';
import { up as migration014 } from './migrations/014-github-diff-and-notes';
import { up as migration015 } from './migrations/015-diff-lenses';
import { up as migration016 } from './migrations/016-linear-task-fields';
import { up as migration017 } from './migrations/017-linear-comment-drafts';
import { up as migration018 } from './migrations/018-hook-sandbox';
import { up as migration019 } from './migrations/019-drop-task-tags';
import { up as migration020 } from './migrations/020-chat';
import { up as migration021 } from './migrations/021-trash';
import { up as migration022 } from './migrations/022-drop-chat-task-owners';
import { up as migration023 } from './migrations/023-task-surface';
import { up as migration024 } from './migrations/024-diff-folds';
import { up as migration025 } from './migrations/025-project-icon-image';
import { up as migration026 } from './migrations/026-untie-project-order';
import { up as migration027 } from './migrations/027-automations';
import { up as migration028 } from './migrations/028-automation-runs-done';
import { up as migration029 } from './migrations/029-automation-run-output';
import { up as migration030 } from './migrations/030-automation-callers';
import { up as migration031 } from './migrations/031-task-pull-requests';
import { up as migration032 } from './migrations/032-chat-node-order';

const migrations = [
  { version: 1, up: migration001 },
  { version: 2, up: migration002 },
  { version: 3, up: migration003 },
  { version: 4, up: migration004 },
  { version: 5, up: migration005 },
  { version: 6, up: migration006 },
  { version: 7, up: migration007 },
  { version: 8, up: migration008 },
  { version: 9, up: migration009 },
  { version: 10, up: migration010 },
  { version: 11, up: migration011 },
  { version: 12, up: migration012 },
  { version: 13, up: migration013 },
  { version: 14, up: migration014 },
  { version: 15, up: migration015 },
  { version: 16, up: migration016 },
  { version: 17, up: migration017 },
  { version: 18, up: migration018 },
  { version: 19, up: migration019 },
  { version: 20, up: migration020 },
  { version: 21, up: migration021 },
  { version: 22, up: migration022 },
  { version: 23, up: migration023 },
  { version: 24, up: migration024 },
  { version: 25, up: migration025 },
  { version: 26, up: migration026 },
  { version: 27, up: migration027 },
  { version: 28, up: migration028 },
  { version: 29, up: migration029 },
  { version: 30, up: migration030 },
  { version: 31, up: migration031 },
  { version: 32, up: migration032 },
];

let db: Database.Database | null = null;

export function initDatabase(dbPath: string): Database.Database {
  if (db) return db;

  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  runMigrations(db, dbPath);

  return db;
}

export function isDatabaseOpen(): boolean {
  return db !== null;
}

export function getDatabase(): Database.Database {
  if (!db) throw new Error('Database not initialized — call initDatabase() first');
  return db;
}

/**
 * A copy of the database as it was before any migration this build adds, kept
 * for going back to the release it came from: `backups/ouijit-v<version>.db`.
 */
function backUpBeforeMigrating(db: Database.Database, dbPath: string, applied: Set<number>): void {
  if (!applied.size || dbPath === ':memory:' || migrations.every((m) => applied.has(m.version))) return;
  const dest = path.join(path.dirname(dbPath), 'backups', `ouijit-v${Math.max(...applied)}.db`);
  if (fs.existsSync(dest)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  db.prepare('VACUUM INTO ?').run(dest);
}

function runMigrations(db: Database.Database, dbPath: string): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const applied = new Set(
    db
      .prepare<[], { version: number }>('SELECT version FROM schema_migrations')
      .all()
      .map((row) => row.version),
  );
  backUpBeforeMigrating(db, dbPath, applied);

  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;

    db.transaction(() => {
      migration.up(db);
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(migration.version);
    })();
  }
}

export function closeDatabase(): void {
  if (db) {
    db.close();
    db = null;
  }
}

let migrated: Buffer | null = null;

/**
 * Initialize an in-memory database for testing.
 * Replaces the singleton so all repos use the test DB.
 */
export function _initTestDatabase(): Database.Database {
  if (!migrated) {
    const empty = new Database(':memory:');
    runMigrations(empty, ':memory:');
    migrated = empty.serialize();
    empty.close();
  }
  db = new Database(migrated);
  db.pragma('foreign_keys = ON');
  return db;
}
