import * as path from 'node:path';
import type { SandboxLaunch } from '../types';

const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;
/** `agy` where a shell reads a command: first, or after a separator, past any `NAME=value` and `exec`. */
const AGY_COMMAND = /(?:^|[;&|(\n])\s*(?:(?:\w+=\S*|exec|env|command)\s+)*(?:[^\s;&|()]*\/)?agy(?=$|[\s;&|)])/;

/** Whether a launch runs Antigravity: as a chat's agent, or as the command its shell starts with. */
export function runsAntigravity({ file, args, env }: SandboxLaunch): boolean {
  if (path.basename(file) === 'agy') return true;
  const script = args[0] === '-c' ? args[1] : undefined;
  return [env.OUIJIT_STARTUP_COMMAND, script].some(
    (command) => command && AGY_COMMAND.test(command.replace(QUOTED, '""')),
  );
}
