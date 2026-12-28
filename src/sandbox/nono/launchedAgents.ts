import * as path from 'node:path';
import { NAMED_AGENT_IDS, NAMED_AGENTS, type NamedAgentId } from '../../agents/registry';
import type { SandboxLaunch } from '../types';

const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;

/** Whether a shell reading `script` runs `command`: first, or after a separator, past any `NAME=value` and `exec`. */
function invokes(script: string, command: string): boolean {
  return new RegExp(
    String.raw`(?:^|[;&|(\n])\s*(?:(?:\w+=\S*|exec|env|command)\s+)*(?:[^\s;&|()]*\/)?${command}(?=$|[\s;&|)])`,
  ).test(script.replace(QUOTED, '""'));
}

/** The agents a launch runs, as a chat's or as the command its shell starts with, whose pack the shared profile leaves out. */
export function agentsNeedingOwnProfile({ file, args, env }: SandboxLaunch): NamedAgentId[] {
  const scripts = [env.OUIJIT_STARTUP_COMMAND, args[0] === '-c' ? args[1] : undefined];
  return NAMED_AGENT_IDS.filter((id) => {
    const { command, sandbox } = NAMED_AGENTS[id];
    if (sandbox.inSharedProfile) return false;
    return path.basename(file) === command || scripts.some((script) => script && invokes(script, command));
  });
}
