import * as fs from 'node:fs';
import * as path from 'node:path';
import { chatHost } from '../chat/host';
import { holdsRestart } from '../chat/model';
import { holdQueues } from '../chat/promptDelivery';
import { getOuidDir } from '../paths';
import { getLogger } from '../logger';
import { DOWN_GRACE_MS } from '../ptyManager';

const drainLog = getLogger().scope('ouid:drain');

let draining = false;

export function isDraining(): boolean {
  return draining;
}

function busy(): string[] {
  return chatHost
    .list()
    .filter(holdsRestart)
    .map((info) => info.id);
}

let cancelDrain: (() => void) | null = null;

/**
 * Resolves true at the first moment no chat has a turn running, or false if the wait is cancelled first.
 * Meanwhile no queued message starts a turn: the next ouid sends it.
 */
export function drainChats(): Promise<boolean> {
  draining = true;
  holdQueues(true);
  drainLog.info('draining', { busy: busy() });
  return new Promise((resolve) => {
    const finish = (drained: boolean) => {
      unsubscribe();
      cancelDrain = null;
      if (!drained) {
        draining = false;
        chatHost.sendHeldQueues();
      }
      drainLog.info(drained ? 'drained' : 'drain cancelled');
      resolve(drained);
    };
    const check = () => {
      if (busy().length === 0) finish(true);
    };
    const unsubscribe = chatHost.subscribe(() => check());
    cancelDrain = () => finish(false);
    check();
  });
}

/** Stop waiting to restart: ouid carries on as it is. */
export function cancelRestart(): boolean {
  if (!cancelDrain) return false;
  cancelDrain();
  return true;
}

function liveFile(): string {
  return path.join(getOuidDir(), 'live-chats.json');
}

export interface LiveChat {
  id: string;
  /** In a turn, or waiting on an approval in one; unknown for a list an older ouid wrote. */
  midTurn?: boolean;
}

/**
 * The chats running now, and whether each is mid-turn, kept on disk as that
 * changes, so ouid starting again after a restart or a crash resumes the ones
 * that were. Read here rather than from the stored session, whose status
 * shutting down overwrites.
 */
export function rememberLiveChats(): void {
  fs.writeFileSync(liveFile(), JSON.stringify(liveChats()), { mode: 0o600 });
}

/** When each chat whose agent ended on its own did, as a machine going down ends agents and ouid in no set order. */
const endedAt = new Map<string, number>();

function liveChats(): LiveChat[] {
  const now = Date.now();
  return chatHost
    .list()
    .filter((info) => info.role !== 'automation')
    .filter((info) => info.status !== 'exited' || now - (endedAt.get(info.id) ?? -Infinity) < DOWN_GRACE_MS)
    .map((info) => ({ id: info.id, midTurn: holdsRestart(info) }));
}

export function trackLiveChats(): void {
  let known = JSON.stringify(liveChats());
  const update = () => {
    const now = JSON.stringify(liveChats());
    if (now === known) return;
    known = now;
    rememberLiveChats();
  };
  chatHost.subscribe((id, { event }) => {
    if (event.type !== 'session' || !event.patch.status) return;
    if (event.patch.status === 'exited') {
      endedAt.set(id, Date.now());
      setTimeout(update, DOWN_GRACE_MS).unref();
    } else endedAt.delete(id);
    update();
  });
}

export function liveChatsAtLastStop(): LiveChat[] {
  try {
    const chats = JSON.parse(fs.readFileSync(liveFile(), 'utf8')) as unknown;
    if (!Array.isArray(chats)) return [];
    return chats.flatMap((chat: unknown): LiveChat[] => {
      if (typeof chat === 'string') return [{ id: chat }];
      const { id, midTurn } = (chat ?? {}) as Partial<LiveChat>;
      return typeof id === 'string' ? [{ id, ...(typeof midTurn === 'boolean' && { midTurn }) }] : [];
    });
  } catch {
    return [];
  }
}

type StopHandler = (how: 'restart' | 'shutdown' | 'update') => Promise<void>;
let stopHandler: StopHandler | null = null;

export function onStop(handler: StopHandler): void {
  stopHandler = handler;
}

/** Wait for every chat turn to end, then exit to be started again, as an update needs. */
export function restartOuid(): Promise<void> {
  return stopHandler?.('restart') ?? Promise.resolve();
}

/** Wait for every chat turn to end, then exit just after the caller hears so, not to be started again. */
export async function stopForUpdate(): Promise<void> {
  if (!(await drainChats())) return;
  setImmediate(() => void stopHandler?.('update'));
}

/** End every terminal and chat, and exit. Only an e2e run's app asks for this. */
export function shutdownOuid(): Promise<void> {
  return stopHandler?.('shutdown') ?? Promise.resolve();
}
