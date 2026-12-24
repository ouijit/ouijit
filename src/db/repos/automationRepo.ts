import type Database from 'better-sqlite3';

import type { DeliverySource, DeliveryStatus, RunOutcome } from '../../automations/types';

export interface AutomationStateRow {
  automation_id: string;
  secret_hash: string | null;
  failures: number;
  failing_since: number | null;
  failing_seen: number | null;
  reason: string | null;
  scheduled_through: number | null;
}

export interface AutomationRunRow {
  id: string;
  automation_id: string;
  session_id: string | null;
  trial: number;
  started_at: number;
  ended_at: number | null;
  outcome: RunOutcome;
  summary: string | null;
  notes_before: string | null;
  notes_after: string | null;
  /** The command's output, stdout and stderr as they came, its last 64 KB; null with no command. */
  output: string | null;
  exit_code: number | null;
  caller_session: string | null;
  caller_run: string | null;
  caller_automation: string | null;
}

export interface AutomationDeliveryRow {
  id: number;
  automation_id: string;
  at: number;
  source: DeliverySource;
  key: string;
  words: string;
  payload: string | null;
  status: DeliveryStatus;
  run_id: string | null;
  caller_session: string | null;
  caller_run: string | null;
  caller_automation: string | null;
}

export interface SkippedDeliveryRow extends AutomationDeliveryRow {
  original_at: number | null;
  original_started: number | null;
}

export class AutomationRepo {
  constructor(private db: Database.Database) {}

  state(id: string): AutomationStateRow {
    return (
      (this.db.prepare('SELECT * FROM automation_state WHERE automation_id = ?').get(id) as
        | AutomationStateRow
        | undefined) ?? {
        automation_id: id,
        secret_hash: null,
        failures: 0,
        failing_since: null,
        failing_seen: null,
        reason: null,
        scheduled_through: null,
      }
    );
  }

  setState(id: string, patch: Partial<Omit<AutomationStateRow, 'automation_id'>>): void {
    const next = { ...this.state(id), ...patch };
    this.db
      .prepare(
        `INSERT INTO automation_state (automation_id, secret_hash, failures, failing_since, failing_seen, reason, scheduled_through)
         VALUES (@automation_id, @secret_hash, @failures, @failing_since, @failing_seen, @reason, @scheduled_through)
         ON CONFLICT(automation_id) DO UPDATE SET
           secret_hash = excluded.secret_hash, failures = excluded.failures, failing_since = excluded.failing_since,
           failing_seen = excluded.failing_seen, reason = excluded.reason, scheduled_through = excluded.scheduled_through`,
      )
      .run(next);
  }

