import type { AutomationSummary, AutomationView, RunView } from '../../automations/types';

const DAY_MS = 24 * 60 * 60_000;

/** "9:14" today, "Thu" within the week, "Dec 3" before that. */
export function clock(at: number, now = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) {
    return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
  if (now - at < 6 * DAY_MS) return date.toLocaleDateString(undefined, { weekday: 'short' });
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** A row's time: "9:45" today, "Sun 23:45" this week, "Dec 14 9:00" before. */
export function stamp(at: number, now = Date.now()): string {
  const date = new Date(at);
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (date.toDateString() === new Date(now).toDateString()) return time;
  const day =
    now - at < 6 * DAY_MS
      ? date.toLocaleDateString(undefined, { weekday: 'short' })
      : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `${day} ${time}`;
}

/** "4m", "2h", "3d": how far off a time is. */
function away(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

const stopped = (a: AutomationSummary) => a.state === 'running' || a.state === 'paused' || a.state === 'failed';

export function timeLine(a: AutomationSummary, now = Date.now()): string | null {
  if (stopped(a)) return null;
  if (a.next !== null) return `in ${away(a.next - now)}`;
  return a.last !== null ? clock(a.last, now) : null;
}

export function timeWords(a: AutomationSummary, now = Date.now()): string | null {
  if (stopped(a)) return null;
  if (a.next !== null) return `Next run in ${away(a.next - now)}`;
  return a.last !== null ? `Last run ${clock(a.last, now)}` : null;
}

export function took(run: RunView): string {
  if (run.endedAt === null) return '';
  const ms = run.endedAt - run.startedAt;
  if (ms < 10_000) return `${(Math.max(100, ms) / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

const ended = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

export function sentence(a: AutomationView, now = Date.now()): string {
  if (a.waitingOn) return 'A run is waiting on your answer. Answering it clears this.';
  switch (a.state) {
    case 'running':
      return 'Running now.';
    case 'paused':
      return 'Paused.';
    case 'failed':
      return a.reason
        ? `Paused after ${a.failures} failed runs in a row: ${ended(a.reason)}`
        : 'Paused after failed runs.';
    case 'degraded':
      return a.reason
        ? `The last run failed: ${ended(a.reason)} It still runs.`
        : 'The last run failed. It still runs.';
    case 'draft':
      return 'A draft. Nothing runs until it’s created.';
    case 'active':
      if (a.next !== null) return `Active. Next run ${clock(a.next, now)}, in ${away(a.next - now)}.`;
      return a.last !== null ? `Active. Last ran ${clock(a.last, now)}.` : 'Active. It hasn’t run yet.';
  }
}
