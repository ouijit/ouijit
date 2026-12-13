import { randomUUID } from 'node:crypto';
import { outputTail } from './askOutput';
import type { AskAnswer, AskRunEnd, AskState, Decision, DecisionChoice } from './ask';

/**
 * Every ask for the life of the app: waiting on the user until decided, then
 * however it went, which is what its asker reads back.
 */
interface AskRecord {
  decision: Decision;
  state: AskState;
  privately?: boolean;
  exitCode?: number | null;
  stopped?: boolean;
  output?: string;
  startedAt?: number;
  endedAt?: number;
  /** Nobody is left to tell: whatever asked is gone. */
  quiet?: boolean;
  settle?: (choice: DecisionChoice, quiet: boolean) => Promise<void>;
  onSettled?: (answer: AskAnswer, quiet: boolean) => void;
}

export type AskChange = Readonly<
  Pick<AskRecord, 'decision' | 'state' | 'privately' | 'exitCode' | 'stopped' | 'output' | 'startedAt' | 'endedAt'>
>;

const asks = new Map<string, AskRecord>();
const listeners = new Set<(decisions: Decision[]) => void>();
const askListeners = new Set<(ask: AskChange) => void>();
const waiters = new Map<string, Set<() => void>>();

/** What waits on the user. */
export function decisions(): Decision[] {
  return [...asks.values()].filter((a) => a.state === 'pending').map((a) => a.decision);
}

export function onDecisionsChange(listener: (decisions: Decision[]) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function onAskChange(listener: (ask: AskChange) => void): () => void {
  askListeners.add(listener);
  return () => askListeners.delete(listener);
}

function changed(record: AskRecord): void {
  for (const listener of askListeners) listener(record);
  const all = decisions();
  for (const listener of listeners) listener(all);
}

function answerOf(id: string, record: AskRecord): AskAnswer {
  if (record.state !== 'exited') return { id, status: record.state };
  const ended = {
    id,
    status: 'exited',
    exitCode: record.exitCode ?? null,
    ...(record.stopped && { stopped: true }),
  } as const;
  if (record.privately) return { ...ended, private: true };
  return { ...ended, output: record.output ?? '' };
}

function settled(id: string, record: AskRecord): void {
  record.onSettled?.(answerOf(id, record), !!record.quiet);
  for (const wake of waiters.get(id) ?? []) wake();
  waiters.delete(id);
}

/** `onSettled` hears once that it was declined, ended or opened, and whether anyone is left to tell. */
export function hold(
  decision: Omit<Decision, 'id' | 'at'>,
  settle: NonNullable<AskRecord['settle']>,
  onSettled?: AskRecord['onSettled'],
): string {
  const id = randomUUID();
  const record: AskRecord = { decision: { ...decision, id, at: Date.now() }, state: 'pending', settle, onSettled };
  asks.set(id, record);
  changed(record);
  return id;
}

export function isHeld(id: string): boolean {
  return asks.get(id)?.state === 'pending';
}

/** Decided once. False when it was already decided, here or in another window. */
export async function decide(id: string, choice: DecisionChoice, quiet = false): Promise<boolean> {
  const record = asks.get(id);
  if (!record || record.state !== 'pending') return false;
  const settle = record.settle!;
  delete record.settle;
  record.quiet = quiet;
  if (choice.kind === 'decline') {
    record.state = 'declined';
    record.endedAt = Date.now();
  } else {
    record.state = 'running';
    record.privately = !!choice.privately;
    record.startedAt = Date.now();
  }
  changed(record);
  if (record.state === 'declined') settled(id, record);
  await settle(choice, quiet);
  return true;
}

export function ended(id: string, run: AskRunEnd): void {
  const record = asks.get(id);
  if (record?.state !== 'running') return;
  record.state = 'exited';
  record.exitCode = run.exitCode;
  if (run.stopped) record.stopped = true;
  record.output = record.privately ? undefined : outputTail(run.output);
  record.endedAt = Date.now();
  changed(record);
  settled(id, record);
}

/** An approved ask that opened in a tab, or could not run at all. */
export function startedAs(id: string, state: 'opened' | 'declined'): void {
  const record = asks.get(id);
  if (record?.state !== 'running') return;
  record.state = state;
  record.endedAt = Date.now();
  changed(record);
  settled(id, record);
}

export function askRecord(id: string): { decision: Decision; answer: AskAnswer } | null {
  const record = asks.get(id);
  return record ? { decision: record.decision, answer: answerOf(id, record) } : null;
}

/** Its answer once it is declined, ended or opened, or as it stands after `ms`. */
export function answerWithin(id: string, ms: number): Promise<AskAnswer> {
  const now = () => answerOf(id, asks.get(id)!);
  const record = asks.get(id);
  if (!record || (record.state !== 'pending' && record.state !== 'running')) return Promise.resolve(now());
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiters.get(id)?.delete(wake);
      resolve(now());
    }, ms);
    timer.unref?.();
    const wake = () => {
      clearTimeout(timer);
      resolve(now());
    };
    if (!waiters.has(id)) waiters.set(id, new Set());
    waiters.get(id)!.add(wake);
  });
}

/** What asked is gone, so what it waits on goes with it, declined. */
export async function dropDecisionsFrom(from: string): Promise<void> {
  const ids = [...asks.entries()]
    .filter(([, a]) => a.state === 'pending' && a.decision.from === from)
    .map(([id]) => id);
  for (const id of ids) await decide(id, { kind: 'decline' }, true);
}
