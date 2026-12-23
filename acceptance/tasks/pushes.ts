import type { Ouid } from '../harness/ouid';

export interface Pushes {
  /** Payloads (first arg) of every `channel` push so far, oldest first. */
  of<T = Record<string, unknown>>(channel: string): T[];
  /** Waits for the next `channel` push after the ones already taken, and takes it. */
  next<T = Record<string, unknown>>(channel: string, timeoutMs?: number): Promise<T>;
  clear(): void;
}

/**
 * Records ouid's pushes in order. One socket delivers them in the order ouid
 * sent them, so a push still missing once a later one has arrived never came.
 */
export function recordPushes(ouid: Ouid): Pushes {
  let seen: Array<{ channel: string; payload: unknown }> = [];
  const taken = new Map<string, number>();
  ouid.onPush((channel, args) => {
    if (!channel.startsWith('pty:data:')) seen.push({ channel, payload: args.length > 1 ? args : args[0] });
  });
  const of = <T>(channel: string) => seen.filter((push) => push.channel === channel).map((push) => push.payload as T);
  return {
    of,
    async next<T>(channel: string, timeoutMs = 15_000) {
      const deadline = Date.now() + timeoutMs;
      const index = taken.get(channel) ?? 0;
      while (of(channel).length <= index) {
        if (Date.now() > deadline) throw new Error(`no ${channel} push within ${timeoutMs} ms`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      taken.set(channel, index + 1);
      return of<T>(channel)[index];
    },
    clear() {
      seen = [];
      taken.clear();
    },
  };
}
