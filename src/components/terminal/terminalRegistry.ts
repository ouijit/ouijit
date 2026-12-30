/**
 * Where live terminals are looked up by PTY id.
 *
 * Free of runtime imports so anything can reach a terminal without pulling in
 * xterm, and typed by an interface so it does not import terminalReact.
 */
import type { RegisteredTerminal } from './terminalTypes';

export const terminalInstances = new Map<string, RegisteredTerminal>();

/** Ends the script or shell a panel shows, with its view. */
export function endRunner(runner: RegisteredTerminal): void {
  void window.api.sessions.end(runner.ptyId).catch(() => {});
  runner.dispose();
}

const restoresInFlight = new Map<string, Promise<unknown>>();

const POLL_MS = 50;

/**
 * Restore `ptyId` at most once across concurrent callers. A caller that loses
 * the race awaits the winner rather than skipping ahead, so the terminal list
 * is final by the time it returns.
 */
export function restoreTerminalOnce(ptyId: string, restore: () => Promise<unknown>): Promise<void> {
  return restoreTerminalsOnce([ptyId], restore);
}

/** `restoreTerminalOnce` for many at once: `restore` is given the ones no other caller has taken. */
export async function restoreTerminalsOnce(
  ptyIds: string[],
  restore: (claimed: string[]) => Promise<unknown>,
): Promise<void> {
  const claimed: string[] = [];
  const others = new Set<Promise<unknown>>();
  for (const ptyId of ptyIds) {
    const inFlight = restoresInFlight.get(ptyId);
    if (inFlight) others.add(inFlight);
    else if (!terminalInstances.has(ptyId)) claimed.push(ptyId);
  }
  // The winner reports its own failure; the loser only needs it to be over.
  const theirs = Promise.all([...others].map((other) => other.catch(() => {})));
  if (claimed.length === 0) {
    await theirs;
    return;
  }

  const pending = restore(claimed);
  for (const ptyId of claimed) restoresInFlight.set(ptyId, pending);
  try {
    await Promise.all([pending, theirs]);
  } finally {
    for (const ptyId of claimed) restoresInFlight.delete(ptyId);
  }
}

/**
 * The terminal for `ptyId` once it can take changes, waiting up to `timeoutMs`.
 * Resolves with null if none arrives.
 *
 * Being in `terminalInstances` is not enough: a reconnecting terminal lands
 * there at `bind` and only then restores its snapshot, and that restore
 * replaces `panels` wholesale — so a panel added in between is silently
 * dropped.
 */
export async function whenTerminalReady(ptyId: string, timeoutMs: number): Promise<RegisteredTerminal | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const instance = terminalInstances.get(ptyId);
    if (instance && !restoresInFlight.has(ptyId)) return instance;
    if (Date.now() >= deadline) return instance ?? null;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
