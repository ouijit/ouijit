import { isCaptureMode } from '../capture/captureMode';
import { getAutomationRepo } from '../db';
import type { AutomationDefinition } from './definition';
import { listDefinitions } from './folder';
import { deliver, logSkipped } from './intake';
import { nextRun } from './schedule';

/** Checked at least this often, so a clock change or a machine waking is noticed. */
const RECHECK_MS = 60_000;
/** Missed times logged as skipped after a long sleep, at most. */
const MAX_SKIPPED = 50;

const key = (at: number) => `schedule:${new Date(at).toISOString().slice(0, 16)}`;

/** Every time one of its schedules came due in (after, until], oldest first. */
export function dueTimes(def: AutomationDefinition, after: number, until: number): number[] {
  const times = new Set<number>();
  for (const trigger of def.triggers) {
    if (trigger.kind !== 'schedule') continue;
    let at = nextRun(trigger, new Date(after)).getTime();
    while (at <= until && times.size < 1000) {
      times.add(at);
      at = nextRun(trigger, new Date(at)).getTime();
    }
  }
  return [...times].sort((a, b) => a - b);
}

/**
 * Delivers what came due since it last looked. One run for what was missed:
 * the latest time runs, and the ones before it, missed while the machine
 * slept or ouid was stopped, are logged as skipped. A tick while a run is
 * going or waiting is folded into the one already waiting.
 */
export function tick(now = Date.now()): void {
  const repo = getAutomationRepo();
  for (const def of listDefinitions()) {
    if (def.state !== 'active' || !def.triggers.some((t) => t.kind === 'schedule')) continue;
    const through = repo.state(def.id).scheduled_through;
    if (through === null) {
      repo.setState(def.id, { scheduled_through: now });
      continue;
    }
    const due = dueTimes(def, through, now);
    repo.setState(def.id, { scheduled_through: now });
    if (!due.length) continue;
    const latest = due[due.length - 1];
    for (const missed of due.slice(Math.max(0, due.length - 1 - MAX_SKIPPED), -1)) {
      logSkipped(def.id, { source: 'schedule', key: key(missed), words: 'Schedule' }, missed);
    }
    if (repo.pending(def.id).some((d) => d.source === 'schedule')) continue;
    deliver(def, { source: 'schedule', key: key(latest), words: 'Schedule' }, now);
  }
}

function nextDue(now: number): number {
  let soonest = now + RECHECK_MS;
  for (const def of listDefinitions()) {
    if (def.state !== 'active') continue;
    for (const trigger of def.triggers) {
      if (trigger.kind === 'schedule') soonest = Math.min(soonest, nextRun(trigger, new Date(now)).getTime());
    }
  }
  return soonest;
}

let timer: NodeJS.Timeout | null = null;

/** Starts the scheduler, or sets it to the soonest time again after an automation changes. */
export function startScheduler(): void {
  if (isCaptureMode()) return;
  if (timer) clearTimeout(timer);
  const wait = Math.max(0, nextDue(Date.now()) - Date.now()) + 50;
  timer = setTimeout(() => {
    tick();
    startScheduler();
  }, wait);
  timer.unref?.();
}

export function stopScheduler(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}
