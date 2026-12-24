import { createDrivers, type AgentDriver, type DriverProbe } from '../agents';
import type { ChatAgentId } from './model';
import { getOuijitDir, getWrapperBinDir } from '../paths';
import { PRODUCT_NAME } from '../appIdentity';

const DRIVERS = createDrivers({
  name: 'ouijit',
  title: PRODUCT_NAME,
  instructionsTag: 'ouijit-cli-reference',
  wrapperBinDir: getWrapperBinDir,
  dataDir: getOuijitDir,
});

export function getDriver(id: ChatAgentId): AgentDriver {
  return DRIVERS[id];
}

const PROBE_KEPT_MS = 60_000;
const probes = new Map<ChatAgentId, { at: number; probe: DriverProbe }>();

/** What the agent is like on this machine, as checked within the last minute; a check that failed is not kept. */
export async function probeAgent(id: ChatAgentId, fresh = false): Promise<DriverProbe> {
  const kept = probes.get(id);
  if (!fresh && kept && Date.now() - kept.at < PROBE_KEPT_MS) return kept.probe;
  const probe = { ...(await getDriver(id).probe()), checkedAt: Date.now() };
  probes.set(id, { at: probe.checkedAt, probe });
  return probe;
}
