import { getAutomationRepo } from '../db';
import type { Caller } from './types';

interface CallerColumns {
  caller_session: string | null;
  caller_run: string | null;
  caller_automation: string | null;
}

/**
 * Who made an API call, by the id its token was issued to: a terminal or chat,
 * an automation run's agent (its chat) or command (the run's own id), or a
 * kept command (`kept-<automation>`). A call forwarded from another machine
 * carries no id, and names no one.
 */
export function callerOf(tokenId: string | null | undefined): Caller | null {
  if (!tokenId) return null;
  const repo = getAutomationRepo();
  if (tokenId.startsWith('kept-')) return { session: null, run: null, automation: tokenId.slice('kept-'.length) };
  const command = repo.run(tokenId);
  if (command) return { session: null, run: command.id, automation: command.automation_id };
  const run = repo.runBySession(tokenId);
  return { session: tokenId, run: run?.id ?? null, automation: run?.automation_id ?? null };
}

export function callerColumns(caller: Caller | null | undefined): CallerColumns {
  return {
    caller_session: caller?.session ?? null,
    caller_run: caller?.run ?? null,
    caller_automation: caller?.automation ?? null,
  };
}

export function callerFrom(row: CallerColumns): Caller | null {
  if (!row.caller_session && !row.caller_run && !row.caller_automation) return null;
  return { session: row.caller_session, run: row.caller_run, automation: row.caller_automation };
}
