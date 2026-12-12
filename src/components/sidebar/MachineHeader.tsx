import { useState } from 'react';
import { Icon } from '../terminal/Icon';
import { ContextMenu } from '../ui/ContextMenu';
import { openMachineLogin } from '../machines/machineActions';
import { LOCAL_NAME, machineNote, type MachineDot } from '../machines/machineState';
import { useNow } from '../chat/elapsed';
import { useMachineStore } from '../../stores/machineStore';
import { THIS_MACHINE, useStopAllStore } from '../../stores/stopAllStore';
import { useGroupCollapsed } from './SidebarRows';
import type { MachineInfo } from '../../types';

const DOT: Record<MachineDot, string> = {
  ok: 'w-1.5 h-1.5 bg-success',
  warn: 'w-1.5 h-1.5 bg-[#f5b83d]',
  off: 'w-1.5 h-1.5 bg-text-tertiary',
  wait: 'w-[7px] h-[7px] border-[1.2px] border-text-secondary',
};

export function MachineDotMark({ dot }: { dot: MachineDot }) {
  return <span aria-hidden className={`rounded-full shrink-0 ${DOT[dot]}`} />;
}

export function useMachineCollapsed(host: string | null): [boolean, () => void] {
  return useGroupCollapsed(`machine:${host ?? 'local'}`);
}

/**
 * Heads a machine's projects: its state, and the one thing to do about it.
 * `host` is null for this computer, and `machine` undefined for one no longer
 * turned on whose projects are still listed.
 */
export function MachineHeader({ host, machine }: { host: string | null; machine?: MachineInfo }) {
  const now = useNow(machine?.status === 'unreachable');
  const [collapsed, toggle] = useMachineCollapsed(host);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const state = host ? machineNote(machine, now) : null;
  const name = host ? (machine?.name ?? host) : LOCAL_NAME;
  const link = state?.link;
  return (
    <div
      className="h-[26px] flex items-center gap-1.5 pl-2 pr-2.5 rounded-[7px] text-[11.5px] hover:bg-ink/[0.05]"
      data-machine={host ?? 'local'}
      data-status={host ? (machine?.status ?? 'idle') : 'connected'}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <button
        type="button"
        aria-expanded={!collapsed}
        className="flex items-center gap-1.5 min-w-0 text-left"
        onClick={toggle}
      >
        <Icon
          name={collapsed ? 'caret-right' : 'caret-down'}
          className="w-[11px] h-[11px] shrink-0 text-text-tertiary"
        />
        {state && <MachineDotMark dot={state.dot} />}
        <span className={`truncate font-semibold ${state?.dim ? 'text-text-tertiary' : 'text-text-secondary'}`}>
          {name}
        </span>
      </button>
      <span className="flex-1" />
      {state?.note && (
        <span className="shrink-0 text-text-tertiary">
          {state.note}
          {link && ' · '}
        </span>
      )}
      {host && link && (
        <button
          type="button"
          className="shrink-0 text-accent hover:underline underline-offset-2"
          onClick={() =>
            link.does === 'login' ? void openMachineLogin(host) : useMachineStore.getState().openSheet(host)
          }
        >
          {link.label}
        </button>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={
            host
              ? [
                  { label: 'Details', icon: 'hard-drives', onClick: () => useMachineStore.getState().openSheet(host) },
                  { label: 'Stop Sessions Here', icon: 'stop', onClick: () => useStopAllStore.getState().open(host) },
                ]
              : [
                  {
                    label: 'Stop Sessions Here',
                    icon: 'stop',
                    onClick: () => useStopAllStore.getState().open(THIS_MACHINE),
                  },
                ]
          }
        />
      )}
    </div>
  );
}
