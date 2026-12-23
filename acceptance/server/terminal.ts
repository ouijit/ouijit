import { spawnSync } from 'node:child_process';
import type { Ouid } from '../harness/ouid';
import { until } from '../harness/ouid';

export interface Printed {
  text: () => string;
  waitFor: (needle: string, timeoutMs?: number) => Promise<void>;
}

export function output(ouid: Ouid, ptyId: string): Printed {
  let text = '';
  ouid.onPush((channel, args) => {
    if (channel === `pty:data:${ptyId}`) text += String(args[0]);
  });
  return {
    text: () => text,
    waitFor: async (needle, timeoutMs) => {
      await until(`${ptyId} printed ${needle}`, () => text.includes(needle), timeoutMs).catch(() => {
        throw new Error(`never printed ${needle}; got ${JSON.stringify(text.slice(-500))}`);
      });
    },
  };
}

export interface Spawned {
  success: boolean;
  ptyId: string;
  error?: string;
}

export async function spawnTerminal(ouid: Ouid, cwd: string, extra: Record<string, unknown> = {}): Promise<Spawned> {
  return ouid.call<Spawned>('pty:spawn', { cwd, projectPath: cwd, cols: 80, rows: 24, ...extra });
}

/** Run without a shell: on Linux, `pgrep -f` and `pkill -f` match a shell whose command line holds their pattern. */
export function pids(pattern: string): string {
  return spawnSync('pgrep', ['-f', '--', pattern], { encoding: 'utf8' }).stdout.trim();
}

export function signalAll(pattern: string, signal: 'TERM' | 'KILL'): void {
  spawnSync('pkill', [`-${signal}`, '-f', '--', pattern]);
}
