import { useCallback, useEffect, useState } from 'react';
import type { DriverProbe } from '../../agents';
import { NAMED_AGENT_IDS } from '../../agents/registry';
import { CHAT_AGENT_IDS, type ChatAgentId } from '../../chat/model';
import { machineHostOf } from '../../stores/machineStore';

export type AgentProbes = Partial<Record<ChatAgentId, DriverProbe>>;

interface Checked {
  probes: AgentProbes;
  /** When the last check came back, in ms since the epoch. */
  at: number | null;
}

const lastKnown = new Map<string, Checked>();
const listeners = new Set<() => void>();

function machineKey(projectPath?: string): string {
  return (projectPath && machineHostOf(projectPath)) ?? 'local';
}

function check(projectPath: string | undefined, fresh: boolean): void {
  const machine = machineKey(projectPath);
  for (const agent of NAMED_AGENT_IDS) {
    void window.api.chat
      .probe(agent, projectPath, fresh)
      .then((probe) => {
        const known = lastKnown.get(machine);
        const probes = { ...known?.probes, [agent]: probe };
        const times = Object.values(probes).map((each) => each?.checkedAt ?? Date.now());
        lastKnown.set(machine, { probes, at: Math.min(...times) });
        for (const listener of listeners) listener();
      })
      .catch(() => {});
  }
}

/** What each agent looks like on the machine `projectPath` lives on, or this computer without one. */
export function useMachineProbes(projectPath?: string): Checked & { checkAgain: () => void } {
  const machine = machineKey(projectPath);
  const [checked, setChecked] = useState<Checked>(() => lastKnown.get(machine) ?? { probes: {}, at: null });
  useEffect(() => {
    const update = () => setChecked(lastKnown.get(machine) ?? { probes: {}, at: null });
    update();
    listeners.add(update);
    check(projectPath, false);
    return () => void listeners.delete(update);
  }, [machine, projectPath]);
  const checkAgain = useCallback(() => check(projectPath, true), [projectPath]);
  return { ...checked, checkAgain };
}

export function useAgentProbes(projectPath?: string): AgentProbes {
  return useMachineProbes(projectPath).probes;
}

export function agentHint(agent: ChatAgentId, probes: AgentProbes): string | undefined {
  if (agent === 'acp') return undefined;
  const probe = probes[agent];
  if (probe?.installed === false) return 'Not installed';
  if (probe?.loggedIn === false) return 'Not logged in';
  return probe?.version;
}

/** An agent other than `agent` that can start there now, for a chat whose own cannot. */
export function usableInstead(agent: ChatAgentId, probes: AgentProbes): ChatAgentId | undefined {
  return CHAT_AGENT_IDS.find((other) => {
    const probe = probes[other];
    return other !== agent && probe?.installed && !probe.problem && probe.loggedIn !== false;
  });
}
