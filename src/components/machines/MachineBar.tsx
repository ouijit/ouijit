import { Icon } from '../terminal/Icon';
import { Tooltip } from '../ui/Tooltip';
import { useNow } from '../chat/elapsed';
import { openMachineLogin } from './machineActions';
import { LOCAL_NAME, agoText, machineNote, shortUntil } from './machineState';
import { machineHostOf, useMachineStore } from '../../stores/machineStore';
import type { MachineInfo } from '../../types';

const BUTTON =
  'ml-auto shrink-0 h-7 flex items-center gap-1.5 px-3 rounded-full bg-background-secondary text-[13px] font-medium text-text-primary hover:bg-background-tertiary';

interface Bar {
  icon: string;
  text: string;
  why: string;
  action: 'retry' | 'login' | 'sheet';
}

function barFor(machine: MachineInfo, now: number): Bar | null {
  const retry = machine.retryAt && machine.retryAt > now ? machine.retryAt : undefined;
  const parts = (...items: (string | number | false | undefined)[]) => items.filter(Boolean).join(' · ');
  switch (machine.status) {
    case 'unreachable':
      return {
        icon: 'wifi-slash',
        text: `${machine.name} is offline. Agents there keep running.`,
        why: parts(
          "Can't reach host",
          machine.lastSeen !== undefined && `last seen ${agoText(machine.lastSeen, now)}`,
          retry && `retrying in ${shortUntil(retry, now)}`,
        ),
        action: 'retry',
      };
    case 'needs_login':
      return {
        icon: 'key',
        text: `${machine.name} needs you to log in. Agents there keep running.`,
        why: parts(machine.detail, retry && `next try in ${shortUntil(retry, now)}`),
        action: 'login',
      };
    case 'rebuilt':
    case 'needs_install':
    case 'needs_update':
    case 'unsupported':
      return {
        icon: 'warning',
        text: `${machine.name} isn't connected.`,
        why: machineNote(machine, now).note ?? '',
        action: 'sheet',
      };
    default:
      return null;
  }
}

/** Whether the bar shows for what is at `path`, so what sits under it can make room. */
export function useMachineBarShown(path: string | null | undefined): boolean {
  return useMachineStore((state) => {
    const host = machineHostOf(path);
    const machine = host ? state.machines.find((m) => m.host === host) : undefined;
    return !!machine && barFor(machine, Date.now()) !== null;
  });
}

/** Says why a project's machine can't be worked with now, and offers the one thing that helps. */
export function MachineBar({ path, className = '' }: { path: string | null | undefined; className?: string }) {
  const host = machineHostOf(path);
  const machine = useMachineStore((state) => (host ? state.machines.find((m) => m.host === host) : undefined));
  const now = useNow(!!machine && machine.status !== 'connected');
  const bar = machine && barFor(machine, now);
  if (!host || !machine || !bar) return null;
  return (
    <div
      role="status"
      data-machine-bar={machine.status}
      className={`flex items-center gap-2.5 h-9 pl-3 pr-1.5 rounded-[10px] border text-[13px] text-text-primary whitespace-nowrap overflow-hidden ${className}`}
      style={{ background: 'rgba(255, 214, 10, 0.07)', borderColor: 'rgba(255, 214, 10, 0.16)' }}
    >
      <Icon name={bar.icon} className="w-[15px] h-[15px] shrink-0 text-[#e8c34a]" />
      <span className="shrink-0">{bar.text}</span>
      <span className="min-w-0 truncate text-[12px] text-text-tertiary" title={machine.detail}>
        {bar.why}
      </span>
      {bar.action === 'retry' && (
        <button type="button" className={BUTTON} onClick={() => void window.api.machines.connect(host)}>
          Retry now
        </button>
      )}
      {bar.action === 'login' && (
        <Tooltip
          placement="bottom-end"
          referenceClassName="ml-auto shrink-0 flex"
          text={
            <span className="flex flex-col gap-0.5 max-w-[300px] whitespace-normal">
              <span>Log in opens Terminal on {machine.name} once.</span>
              <span className="font-normal text-text-tertiary">
                Ouijit reuses that login for 10 minutes and reconnects as soon as it works, or right after{' '}
                {LOCAL_NAME === 'This Mac' ? 'this Mac' : 'this computer'} wakes.
              </span>
            </span>
          }
        >
          <button type="button" className={BUTTON.replace('ml-auto ', '')} onClick={() => void openMachineLogin(host)}>
            <Icon name="terminal-window" className="w-[15px] h-[15px] text-[#e8c34a]" />
            Log in
          </button>
        </Tooltip>
      )}
      {bar.action === 'sheet' && (
        <button type="button" className={BUTTON} onClick={() => useMachineStore.getState().openSheet(host)}>
          Details
        </button>
      )}
    </div>
  );
}
