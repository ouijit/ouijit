import { machineHostOf, machineOf, useMachineStore } from '../../stores/machineStore';

const isMac = navigator.platform.toLowerCase().includes('mac');

/** The machine `projectPath` is on, by the name it is shown under; this computer has no host. */
export function useMachineName(projectPath: string | null | undefined): { host: string | null; name: string } {
  const host = machineHostOf(projectPath);
  const name = useMachineStore((state) => (host ? (machineOf(projectPath, state.machines)?.name ?? host) : null));
  return { host, name: name ?? (isMac ? 'This Mac' : 'this computer') };
}
