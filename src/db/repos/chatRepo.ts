import type Database from 'better-sqlite3';
import { discardKeptImages } from '../../chat/keptImages';
import type { ChatRole } from '../../chat/model';
import { taskOfKey } from '../../chat/preferences';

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

  follow(subject: string, chatId: string): void {
    this.db
      .prepare(
        `INSERT INTO chat_subscriptions (subject, chat_id) VALUES (?, ?)
         ON CONFLICT(subject) DO UPDATE SET chat_id = excluded.chat_id`,
      )
      .run(subject, chatId);
  }

  unfollow(subject: string): void {
    this.db.prepare('DELETE FROM chat_subscriptions WHERE subject = ?').run(subject);
  }

  unfollowAll(chatId: string): void {
    this.db.prepare('DELETE FROM chat_subscriptions WHERE chat_id = ?').run(chatId);
  }

  /**
   * Follows that earlier versions took from a report: of one of Chat's
   * conversations, or of the chat that already followed the follower.
   */
  dropReports(): void {
    this.db.transaction(() => {
      this.db
        .prepare("DELETE FROM chat_subscriptions WHERE subject IN (SELECT id FROM chat_sessions WHERE role = 'home')")
        .run();
      this.db
        .prepare(
          `DELETE FROM chat_subscriptions WHERE rowid IN (
             SELECT report.rowid FROM chat_subscriptions report
             JOIN chat_sessions reporter ON reporter.id = report.chat_id
             JOIN chat_subscriptions directs ON directs.chat_id = report.subject
             WHERE directs.rowid < report.rowid
               AND (directs.subject = reporter.id OR directs.subject = reporter.project_path || '#' || reporter.task_id))`,
        )
        .run();
    })();
  }

  /** A chat is never its own follower: a row saying so, as earlier versions could leave, would wake it after every turn. */
  follower(subject: string): string | null {
    const row = this.db
      .prepare('SELECT chat_id FROM chat_subscriptions WHERE subject = ? AND chat_id != subject')
      .get(subject) as { chat_id: string } | undefined;
    return row?.chat_id ?? null;
  }

  /** Every chat's following, in the order each began. */
  allFollowing(): { chatId: string; subject: string }[] {
    return this.db
      .prepare('SELECT chat_id AS chatId, subject FROM chat_subscriptions WHERE subject != chat_id ORDER BY rowid')
      .all() as { chatId: string; subject: string }[];
  }

  following(chatId: string): string[] {
    return (
      this.db
        .prepare('SELECT subject FROM chat_subscriptions WHERE chat_id = ? AND subject != chat_id ORDER BY rowid')
        .all(chatId) as {
        subject: string;
      }[]
    ).map((row) => row.subject);
  }

  /** The first thing a person asked in it, not one of Ouijit's wakes. */
  firstAsked(id: string): string | null {
    const row = this.db
      .prepare(
        `SELECT json_extract(body, '$.text') AS text FROM chat_nodes
         WHERE session_id = ? AND json_extract(body, '$.kind') = 'user_message' AND json_extract(body, '$.wake') IS NOT 1
         ORDER BY position LIMIT 1`,
      )
      .get(id) as { text: string } | undefined;
    return row?.text ?? null;
  }

  lastTurnAt(id: string): number | null {
    const row = this.db
      .prepare(
        `SELECT json_extract(body, '$.createdAt') AS at FROM chat_nodes
         WHERE session_id = ? AND json_extract(body, '$.kind') = 'user_message'
         ORDER BY position DESC LIMIT 1`,
      )
      .get(id) as { at: number } | undefined;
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
    this.deleteSessions('id = ?', id);
  }

  deleteForTask(projectPath: string, taskId: number): void {
    this.deleteSessions('project_path = ? AND task_id = ?', projectPath, taskId);
  }

  /** The image copies the deleted chats kept go with them, unless another chat shows the same image. */
  private deleteSessions(where: string, ...params: unknown[]): void {
    const gone = this.db.transaction(() => {
      const kept = this.db
        .prepare(
          `SELECT DISTINCT image.value FROM chat_nodes, json_each(chat_nodes.body, '$.images') AS image
           WHERE chat_nodes.session_id IN (SELECT id FROM chat_sessions WHERE ${where})`,
        )
        .pluck()
        .all(...params) as string[];
      this.db
        .prepare(`DELETE FROM chat_subscriptions WHERE chat_id IN (SELECT id FROM chat_sessions WHERE ${where})`)
        .run(...params);
      this.db.prepare(`DELETE FROM chat_sessions WHERE ${where}`).run(...params);
      const shown = this.db.prepare(
        `SELECT 1 FROM chat_nodes, json_each(chat_nodes.body, '$.images') AS image WHERE image.value = ? LIMIT 1`,
      );
      return kept.filter((name) => !shown.get(name));
    })();
    discardKeptImages(gone);
  }

  /** Its tasks' chats and its own, those in the trash included. */
  deleteForProject(projectPath: string): void {
    this.db
      .prepare(
        "DELETE FROM chat_subscriptions WHERE chat_id IN (SELECT id FROM chat_sessions WHERE project_path = ? AND role = 'card')",
      )
      .run(projectPath);
    this.db.prepare("DELETE FROM chat_sessions WHERE project_path = ? AND role = 'card'").run(projectPath);
  }

  unfollowTasksIn(projectPath: string): void {
    for (const { subject } of this.allFollowing()) {
      if (taskOfKey(subject)?.projectPath === projectPath) this.unfollow(subject);
    }
  }
}
