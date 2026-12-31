import type Database from 'better-sqlite3';

export function up(db: Database.Database): void {
  db.exec('CREATE INDEX IF NOT EXISTS idx_chat_nodes_position ON chat_nodes (session_id, position)');
}
