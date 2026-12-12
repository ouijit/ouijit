import { machineHostOf, useMachineStore } from '../../stores/machineStore';
import type { MachineInfo } from '../../types';

export type MachineDot = 'ok' | 'warn' | 'off' | 'wait';

/** What a machine's heading shows beside its name, and the one thing to do about it. */
export interface MachineNote {
  dot: MachineDot;
  note?: string;
  link?: { label: string; does: 'login' | 'sheet' };
  /** Its projects can't be worked with now, so their rows fade. */
  dim: boolean;
}

export const LOCAL_NAME = navigator.platform.toLowerCase().includes('mac') ? 'This Mac' : 'This computer';

/** `3m`, `2h`, `4d`: how long since `at`. */
export function shortSince(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function updating(machine: MachineInfo): boolean {
  return (
    (machine.status === 'installing' && !!machine.version) ||
    (machine.status === 'connected' && /^Updates/.test(machine.detail ?? ''))
  );
}

export function machineNote(machine: MachineInfo | undefined, now: number): MachineNote {
  if (!machine) return { dot: 'off', dim: true };
  if (updating(machine)) return { dot: 'wait', note: 'Updating…', dim: false };
  switch (machine.status) {
    case 'connected':
      if (machine.update) return { dot: 'ok', link: { label: 'Update', does: 'sheet' }, dim: false };
      if (machine.linger)
        return { dot: 'warn', note: 'Stops on logout', link: { label: 'Fix', does: 'sheet' }, dim: false };
      if (machine.noSandbox)
        return { dot: 'warn', note: 'No sandbox', link: { label: 'Details', does: 'sheet' }, dim: false };
      return { dot: 'ok', dim: false };
    case 'needs_login':
      return { dot: 'warn', note: 'Needs login', link: { label: 'Log in', does: 'login' }, dim: true };
    case 'rebuilt':
      return { dot: 'off', note: 'Rebuilt', link: { label: 'Connect', does: 'sheet' }, dim: true };
    case 'needs_install':
      return { dot: 'off', note: 'Not installed', link: { label: 'Install', does: 'sheet' }, dim: true };
    case 'needs_update':
      return machine.update
        ? { dot: 'off', link: { label: 'Update', does: 'sheet' }, dim: true }
        : { dot: 'off', note: 'Needs update', link: { label: 'Details', does: 'sheet' }, dim: true };
    case 'unsupported':
      return { dot: 'off', note: "Can't run here", link: { label: 'Details', does: 'sheet' }, dim: true };
    case 'installing':
      return { dot: 'wait', note: 'Installing…', dim: false };
    case 'connecting':
      return { dot: 'wait', note: machine.lastSeen ? 'Reconnecting…' : 'Connecting…', dim: false };
    case 'unreachable':
      return {
        dot: 'off',
        note: machine.lastSeen ? `Offline · ${shortSince(machine.lastSeen, now)}` : 'Offline',
        dim: true,
      };
    default:
      return { dot: 'off', dim: false };
  }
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

/** Whether what is at `path` sits on a machine that can't be worked with now, so it fades. */
export function useDimmed(path: string | null | undefined): boolean {
  return useMachineStore((state) => {
    const host = machineHostOf(path);
    return (
      !!host &&
      machineNote(
        state.machines.find((machine) => machine.host === host),
        Date.now(),
      ).dim
    );
  });
}
