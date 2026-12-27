import { NAMED_AGENT_IDS, NAMED_AGENTS, type LensPreset, type NamedAgentId } from '../agents/registry';
import type { HealthStatus } from '../healthCheck';

export interface LensAgent extends LensPreset {
  id: NamedAgentId;
  /** Resolved on PATH, so the Ouijit wrapper is picked up. */
  command: string;
}

/** In the order a machine with several installed picks between them. */
export const LENS_AGENTS: LensAgent[] = NAMED_AGENT_IDS.flatMap((id) => {
  const { command, lens } = NAMED_AGENTS[id];
  return lens ? [{ id, command, ...lens }] : [];
});

function lensAgent(id: string): LensAgent | undefined {
  return LENS_AGENTS.find((agent) => agent.id === id);
}

export type InstalledAgents = Pick<HealthStatus, NamedAgentId>;

function pickLensAgent(installed: InstalledAgents): LensAgent | null {
  return LENS_AGENTS.find((agent) => installed[agent.id]) ?? null;
}

/**
 * Null where nothing is installed, so the failure reads "no supported agent"
 * rather than an ENOENT naming whichever binary we assumed. There is no
 * custom-command escape hatch: a binary this app knows no flags for cannot be
 * isolated or held to the schema.
 */
export function resolveLensAgent(chosenId: string | null, installed: InstalledAgents): LensAgent | null {
  return (chosenId ? lensAgent(chosenId) : null) ?? pickLensAgent(installed);
}
