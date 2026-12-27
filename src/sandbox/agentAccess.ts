/**
 * Which agents a sandbox has the pack of, among those whose pack the shared
 * profile leaves out. It is settled when the user starts something. What a
 * sandboxed agent starts has only what its own sandbox has, and it steers only
 * sessions with no more: either would otherwise reach another agent's login.
 */

import { NAMED_AGENT_IDS, NAMED_AGENTS, type ChatAgentId } from '../agents/registry';
import { sameSandbox, type SandboxSpec } from './types';

const APART = NAMED_AGENT_IDS.filter((id) => !NAMED_AGENTS[id].sandbox.inSharedProfile);

/** A sandboxed caller's sandbox, as what it starts takes it. */
export function settled(spec: SandboxSpec): SandboxSpec {
  return { ...spec, agents: spec.agents ?? [] };
}

/** Whether a caller in `caller` may steer a session in `target`. */
export function withinSandbox(target: SandboxSpec | null | undefined, caller: SandboxSpec): boolean {
  return sameSandbox(target, caller) && (target?.agents ?? []).every((id) => caller.agents?.includes(id));
}

/** The sandbox a chat with `agent` runs in. Throws where the sandboxed agent opening it has no access to that one. */
export function sandboxForAgent({ agents, ...spec }: SandboxSpec, agent: ChatAgentId): SandboxSpec {
  const apart = APART.find((id) => id === agent);
  if (!apart) return spec;
  if (agents && !agents.includes(apart)) {
    const { label } = NAMED_AGENTS[apart];
    throw new Error(`${label}'s login is outside your sandbox, so only the user can open a chat with it here`);
  }
  return { ...spec, agents: [apart] };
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
    .replace(/((?:^|[\s/])(?:ba|z|da|k|fi)?sh\s+(?:-\w+\s+)*-\w*c\s+)(['"])([\s\S]*?)\2/g, '$1$3')
    .replace(/'([^']*)'|"((?:\\.|[^"\\])*)"/g, (_, single?: string, double?: string) => {
      const text = single ?? double ?? '';
      return /\s/.test(text) ? '""' : text;
    });
  return new RegExp(String.raw`(?:^|[\s;&|()/])${binary}(?=$|[\s;&|()])`).test(words);
}
