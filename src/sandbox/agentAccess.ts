/**
 * Which agents a sandbox has the pack of, among those whose pack the shared
 * profile leaves out. What the user starts has those it runs, worked out at
 * each start. What a sandboxed agent starts has only what its own sandbox has,
 * and it steers only sessions with no more: either would otherwise reach
 * another agent's login.
 */

import { NAMED_AGENT_IDS, NAMED_AGENTS, type ChatAgentId } from '../agents/registry';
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
  if (!sameSandbox(target, asked)) return false;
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

/** The sandbox a command the user saved or typed runs in: with the agents it runs, unless it is a sandboxed agent's. */
export function sandboxForCommand(spec: SandboxSpec, command: string): SandboxSpec {
  if (spec.inherited) return spec;
  const { agents: _, ...rest } = spec;
  const run = apartIn(spec).filter((id) => runs(command, NAMED_AGENTS[id].command));
  return run.length > 0 ? { ...rest, agents: run } : rest;
}

/** What can stand before the program in a command: shell keywords, assignments, and programs that run another. */
const BEFORE_PROGRAM = String.raw`(?:(?:then|do|else|elif|if|while|until|!|\{|\w+=[^\s;&|()]*|(?:exec|command|env|nohup|time|caffeinate|nice|timeout)(?:\s+(?:-\S+|\d+\w?|[A-Z_]+))*)\s+)*`;

/** Whether a command line runs `binary`, itself, through a shell's `-c` or in a substitution. */
function runs(command: string, binary: string): boolean {
  const oneWord = (text: string) => text.replace(/[\s;&|()<>\x60]/g, '_');
  const unquoted = command
    .replace(/((?:^|[\s/])(?:ba|z|da|k|fi)?sh\s+(?:-\w+\s+)*-\w*c\s+)(['"])([\s\S]*?)\2/g, '$1;$3;')
    .replace(/'([^']*)'|"((?:\\.|[^"\\])*)"|(?<!\S)#.*/g, (match, single?: string, double = '') => {
      if (match.startsWith('#')) return '';
      if (single !== undefined) return oneWord(single);
      const substituted = double.match(/\$\([\s\S]*?\)|\x60[^\x60]*\x60/g) ?? [];
      return oneWord(double) + substituted.join('');
    });
  return new RegExp(
    String.raw`(?:^|[;&|()\n\x60])\s*${BEFORE_PROGRAM}(?:[^\s;&|()]*/)?${binary}(?=$|[\s;&|()<>\x60])`,
  ).test(unquoted);
}
