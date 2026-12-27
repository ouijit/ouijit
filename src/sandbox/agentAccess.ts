/**
 * Which agents a sandbox has the pack of, among those whose pack the shared
 * profile leaves out. It is settled when the user starts something, and what a
 * sandboxed agent starts takes its own sandbox's: one that could name a command
 * to run would otherwise reach another agent's login.
 */

import { NAMED_AGENT_IDS, NAMED_AGENTS, type ChatAgentId } from '../agents/registry';
import type { SandboxSpec } from './types';

const APART = NAMED_AGENT_IDS.filter((id) => !NAMED_AGENTS[id].sandbox.inSharedProfile);

/** The sandbox a chat with `agent` runs in, whoever opened it. */
export function sandboxForAgent({ agents: _, ...spec }: SandboxSpec, agent: ChatAgentId): SandboxSpec {
  const apart = APART.filter((id) => id === agent);
  return apart.length > 0 ? { ...spec, agents: apart } : spec;
}

/** The sandbox a command runs in: with the agents it runs, unless they are settled already. */
export function sandboxForCommand(spec: SandboxSpec, command: string): SandboxSpec {
  if (spec.agents) return spec;
  const run = APART.filter((id) => runs(command, NAMED_AGENTS[id].command));
  return run.length > 0 ? { ...spec, agents: run } : spec;
}

/** Whether a command line has `binary` as a word of its own, outside any quoted text but a shell's `-c`. */
function runs(command: string, binary: string): boolean {
  const words = command
    .replace(/(\s-\w*c\s+)(['"])([\s\S]*?)\2/g, '$1$3')
    .replace(/'([^']*)'|"((?:\\.|[^"\\])*)"/g, (_, single?: string, double?: string) => {
      const text = single ?? double ?? '';
      return /\s/.test(text) ? '""' : text;
    });
  return new RegExp(String.raw`(?:^|[\s;&|()/])${binary}(?=$|[\s;&|()])`).test(words);
}
