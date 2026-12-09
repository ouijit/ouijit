import * as fs from 'node:fs';
import * as path from 'node:path';
import { chatHost } from '../chat/host';
import { stillWorking } from '../chat/model';
import { getOuidDir } from '../paths';
import { getLogger } from '../logger';

const drainLog = getLogger().scope('ouid:drain');

let draining = false;

export function isDraining(): boolean {
  return draining;
}

/** A turn in progress, or one waiting on an approval, holds a restart: its agent would end with it. */
function busy(): string[] {
  return chatHost
    .list()
    .filter((info) => stillWorking(info) || info.status === 'awaiting')
    .map((info) => info.id);
}

/** Resolves at the first moment no chat has a turn running. */
export function drainChats(): Promise<void> {
  draining = true;
  drainLog.info('draining', { busy: busy() });
  return new Promise((resolve) => {
    const check = () => {
      if (busy().length > 0) return;
      unsubscribe();
      drainLog.info('drained');
      resolve();
    };
    const unsubscribe = chatHost.subscribe(() => check());
    check();
  });
}

function liveFile(): string {
  return path.join(getOuidDir(), 'live-chats.json');
}

/**
 * The chats running now, kept on disk as they start and stop, so ouid starting
 * again after a restart or a crash resumes the ones that were.
 */
export function rememberLiveChats(): void {
  fs.writeFileSync(liveFile(), JSON.stringify(liveIds()), { mode: 0o600 });
}

function liveIds(): string[] {
  return chatHost
    .list()
    .filter((info) => info.status !== 'exited')
    .map((info) => info.id);
}

export function trackLiveChats(): void {
  let known = JSON.stringify(liveIds());
  chatHost.subscribe((_id, { event }) => {
    if (event.type !== 'session' || !event.patch.status) return;
    const now = JSON.stringify(liveIds());
    if (now === known) return;
    known = now;
    rememberLiveChats();
  });
}

export function liveChatsAtLastStop(): string[] {
  try {
    const ids = JSON.parse(fs.readFileSync(liveFile(), 'utf8')) as unknown;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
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
  await drainChats();
  setImmediate(() => void stopHandler?.('update'));
}

/** End every terminal and chat, and exit. Only an e2e run's app asks for this. */
export function shutdownOuid(): Promise<void> {
  return stopHandler?.('shutdown') ?? Promise.resolve();
}
