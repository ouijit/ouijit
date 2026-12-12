import { useState } from 'react';
import { Icon } from '../terminal/Icon';
import { ContextMenu } from '../ui/ContextMenu';
import { LOCAL_NAME, useHostUnavailable } from '../machines/machineState';
import { useMachineStore } from '../../stores/machineStore';
import { THIS_MACHINE, useStopAllStore } from '../../stores/stopAllStore';
import { useGroupCollapsed } from './SidebarRows';
import type { MachineInfo } from '../../types';

export function useMachineCollapsed(host: string | null): [boolean, () => void] {
  return useGroupCollapsed(`machine:${host ?? 'local'}`);
}

/**
 * Heads a machine's projects. `host` is null for this computer, and `machine`
 * undefined for one no longer turned on whose projects are still listed.
 */
export function MachineHeader({ host, machine }: { host: string | null; machine?: MachineInfo }) {
  const [collapsed, toggle] = useMachineCollapsed(host);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const away = useHostUnavailable(host);
  const name = host ? (machine?.name ?? host) : LOCAL_NAME;
  return (
    <div
      className="h-[26px] flex items-center pl-2 pr-2.5 text-[11.5px]"
      data-machine={host ?? 'local'}
      data-unavailable={away || undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <button
        type="button"
        aria-expanded={!collapsed}
        className={`flex items-center gap-1.5 min-w-0 text-left font-semibold ${
          away ? 'text-text-tertiary' : 'text-text-secondary'
        }`}
        onClick={toggle}
      >
        <Icon
          name={collapsed ? 'caret-right' : 'caret-down'}
          className="w-[11px] h-[11px] shrink-0 text-text-tertiary"
        />
        <span className="truncate">{name}</span>
        {away && (
          <span role="img" aria-label="Out of reach" className="flex shrink-0 ml-px">
            <Icon name="cloud-slash" className="w-3 h-3 text-text-tertiary" />
          </span>
        )}
      </button>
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
