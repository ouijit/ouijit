import { useEffect, useState } from 'react';
import type { DriverProbe } from '../../agents';
import { CHAT_AGENT_IDS, type ChatAgentId } from '../../chat/model';
import { machineHostOf } from '../../stores/machineStore';

export type AgentProbes = Partial<Record<ChatAgentId, DriverProbe>>;

const lastKnown = new Map<string, AgentProbes>();

/** What each agent looks like on the machine `projectPath` lives on, or this computer without one. */
export function useAgentProbes(projectPath?: string): AgentProbes {
  const machine = (projectPath && machineHostOf(projectPath)) ?? 'local';
  const [probes, setProbes] = useState<AgentProbes>(() => lastKnown.get(machine) ?? {});
  useEffect(() => {
    let live = true;
    setProbes(lastKnown.get(machine) ?? {});
    for (const agent of CHAT_AGENT_IDS) {
      if (agent === 'acp') continue;
      void window.api.chat
        .probe(agent, projectPath)
        .then((probe) => {
          const next = { ...lastKnown.get(machine), [agent]: probe };
          lastKnown.set(machine, next);
          if (live) setProbes((current) => ({ ...current, [agent]: probe }));
        })
        .catch(() => {});
    }
    return () => {
      live = false;
    };
  }, [machine, projectPath]);
  return probes;
}

export function agentHint(agent: ChatAgentId, probes: AgentProbes): string | undefined {
  if (agent === 'acp') return undefined;
  const probe = probes[agent];
  if (probe?.installed === false) return 'Not installed';
  if (probe?.loggedIn === false) return 'Not logged in';
  return probe?.version;
}
