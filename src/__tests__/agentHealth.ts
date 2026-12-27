import { NAMED_AGENT_IDS, type NamedAgentId } from '../agents/registry';

/** The agents' part of a health check on a machine with only `installed` on it. */
export function agentHealth(...installed: NamedAgentId[]): Record<NamedAgentId, boolean> {
  return Object.fromEntries(NAMED_AGENT_IDS.map((id) => [id, installed.includes(id)])) as Record<NamedAgentId, boolean>;
}
