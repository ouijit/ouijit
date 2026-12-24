import { spawnSync } from 'node:child_process';

/** Every process with a path under `dir` in its command line, as `<pid> <command>`. */
export function processesIn(dir: string): string[] {
  return spawnSync('pgrep', ['-fl', '--', dir], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
}

/** Waits for them all to go, and says whether they did. */
export async function goneFrom(dir: string, withinMs: number): Promise<boolean> {
  const deadline = Date.now() + withinMs;
  while (processesIn(dir).length > 0) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return true;
}

export async function endProcessesIn(dir: string): Promise<void> {
  for (const signal of ['-TERM', '-KILL']) {
    spawnSync('pkill', [signal, '-f', '--', dir]);
    if (await goneFrom(dir, 10_000)) return;
  }
  throw new Error(`Processes from ${dir} would not end`);
}
