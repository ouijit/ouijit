import * as path from 'node:path';
import { NAMED_AGENT_IDS, NAMED_AGENTS, type NamedAgentId } from '../../agents/registry';
import { parseTaskOpening, taskOpeningKey } from '../../chat/preferences';
import { getGlobalSetting, getHooks, getScripts } from '../../db';
import type { SandboxLaunch } from '../types';

const QUOTED = /'([^']*)'|"((?:\\.|[^"\\])*)"/g;

/** Whether a shell reading `script` runs `command`: first, or after a separator, past any `NAME=value`, keyword or `exec`. */
function invokes(script: string, command: string): boolean {
  // A quoted word may be the command. Anything longer is an argument.
  const words = script.replace(QUOTED, (_, single?: string, double?: string) => {
    const text = single ?? double ?? '';
    return /^[^\s;&|()]+$/.test(text) ? text : '""';
  });
  return new RegExp(
    String.raw`(?:^|[;&|(\n])\s*(?:(?:\w+=\S*|exec|env|command|time|if|then|elif|else|while|until|do|!|\{)\s+)*(?:[^\s;&|()]*\/)?${command}(?=$|[\s;&|)])`,
  ).test(words);
}

/** The commands only the user can have written: a sandbox may choose what its own terminals run, but not change these. */
async function savedCommands(projectPath: string): Promise<string[]> {
  const [hooks, scripts, opening] = await Promise.all([
    getHooks(projectPath),
    getScripts(projectPath),
    getGlobalSetting(taskOpeningKey(projectPath)),
  ]);
  return [
    ...Object.values(hooks).map((hook) => hook.command),
    ...scripts.map((script) => script.command),
    ...Object.values(parseTaskOpening(opening).chatHooks).map((hook) => hook.script),
  ];
}

/**
 * The agents a launch runs whose pack the shared profile leaves out: a chat's,
 * or one that a saved hook or script starts. What such a pack grants is kept
 * from the other agents, so a command one of them could have asked for never counts.
 */
export async function agentsNeedingOwnProfile(
  { file, env }: SandboxLaunch,
  projectPath: string,
): Promise<NamedAgentId[]> {
  const apart = NAMED_AGENT_IDS.filter((id) => !NAMED_AGENTS[id].sandbox.inSharedProfile);
  const launched = apart.filter((id) => path.basename(file) === NAMED_AGENTS[id].command);
  const command = env.OUIJIT_STARTUP_COMMAND;
  const started = command ? apart.filter((id) => invokes(command, NAMED_AGENTS[id].command)) : [];
  if (started.length === 0 || !(await savedCommands(projectPath)).includes(command)) return launched;
  return [...new Set([...launched, ...started])];
}
