import { Icon } from '../terminal/Icon';
import { useNow } from '../chat/elapsed';
import { openMachineLogin } from './machineActions';
import { agoText, shortUntil, unavailable, useHostUnavailable } from './machineState';
import { machineHostOf, useMachineStore } from '../../stores/machineStore';
import type { MachineInfo } from '../../types';
import { PRODUCT_NAME } from '../../appIdentity';

const AWAY_WHY: Partial<Record<NonNullable<MachineInfo['status']>, string>> = {
  rebuilt: `A different ${PRODUCT_NAME} answered there`,
  needs_install: `${PRODUCT_NAME} isn't installed there`,
};

interface Bar {
  text: string;
  why: string;
  action: 'retry' | 'login' | 'sheet';
}

const COUNTDOWN_FROM_MS = 60_000;

function barFor(machine: MachineInfo, now: number): Bar | null {
  if (!unavailable(machine, now)) return null;
  const retry = machine.retryAt && machine.retryAt - now >= COUNTDOWN_FROM_MS ? machine.retryAt : undefined;
  const parts = (...items: (string | number | false | undefined)[]) => items.filter(Boolean).join(' · ');
  switch (machine.status) {
    case 'unreachable':
      return {
        text: `${machine.name} is offline. Agents there keep running.`,
        why: parts(
          "Can't reach host",
          machine.lastSeen !== undefined && `last seen ${agoText(machine.lastSeen, now)}`,
          retry && `trying again in ${shortUntil(retry, now)}`,
        ),
        action: 'retry',
      };
    case 'needs_login':
      return {
        text: `${machine.name} needs you to log in. Agents there keep running.`,
        why: parts(machine.detail, retry && `trying again in ${shortUntil(retry, now)}`),
        action: 'login',
      };
    default:
      return {
        text: `${machine.name} isn't connected.`,
        why: (machine.status && AWAY_WHY[machine.status]) || machine.detail || '',
        action: 'sheet',
      };
  }
}

/** Whether the bar shows for what is at `path`, so what sits under it can make room. */
export function useMachineBarShown(path: string | null | undefined): boolean {
  return useHostUnavailable(machineHostOf(path));
}

/** Says why a project's machine can't be worked with now, and offers the one thing that helps. */
export function MachineBar({ path, className = '' }: { path: string | null | undefined; className?: string }) {
  const host = machineHostOf(path);
  const machine = useMachineStore((state) => (host ? state.machines.find((m) => m.host === host) : undefined));
  const now = useNow(!!machine && machine.status !== 'connected');
  const bar = machine && barFor(machine, now);
  if (!host || !machine || !bar) return null;
  const act = {
    retry: { label: 'Retry', run: () => void window.api.machines.connect(host) },
    login: { label: 'Log in', run: () => void openMachineLogin(host) },
    sheet: { label: 'Details', run: () => useMachineStore.getState().openSheet(host) },
  }[bar.action];
  return (
    <div
      role="status"
      data-machine-bar={machine.status}
      className={`flex items-center gap-2.5 h-9 pl-3 pr-1.5 rounded-[10px] border border-border bg-ink/[0.05] text-[13px] text-text-primary whitespace-nowrap overflow-hidden ${className}`}
    >
      <Icon name="cloud-slash" className="w-[15px] h-[15px] shrink-0 text-text-secondary" />
      <span className="shrink-0">{bar.text}</span>
      <span className="min-w-0 truncate text-[12px] text-text-tertiary" title={machine.detail}>
        {bar.why}
      </span>
      <button type="button" className="btn-primary btn-compact ml-auto shrink-0" onClick={act.run}>
        {act.label}
      </button>
    </div>
  );
}
