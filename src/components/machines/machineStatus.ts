import { releaseOf } from '../../stores/machineStore';
import type { MachineInfo } from '../../types';

export type MachineDot = 'ok' | 'warn' | 'off' | 'wait';

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export function ago(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

/** "Today, 6:12 PM", "Yesterday, 6:12 PM", or the date. */
export function when(at: number, now = Date.now()): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(new Date(now)) - day(date)) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

function warned(machine: MachineInfo): boolean {
  return !!machine.linger || !!machine.noSandbox;
}

/** The dot and line a machine's row and sheet lead with. */
export function machineState(machine: MachineInfo, place: 'row' | 'sheet'): { dot: MachineDot; text: string } {
  if (machine.updatingTo) return { dot: 'wait', text: `Updating to ${machine.updatingTo}` };
  switch (machine.status) {
    case 'connected': {
      const version = machine.version ? `Ouijit ${releaseOf(machine.version)}` : null;
      const last = place === 'row' ? plural(machine.projects, 'project') : machine.update ? null : machine.system;
      const dot = place === 'row' && warned(machine) ? 'warn' : 'ok';
      return { dot, text: ['Connected', version, last].filter(Boolean).join(' · ') };
    }
    case 'connecting':
      return { dot: 'wait', text: 'Connecting…' };
    case 'installing':
      return { dot: 'wait', text: machine.detail ?? 'Installing Ouijit…' };
    case 'needs_login':
      return { dot: 'warn', text: `Needs login · ${machine.detail ?? 'SSH needs you to log in'}` };
    case 'needs_install':
      return { dot: 'off', text: "Not installed · Ouijit isn't installed there" };
    case 'needs_update':
      return { dot: 'warn', text: machine.detail ?? 'Needs an update' };
    case 'rebuilt':
      return { dot: 'off', text: 'Not connected · a different Ouijit answered' };
    case 'unreachable':
      return {
        dot: 'off',
        text: ['Offline', machine.lastSeen ? `last seen ${ago(machine.lastSeen)}` : null].filter(Boolean).join(' · '),
      };
    case 'unsupported':
      return { dot: 'off', text: machine.detail ?? "Ouijit can't run there" };
    default:
      return { dot: 'off', text: ['Not connected', plural(machine.projects, 'project')].join(' · ') };
  }
}

export const DOT_CLASS: Record<MachineDot, string> = {
  ok: 'bg-status-ready',
  warn: 'bg-ansi-yellow',
  off: 'bg-text-tertiary',
  wait: 'border-[1.2px] border-text-secondary',
};