  addDelivery(row: Omit<AutomationDeliveryRow, 'id'>): AutomationDeliveryRow {
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO automation_deliveries (automation_id, at, source, key, words, payload, status, run_id,
           caller_session, caller_run, caller_automation)
         VALUES (@automation_id, @at, @source, @key, @words, @payload, @status, @run_id,
           @caller_session, @caller_run, @caller_automation)`,
      )
      .run(row);
    return { ...row, id: Number(lastInsertRowid) };
  }

  /** Whether a delivery with this key was taken since `since`. */
  seen(id: string, key: string, since: number): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM automation_deliveries WHERE automation_id = ? AND key = ? AND at >= ? AND status = 'accepted' LIMIT 1`,
      )
      .get(id, key, since);
  }

  acceptedSince(id: string, since: number): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM automation_deliveries WHERE automation_id = ? AND at >= ? AND status = 'accepted' AND source != 'manual'`,
        )
        .get(id, since) as { n: number }
    ).n;
  }

  /** Accepted and waiting for a run, oldest first. */
  pending(id: string): AutomationDeliveryRow[] {
    return this.db
      .prepare(
        `SELECT * FROM automation_deliveries WHERE automation_id = ? AND status = 'accepted' AND run_id IS NULL ORDER BY id`,
      )
      .all(id) as AutomationDeliveryRow[];
  }

  claim(deliveryIds: number[], runId: string): void {
    const stmt = this.db.prepare('UPDATE automation_deliveries SET run_id = ? WHERE id = ?');
    this.db.transaction(() => deliveryIds.forEach((deliveryId) => stmt.run(runId, deliveryId)))();
  }

  /** Newest first; with `before`, the page after that delivery. */
  deliveries(id: string, limit: number, before: number | null = null): AutomationDeliveryRow[] {
    return this.db
      .prepare(
        'SELECT * FROM automation_deliveries WHERE automation_id = ? AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?',
      )
      .all(id, before, before, limit) as AutomationDeliveryRow[];
  }

  /** Duplicates and capped calls since `since`, newest first, each duplicate with the call it repeats. */
  skipped(id: string, since: number | null, limit: number): SkippedDeliveryRow[] {
    return this.db
      .prepare(
        `SELECT d.*, o.at AS original_at, r.started_at AS original_started
         FROM automation_deliveries d
         LEFT JOIN automation_deliveries o ON d.status = 'duplicate' AND o.id = (
           SELECT p.id FROM automation_deliveries p
           WHERE p.automation_id = d.automation_id AND p.key = d.key AND p.status = 'accepted' AND p.id < d.id
           ORDER BY p.id DESC LIMIT 1)
         LEFT JOIN automation_runs r ON r.id = o.run_id
         WHERE d.automation_id = ? AND d.status IN ('duplicate', 'capped') AND (? IS NULL OR d.at >= ?)
         ORDER BY d.id DESC LIMIT ?`,
      )
      .all(id, since, since, limit) as SkippedDeliveryRow[];
  }

  deliveriesOf(runId: string): AutomationDeliveryRow[] {
    return this.db
      .prepare('SELECT * FROM automation_deliveries WHERE run_id = ? ORDER BY id')
      .all(runId) as AutomationDeliveryRow[];
  }

  addRun(row: AutomationRunRow): void {
    this.db
      .prepare(
        `INSERT INTO automation_runs (id, automation_id, session_id, trial, started_at, ended_at, outcome, summary,
           notes_before, notes_after, output, exit_code, caller_session, caller_run, caller_automation)
         VALUES (@id, @automation_id, @session_id, @trial, @started_at, @ended_at, @outcome, @summary,
           @notes_before, @notes_after, @output, @exit_code, @caller_session, @caller_run, @caller_automation)`,
      )
      .run(row);
  }

  updateRun(runId: string, patch: Partial<Omit<AutomationRunRow, 'id' | 'automation_id'>>): void {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    this.db
      .prepare(`UPDATE automation_runs SET ${keys.map((key) => `${key} = @${key}`).join(', ')} WHERE id = @id`)
      .run({ ...patch, id: runId });
  }

  run(runId: string): AutomationRunRow | null {
    return (this.db.prepare('SELECT * FROM automation_runs WHERE id = ?').get(runId) as AutomationRunRow) ?? null;
  }

  runBySession(sessionId: string): AutomationRunRow | null {
    return (
      (this.db.prepare('SELECT * FROM automation_runs WHERE session_id = ?').get(sessionId) as AutomationRunRow) ?? null
    );
  }

  /** Newest first; with `before`, the page after that run. */
  runs(id: string, limit: number, trials = false, before: string | null = null): AutomationRunRow[] {
    return this.db
      .prepare(
        `SELECT * FROM automation_runs WHERE automation_id = ? ${trials ? '' : 'AND trial = 0'}
           AND (? IS NULL OR (started_at, rowid) < (SELECT started_at, rowid FROM automation_runs WHERE id = ?))
         ORDER BY started_at DESC, rowid DESC LIMIT ?`,
      )
      .all(id, before, before, limit) as AutomationRunRow[];
  }

  runningRuns(): AutomationRunRow[] {
    return this.db.prepare(`SELECT * FROM automation_runs WHERE outcome = 'running'`).all() as AutomationRunRow[];
  }

  /** Sessions whose transcripts go: Done runs' that ended before `doneBefore`, and any that ended before `before`. */
  expiredSessions(doneBefore: number, before: number): { id: string; session_id: string }[] {
    return this.db
      .prepare(
        `SELECT id, session_id FROM automation_runs WHERE session_id IS NOT NULL AND ended_at IS NOT NULL
           AND ((outcome IN ('done', 'interrupted') AND ended_at < ?) OR ended_at < ?)`,
      )
      .all(doneBefore, before) as { id: string; session_id: string }[];
  }

  forgetSession(runId: string): void {
    this.db.prepare('UPDATE automation_runs SET session_id = NULL WHERE id = ?').run(runId);
  }

  delete(id: string): void {
    this.db.transaction(() => {
      for (const table of ['automation_state', 'automation_runs', 'automation_deliveries']) {
        this.db.prepare(`DELETE FROM ${table} WHERE automation_id = ?`).run(id);
      }
    })();
  }
}
