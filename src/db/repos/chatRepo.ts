import type Database from 'better-sqlite3';
import type { ChatRole } from '../../chat/model';

export interface ChatSessionRow {
  id: string;
  project_path: string;
  task_id: number | null;
  cwd: string;
  worktree_path: string | null;
  agent: string;
  agent_session_id: string | null;
  /** A `SandboxSpec` as JSON, or null on the host. */
  sandbox: string | null;
  role: ChatRole;
  info: string;
  seq: number;
  created_at: string;
  updated_at: string;
  trashed_at?: string | null;
}

export interface ChatNodeWrite {
  nodeId: string;
  position: number;
  body: string;
}

export class ChatRepo {
  constructor(private db: Database.Database) {}

  get(id: string): ChatSessionRow | undefined {
    return this.db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id) as ChatSessionRow | undefined;
  }

  /** Newest first: the one a task's card resumes is the last one it ran. */
  listForTask(projectPath: string, taskId: number): ChatSessionRow[] {
    return this.db
      .prepare(
        'SELECT * FROM chat_sessions WHERE project_path = ? AND task_id = ? AND trashed_at IS NULL ORDER BY updated_at DESC',
      )
      .all(projectPath, taskId) as ChatSessionRow[];
  }

  /** Every card's chat in a project, its tasks' and its own, most recently active first. */
  listCardChats(projectPath: string): ChatSessionRow[] {
    return this.db
      .prepare(
        "SELECT * FROM chat_sessions WHERE project_path = ? AND role = 'card' AND trashed_at IS NULL ORDER BY updated_at DESC",
      )
      .all(projectPath) as ChatSessionRow[];
  }

  /** The app-wide chat's conversations. */
  listHome(): ChatSessionRow[] {
    return this.db
      .prepare("SELECT * FROM chat_sessions WHERE role = 'home' AND trashed_at IS NULL ORDER BY created_at DESC")
      .all() as ChatSessionRow[];
  }

  /**
   * Chat's conversations and projects' own chats in the trash, most recently
   * trashed first. A task's chats go with their task instead.
   */
  listTrashed(): ChatSessionRow[] {
    return this.db
      .prepare('SELECT * FROM chat_sessions WHERE task_id IS NULL AND trashed_at IS NOT NULL ORDER BY trashed_at DESC')
      .all() as ChatSessionRow[];
  }

  messageCount(id: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS n FROM chat_nodes WHERE session_id = ? AND json_extract(body, '$.kind') = 'user_message'",
      )
      .get(id) as { n: number };
    return row.n;
  }

  /**
   * What it followed is let go: nothing should wake a conversation in the
   * trash, and restoring one does not take it back.
   */
  trash(id: string, at: string): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE chat_sessions SET trashed_at = ? WHERE id = ?').run(at, id);
      this.unfollowAll(id);
    })();
  }

  restore(id: string): void {
    this.db.prepare('UPDATE chat_sessions SET trashed_at = NULL WHERE id = ?').run(id);
  }

  trashForTask(projectPath: string, taskId: number, at: string): void {
    for (const row of this.listForTask(projectPath, taskId)) this.trash(row.id, at);
  }

  restoreForTask(projectPath: string, taskId: number): void {
    this.db
      .prepare('UPDATE chat_sessions SET trashed_at = NULL WHERE project_path = ? AND task_id = ?')
      .run(projectPath, taskId);
  }

  /** A follow passing to another chat starts loud: being quiet was the last follower's choice. */
  follow(subject: string, chatId: string): void {
    this.db
      .prepare(
        `INSERT INTO chat_subscriptions (subject, chat_id) VALUES (?, ?)
         ON CONFLICT(subject) DO UPDATE SET chat_id = excluded.chat_id, quiet = 0`,
      )
      .run(subject, chatId);
  }

  setQuiet(subject: string, quiet: boolean): void {
    this.db.prepare('UPDATE chat_subscriptions SET quiet = ? WHERE subject = ?').run(quiet ? 1 : 0, subject);
  }

  isQuiet(subject: string): boolean {
    const row = this.db.prepare('SELECT quiet FROM chat_subscriptions WHERE subject = ?').get(subject) as
      { quiet: number } | undefined;
    return row?.quiet === 1;
  }

  unfollow(subject: string): void {
    this.db.prepare('DELETE FROM chat_subscriptions WHERE subject = ?').run(subject);
  }

  unfollowAll(chatId: string): void {
    this.db.prepare('DELETE FROM chat_subscriptions WHERE chat_id = ?').run(chatId);
  }

  /** A chat is never its own follower: a row saying so, as earlier versions could leave, would wake it after every turn. */
  follower(subject: string): string | null {
    const row = this.db
      .prepare('SELECT chat_id FROM chat_subscriptions WHERE subject = ? AND chat_id != subject')
      .get(subject) as { chat_id: string } | undefined;
    return row?.chat_id ?? null;
  }

  /** Every chat's following, in the order each began. */
  allFollowing(): { chatId: string; subject: string; quiet: boolean }[] {
    return (
      this.db
        .prepare(
          'SELECT chat_id AS chatId, subject, quiet FROM chat_subscriptions WHERE subject != chat_id ORDER BY rowid',
        )
        .all() as { chatId: string; subject: string; quiet: number }[]
    ).map((row) => ({ ...row, quiet: row.quiet === 1 }));
  }

  following(chatId: string): { subject: string; quiet: boolean }[] {
    return (
      this.db
        .prepare(
          'SELECT subject, quiet FROM chat_subscriptions WHERE chat_id = ? AND subject != chat_id ORDER BY rowid',
        )
        .all(chatId) as { subject: string; quiet: number }[]
    ).map((row) => ({ subject: row.subject, quiet: row.quiet === 1 }));
  }

  /** When its last turn began: the latest message sent to it, typed or a wake. Null with none. */
  lastTurnAt(id: string): number | null {
    const row = this.db
      .prepare(
        "SELECT MAX(json_extract(body, '$.createdAt')) AS at FROM chat_nodes WHERE session_id = ? AND json_extract(body, '$.kind') = 'user_message'",
      )
      .get(id) as { at: number | null } | undefined;
    return row?.at ?? null;
  }

  nodes(id: string): string[] {
    return (
      this.db.prepare('SELECT body FROM chat_nodes WHERE session_id = ? ORDER BY position').all(id) as {
        body: string;
      }[]
    ).map((row) => row.body);
  }

  /** One transaction per flush, so a crash leaves the transcript at a whole flush rather than half of one. */
  save(row: ChatSessionRow, upserts: ChatNodeWrite[], removed: string[]): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO chat_sessions (id, project_path, task_id, cwd, worktree_path, agent, agent_session_id,
             sandbox, role, info, seq, created_at, updated_at)
           VALUES (@id, @project_path, @task_id, @cwd, @worktree_path, @agent, @agent_session_id,
             @sandbox, @role, @info, @seq, @created_at, @updated_at)
           ON CONFLICT(id) DO UPDATE SET agent = excluded.agent, agent_session_id = excluded.agent_session_id,
             sandbox = excluded.sandbox, info = excluded.info, seq = excluded.seq, updated_at = excluded.updated_at`,
        )
        .run(row);
      const upsert = this.db.prepare(
        `INSERT INTO chat_nodes (session_id, node_id, position, body) VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id, node_id) DO UPDATE SET position = excluded.position, body = excluded.body`,
      );
      for (const node of upserts) upsert.run(row.id, node.nodeId, node.position, node.body);
      const remove = this.db.prepare('DELETE FROM chat_nodes WHERE session_id = ? AND node_id = ?');
      for (const nodeId of removed) remove.run(row.id, nodeId);
    })();
  }

  /** A chat gone takes what it followed with it: nothing would ever hear about those again. */
  delete(id: string): void {
    this.db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(id);
    this.unfollowAll(id);
  }

  deleteForTask(projectPath: string, taskId: number): void {
    this.db
      .prepare(
        'DELETE FROM chat_subscriptions WHERE chat_id IN (SELECT id FROM chat_sessions WHERE project_path = ? AND task_id = ?)',
      )
      .run(projectPath, taskId);
    this.db.prepare('DELETE FROM chat_sessions WHERE project_path = ? AND task_id = ?').run(projectPath, taskId);
  }
}
