import { PRODUCT_NAME } from '../../appIdentity';
import { releaseOf } from '../../stores/machineStore';
import type { MachineInfo } from '../../types';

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

/** The line a machine's row and sheet lead with. */
export function machineState(machine: MachineInfo, place: 'row' | 'sheet'): string {
  if (machine.updatingTo) return `Updating to ${machine.updatingTo}`;
  switch (machine.status) {
    case 'connected': {
      const version = machine.version ? `${PRODUCT_NAME} ${releaseOf(machine.version)}` : null;
      const row = place === 'row';
      const last = row ? plural(machine.projects, 'project') : machine.update ? null : machine.system;
      const caveats = row
        ? [machine.noSandbox ? 'unsandboxed' : null, machine.linger ? 'agents stop at logout' : null]
        : [];
      return ['Connected', version, last, ...caveats].filter(Boolean).join(' · ');
    }
    case 'connecting':
      return 'Connecting…';
    case 'installing':
      return machine.detail ?? `Installing ${PRODUCT_NAME}…`;
    case 'needs_login':
      return `Needs login · ${machine.detail ?? 'SSH needs you to log in'}`;
    case 'needs_install':
      return `Not installed · ${PRODUCT_NAME} isn't installed there`;
    case 'needs_update':
      return machine.detail ?? 'Needs an update';
    case 'rebuilt':
      return `Not connected · a different ${PRODUCT_NAME} answered`;
    case 'unreachable':
      return ['Offline', machine.lastSeen ? `last seen ${ago(machine.lastSeen)}` : null].filter(Boolean).join(' · ');
    case 'unsupported':
      return machine.detail ?? `${PRODUCT_NAME} can't run there`;
    default:
      return ['Not connected', plural(machine.projects, 'project')].join(' · ');
  }
}
