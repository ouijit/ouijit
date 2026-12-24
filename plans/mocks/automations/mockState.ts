/**
 * The mock's switches, read from the URL (the toolbar rewrites it and reloads):
 *   ?part=row|view|machines|page|inbox|chat  which part of the design is on screen
 *   &a=<id>                          the automation open in the page part
 *   &state=active|running|paused|degraded|failed   the meza PR automation's state
 *   &step=draft|created              the Chat flow: Chat's draft, or after Create
 *   &pin=1|0                         File ~/Inbox (standalone) pinned to the band; on by default in the row part
 *   &t=add|schedule|event|endpoint|edit   the Triggers part: Add trigger open, a new one of a kind, or the first edited
 *   &at=deliveries                   scrolled to the delivery log
 *   &run=<id>                        a run's transcript open on the automation page
 *   &theme=light
 */
const q = new URLSearchParams(location.search);

export type Part = 'row' | 'view' | 'machines' | 'page' | 'inbox' | 'chat' | 'sheet';
export type AutoState = 'active' | 'running' | 'paused' | 'degraded' | 'failed';

const pick = <T extends string>(key: string, options: readonly T[], fallback: T): T => {
  const v = q.get(key) as T;
  return options.includes(v) ? v : fallback;
};

export const PART: Part = pick('part', ['row', 'view', 'machines', 'page', 'inbox', 'chat', 'sheet'] as const, 'row');
export const STATE: AutoState = pick(
  'state',
  ['active', 'running', 'paused', 'degraded', 'failed'] as const,
  PART === 'inbox' ? 'degraded' : 'active',
);
export const STEP: 'draft' | 'created' = pick('step', ['draft', 'created'] as const, 'draft');
export const RUN: string | null = q.get('run');
export const SHEET: 'empty' | 'command' | 'both' = pick('sheet', ['empty', 'command', 'both'] as const, 'both');
export type TriggerScene = 'add' | 'schedule' | 'event' | 'endpoint' | 'edit';
export const TRIG = (['add', 'schedule', 'event', 'endpoint', 'edit'] as const).find((t) => t === q.get('t')) ?? null;
export const AT_DELIVERIES = q.get('at') === 'deliveries';
export const AUTO: string = q.get('a') ?? 'a-pr';
export const PINNED_INBOX = (q.get('pin') ?? (PART === 'row' ? '1' : '0')) === '1';
export const THEME: 'dark' | 'light' = q.get('theme') === 'light' ? 'light' : 'dark';

export function go(changes: Record<string, string | null>) {
  const next = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(changes)) {
    if (v === null) next.delete(k);
    else next.set(k, v);
  }
  location.search = next.toString();
}
