import { spawn, type ChildProcess } from 'node:child_process';
import { issueToken, revokeToken } from '../apiAuth';
import { automationKey } from '../chat/preferences';
import { wakeFollower } from '../chat/wake';
import { getAutomationRepo } from '../db';
import { getLogger } from '../logger';
import { sandboxForCommand } from '../sandbox/agentAccess';
import { hostEnv, ouijitSessionEnv, sandboxLaunch } from '../sessionEnv';
import type { AutomationDefinition } from './definition';
import { listDefinitions, readDefinition } from './folder';
import { AutomationError, requireDefinition, sandboxSpec, setStoredState, startIn } from './service';

const log = getLogger().scope('automations');

const FIRST_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 5 * 60_000;
/** A run this long counts as having settled, and the backoff starts over. */
const SETTLED_MS = 60_000;
const CRASH_WINDOW_MS = 10 * 60_000;
/** Crashes inside the window that pause the automation. */
export const CRASHES_TO_FAIL = 5;
const LOG_LINES = 500;

interface Kept {
  id: string;
  command: string;
  child: ChildProcess | null;
  since: number | null;
  crashes: number[];
  backoff: number;
  timer: NodeJS.Timeout | null;
  lines: string[];
  stopped: boolean;
  detail?: string;
}

const kept = new Map<string, Kept>();

function keptCommand(def: AutomationDefinition): string | null {
  if (def.state !== 'active') return null;
  const endpoint = def.triggers.find((t) => t.kind === 'endpoint');
  return endpoint?.kind === 'endpoint' && endpoint.keepRunning?.trim() ? endpoint.keepRunning.trim() : null;
}

/** Starts the commands active automations keep running and stops the rest; again after any change. */
export function syncKept(): void {
  const wanted = new Map<string, string>();
  for (const def of listDefinitions()) {
    const command = keptCommand(def);
    if (command) wanted.set(def.id, command);
  }
  for (const [id, entry] of kept) {
    if (wanted.get(id) !== entry.command) stop(entry);
  }
  for (const [id, command] of wanted) {
    if (!kept.has(id)) {
      const entry: Kept = {
        id,
        command,
        child: null,
        since: null,
        crashes: [],
        backoff: FIRST_BACKOFF_MS,
        timer: null,
        lines: [],
        stopped: false,
      };
      kept.set(id, entry);
      void launch(entry);
    }
  }
}

export function stopAllKept(): void {
  for (const entry of kept.values()) stop(entry);
}

function stop(entry: Kept): void {
  entry.stopped = true;
  if (entry.timer) clearTimeout(entry.timer);
  entry.child?.kill('SIGTERM');
  revokeToken(tokenId(entry.id));
  kept.delete(entry.id);
}

const tokenId = (id: string) => `kept-${id}`;

function remember(entry: Kept, text: string): void {
  for (const line of text.split('\n')) {
    if (!line) continue;
    entry.lines.push(line);
  }
  if (entry.lines.length > LOG_LINES) entry.lines.splice(0, entry.lines.length - LOG_LINES);
}

async function launch(entry: Kept): Promise<void> {
  if (entry.stopped) return;
  try {
    const def = requireDefinition(entry.id);
    const spec = await sandboxSpec(def);
    const sandbox = spec && sandboxForCommand(spec, entry.command);
    const base = await hostEnv(sandbox);
    revokeToken(tokenId(entry.id));
    const token = issueToken(tokenId(entry.id), sandbox ? 'sandbox' : 'host');
    const env = { ...base, ...ouijitSessionEnv(tokenId(entry.id), token, base) };
    const cwd = startIn(def);
    const { launch: wrapped, cwd: where } = await sandboxLaunch(
      { file: '/bin/sh', args: ['-c', entry.command], env },
      { sandbox, projectPath: def.project ?? cwd, cwd },
    );
    if (entry.stopped) return;
    const child = spawn(wrapped.file, wrapped.args, {
      cwd: where,
      env: wrapped.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    entry.child = child;
    entry.since = Date.now();
    entry.detail = undefined;
    child.stdout?.on('data', (chunk: Buffer) => remember(entry, chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => remember(entry, chunk.toString()));
    child.on('error', (error) => remember(entry, `! ${error.message}`));
    // 'exit' can fire before the pipes are drained, logging the exit above the output that came before it.
    child.on('close', (code, signal) => exited(entry, code, signal));
  } catch (error) {
    entry.detail = error instanceof Error ? error.message : String(error);
    remember(entry, `! ${entry.detail}`);
    exited(entry, null, null);
  }
}

function exited(entry: Kept, code: number | null, signal: NodeJS.Signals | null): void {
  if (entry.stopped) return;
  const now = Date.now();
  const ran = entry.since ? now - entry.since : 0;
  entry.child = null;
  entry.since = null;
  remember(entry, `! exited ${signal ?? `with ${code ?? 'no status'}`}`);
  entry.crashes = [...entry.crashes.filter((at) => now - at < CRASH_WINDOW_MS), now];
  if (entry.crashes.length >= CRASHES_TO_FAIL) {
    log.warn('kept command keeps crashing; pausing its automation', { id: entry.id });
    entry.detail = `Its kept command crashed ${CRASHES_TO_FAIL} times in 10 minutes`;
    stop(entry);
    getAutomationRepo().setState(entry.id, { failing_since: now, reason: entry.detail });
    setStoredState(entry.id, 'failed');
    const name = readDefinition(entry.id)?.name ?? entry.id;
    void wakeFollower(
      null,
      `The automation ${name} (${entry.id}) is Failed: ${entry.detail}`,
      { kind: 'event', text: `${name} is Failed` },
      automationKey(entry.id),
    ).catch(() => undefined);
    return;
  }
  if (ran >= SETTLED_MS) entry.backoff = FIRST_BACKOFF_MS;
  const wait = entry.backoff;
  entry.backoff = Math.min(entry.backoff * 2, MAX_BACKOFF_MS);
  entry.timer = setTimeout(() => void launch(entry), wait);
  entry.timer.unref?.();
}

/** Restarting more than once in ten minutes: the automation still runs, but is Degraded. */
export function keptRestarting(id: string): boolean {
  const entry = kept.get(id);
  return !!entry && entry.crashes.filter((at) => Date.now() - at < CRASH_WINDOW_MS).length > 1;
}

export function keptStatus(id: string): { since: number | null; restarts: number; detail?: string } {
  const entry = kept.get(id);
  if (!entry) return { since: null, restarts: 0 };
  return {
    since: entry.since,
    restarts: entry.crashes.filter((at) => Date.now() - at < CRASH_WINDOW_MS).length,
    ...(entry.detail && { detail: entry.detail }),
  };
}

export function keptLog(id: string, limit: number): { lines: string[]; running: boolean } {
  const def = requireDefinition(id);
  if (!def.triggers.some((t) => t.kind === 'endpoint' && t.keepRunning)) {
    throw new AutomationError(400, `${id} keeps no command running`);
  }
  const entry = kept.get(id);
  return { lines: entry ? entry.lines.slice(-limit) : [], running: !!entry?.child };
}
