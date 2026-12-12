import { addProjectTerminal } from '../terminal/terminalActions';
import type { RunConfig } from '../../types';

function run(name: string, command: string): RunConfig {
  return { name, command, source: 'custom', priority: 0 };
}

/** A terminal here running the ssh login that every later connection to the machine rides on. */
export async function openMachineLogin(host: string): Promise<void> {
  const { command, cwd } = await window.api.machines.loginCommand(host);
  await addProjectTerminal(cwd, run(`Log in to ${host}`, command), { label: `Log in to ${host}` });
}

/** A terminal in the project, on whichever machine it is, running an agent's own login. */
export async function openAgentLogin(projectPath: string, agentLabel: string, command: string): Promise<void> {
  await addProjectTerminal(projectPath, run(`Log in to ${agentLabel}`, command), { label: `Log in to ${agentLabel}` });
}
