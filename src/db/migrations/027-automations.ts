import type Database from 'better-sqlite3';

/**
 * An automation's definition is its folder (`src/automations/folder.ts`);
 * these hold what happens to it on this machine. Keep comments outside the
 * parentheses: SQLite stores anything inside them in sqlite_master.
 */
export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_state (
      automation_id TEXT PRIMARY KEY,
      secret_hash TEXT,
      failures INTEGER NOT NULL DEFAULT 0,
      failing_since INTEGER,
      failing_seen INTEGER,
      reason TEXT,
      scheduled_through INTEGER
    );

    CREATE TABLE IF NOT EXISTS automation_runs (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL,
      session_id TEXT,
      trial INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      outcome TEXT NOT NULL,
      summary TEXT,
      report_path TEXT,
      notes_before TEXT,
      notes_after TEXT,
      opened_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS automation_runs_by_automation ON automation_runs (automation_id, started_at);

    CREATE TABLE IF NOT EXISTS automation_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      automation_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      source TEXT NOT NULL,
      key TEXT NOT NULL,
      words TEXT NOT NULL,
      payload TEXT,
      status TEXT NOT NULL,
      run_id TEXT
    );
    CREATE INDEX IF NOT EXISTS automation_deliveries_by_key ON automation_deliveries (automation_id, key, at);
    CREATE INDEX IF NOT EXISTS automation_deliveries_by_time ON automation_deliveries (automation_id, at);
  `);
}
