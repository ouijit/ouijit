import { spawnSync } from 'node:child_process';
import { cliBin, command, until, type Ouid } from '../harness/ouid';

export interface Terminal {
  id: string;
  /** Everything it printed to this ouid since `watch`, escapes and all. */
  output(): string;
  write(line: string): void;
  waitFor(pattern: RegExp, timeoutMs?: number): Promise<RegExpExecArray>;
}

export function watch(ouid: Ouid, id: string): Terminal {
  let printed = '';
  ouid.onPush((channel, args) => {
    if (channel === `pty:data:${id}`) printed += String(args[0]);
  });
  return {
    id,
    output: () => printed,
    write: (line) => ouid.send('pty:write', id, `${line}\r`),
    waitFor: (pattern, timeoutMs) => until(`terminal ${id} prints ${pattern}`, () => pattern.exec(printed), timeoutMs),
  };
}

export async function spawnTerminal(
  ouid: Ouid,
  options: { cwd: string; projectPath?: string; [key: string]: unknown },
): Promise<Terminal> {
  const spawned = await ouid.call<{ success: boolean; ptyId?: string; error?: string }>('pty:spawn', {
    projectPath: options.cwd,
    cols: 120,
    rows: 30,
    ...options,
  });
  if (!spawned.success || !spawned.ptyId) throw new Error(`pty:spawn: ${spawned.error}`);
  const terminal = watch(ouid, spawned.ptyId);
  terminal.write('echo "shell-$((40 + 2))"');
  await terminal.waitFor(/shell-42/);
  return terminal;
}

export const cliInShell = command(cliBin, [])
  .flat()
  .map((part) => `'${part.replace(/'/g, `'\\''`)}'`)
  .join(' ');

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function parentOf(pid: number): number {
  return Number(spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim());
}

/** Pids whose command line holds `marker`; markers are unique to a test, so these are its own. */
export function running(marker: string): number[] {
  const out = spawnSync('pgrep', ['-f', '--', marker], { encoding: 'utf8' }).stdout.trim();
  return out ? out.split('\n').map(Number) : [];
}
