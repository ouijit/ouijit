/**
 * Which agents a sandbox has the pack of, among those whose pack the shared
 * profile leaves out. What the user starts has those it runs, worked out at
 * each start. What a sandboxed agent starts has only what its own sandbox has,
 * and it steers only sessions with no more: either would otherwise reach
 * another agent's login.
 */

import { NAMED_AGENT_IDS, NAMED_AGENTS, type ChatAgentId } from '../agents/registry';
import { shellPrograms } from './shellPrograms';
import { sameSandbox, type SandboxSpec } from './types';

/** Those of nono's: a Custom launcher runs every agent alike. */
function apartIn({ provider }: SandboxSpec) {
  return provider === 'nono' ? NAMED_AGENT_IDS.filter((id) => !NAMED_AGENTS[id].sandbox.inSharedProfile) : [];
}

/** A sandboxed caller's sandbox, as what it starts takes it. */
export function settled(spec: SandboxSpec): SandboxSpec {
  return { ...spec, agents: spec.agents ?? [], inherited: true };
}

/** Whether a session in `target` is one that `asked` reaches: the same sandbox and, for a sandboxed caller's, no more access. */
export function withinSandbox(target: SandboxSpec | null | undefined, asked: SandboxSpec | null | undefined): boolean {
  return sameSandbox(target, asked) && withinAccess(target, asked);
}

/** Whether a session in `target`, wherever it runs, has no agent's access that a sandboxed caller's `asked` lacks. */
export function withinAccess(target: SandboxSpec | null | undefined, asked: SandboxSpec | null | undefined): boolean {
  return !asked?.inherited || (target?.agents ?? []).every((id) => asked.agents?.includes(id));
}

/** The sandbox a chat with `agent` runs in. Throws where the sandboxed agent opening it has no access to that one. */
export function sandboxForAgent({ agents, inherited, ...spec }: SandboxSpec, agent: ChatAgentId): SandboxSpec {
  const apart = apartIn(spec).find((id) => id === agent);
  if (!apart) return spec;
  if (inherited && !agents?.includes(apart)) {
    const { label } = NAMED_AGENTS[apart];
    throw new Error(`${label}'s login is outside your sandbox, so only the user can open a chat with it here`);
  }
  return { ...spec, agents: [apart] };
}

/** The sandbox a command runs in: with the agents it runs, of those a sandboxed agent starting it has. A shell of its has them all. */
export function sandboxForCommand(spec: SandboxSpec, command: string): SandboxSpec {
  const programs = shellPrograms(command);
  const run = apartIn(spec).filter((id) => programs.includes(NAMED_AGENTS[id].command));
  if (spec.inherited) return command.trim() ? { ...spec, agents: run.filter((id) => spec.agents?.includes(id)) } : spec;
  const { agents: _, ...rest } = spec;
  return run.length > 0 ? { ...rest, agents: run } : rest;
}
