/**
 * Moves to Done whose sessions run on until a window has the user's answer
 * about the hook. The question lives in the window, so if the window goes, the
 * answer is taken as Skip and the sessions end.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { inScope, type SessionsEnded } from '../endedScope';
import { hasPushListeners, tapPushes } from '../ipc/helpers';
import type { IpcPushContract } from '../ipc/contract';
import { getLogger } from '../logger';
import { getOuidDir } from '../paths';
import { routeCall } from './machines';

const heldLog = getLogger().scope('ouid:held-moves');

/** Longer than an update's restart, or a machine's dropped connection, which the window outlives. */
const ALONE_MS = 10 * 60_000;
const CHECK_MS = 60_000;

interface HeldMove {
  projectPath: string;
  taskNumber: number;
  dropped?: boolean;
}

let held: HeldMove[] = [];
let watching = false;

const heldFile = () => path.join(getOuidDir(), 'held-moves.json');

function keep(next: HeldMove[]): void {
  if (next.length === 0 && held.length === 0) return;
  held = next;
  fs.writeFileSync(heldFile(), JSON.stringify(held), { mode: 0o600 });
}

function load(): HeldMove[] {
  try {
    const moves = JSON.parse(fs.readFileSync(heldFile(), 'utf8')) as unknown;
    return Array.isArray(moves) ? (moves as HeldMove[]) : [];
  } catch {
    return [];
  }
}

/** The window that held them is gone: closed, reloaded or quit. */
export function dropHeldMoves(): void {
  keep(held.map((move) => ({ ...move, dropped: true })));
  if (watching) void endDropped();
}

/** One on a machine that cannot be reached stays, to be tried again. */
async function endDropped(): Promise<void> {
  await Promise.all(
    held
      .filter((move) => move.dropped)
      .map(async (move) => {
        try {
          await routeCall('sessions:end-task', [move.projectPath, move.taskNumber, []]);
          keep(held.filter((other) => other !== move));
        } catch (error) {
          heldLog.warn('could not end the sessions of a move', { ...move, error: String(error) });
        }
      }),
  );
}

/** Before any push, so none is missed. */
export function trackHeldMoves(): void {
  held = load();
  tapPushes((channel, args) => {
    if (channel === 'cli:task-completed') {
      const { project, taskNumber, requestId } = args[0] as IpcPushContract['cli:task-completed']['args'][0];
      if (requestId === undefined) return;
      const others = held.filter((move) => move.projectPath !== project || move.taskNumber !== taskNumber);
      keep([...others, { projectPath: project, taskNumber }]);
    } else if (channel === 'sessions:ended') {
      const { scope } = args[0] as SessionsEnded;
      const left = held.filter((move) => !inScope(scope, '', move));
      if (left.length < held.length) keep(left);
    }
  });
}

/** Once terminals are back, so there is something to end. */
export function watchHeldMoves(aloneMs = ALONE_MS): void {
  watching = true;
  let heardAt = Date.now();
  setInterval(
    () => {
      if (hasPushListeners()) heardAt = Date.now();
      if (Date.now() - heardAt >= aloneMs) dropHeldMoves();
      else void endDropped();
    },
    Math.min(CHECK_MS, aloneMs),
  ).unref();
  void endDropped();
}
