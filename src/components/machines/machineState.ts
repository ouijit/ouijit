import { useEffect, useReducer } from 'react';
import { machineHostOf, useMachineStore } from '../../stores/machineStore';
import type { MachineInfo } from '../../types';

export const LOCAL_NAME = navigator.platform.toLowerCase().includes('mac') ? 'This Mac' : 'This computer';

/** A line that drops and comes back within this long shows nothing. */
export const QUIET_MS = 30_000;

const UNAVAILABLE = new Set<MachineInfo['status']>([
  'unreachable',
  'needs_login',
  'rebuilt',
  'needs_install',
  'needs_update',
  'unsupported',
]);

/**
 * Whether a machine's projects show as out of reach: faded, with a glyph, and
 * a bar saying why. `undefined` is a machine no longer turned on whose
 * projects are still listed.
 */
export function unavailable(machine: MachineInfo | undefined, now: number): boolean {
  if (!machine) return true;
  if (!UNAVAILABLE.has(machine.status)) return false;
  return machine.lastSeen === undefined || now - machine.lastSeen >= QUIET_MS;
}

export function useHostUnavailable(host: string | null): boolean {
  const machine = useMachineStore((state) => (host ? state.machines.find((m) => m.host === host) : undefined));
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const quietEnds =
    machine && UNAVAILABLE.has(machine.status) && machine.lastSeen !== undefined
      ? machine.lastSeen + QUIET_MS
      : undefined;
  useEffect(() => {
    if (quietEnds === undefined || quietEnds <= Date.now()) return;
    const timer = setTimeout(rerender, quietEnds - Date.now());
    return () => clearTimeout(timer);
  }, [quietEnds]);
  return !!host && unavailable(machine, Date.now());
}

/** Whether what is at `path` sits on a machine shown as out of reach. */
export function useUnavailable(path: string | null | undefined): boolean {
  return useHostUnavailable(machineHostOf(path));
}

/** A path on a machine as its owner would write it: without the `ssh://host`, and home as `~`. */
export function tildePath(path: string, machines: MachineInfo[] = []): string {
  const home = machines.find((machine) => machine.host === machineHostOf(path))?.home;
  if (home && (path === home || path.startsWith(`${home}/`))) return `~${path.slice(home.length)}`;
  return path.replace(/^ssh:\/\/[^/]+/, '').replace(/^\/(?:Users|home)\/[^/]+|^\/root(?=\/|$)/, '~');
}

export function machineNameOf(path: string | null | undefined, machines: MachineInfo[]): string {
  const host = machineHostOf(path);
  if (!host) return LOCAL_NAME;
  return machines.find((machine) => machine.host === host)?.name ?? host;
}

/** Other machines the sidebar lists: turned on, or holding a listed project. */
export function otherMachines(paths: string[], machines: MachineInfo[]): string[] {
  const hosts = new Set(machines.filter((machine) => machine.enabled).map((machine) => machine.host));
  for (const path of paths) {
    const host = machineHostOf(path);
    if (host) hosts.add(host);
  }
  return [...hosts];
}

/** In `4 min`, `20s`: how long until `at`. */
export function shortUntil(at: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((at - now) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.ceil(seconds / 60)} min`;
}

export function agoText(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}
