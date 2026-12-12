import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import appIcon from '../../assets/icons/icon.png';
import { THIS_MACHINE, useStopAllStore } from '../../stores/stopAllStore';
import type { MachineSessions } from '../../types';

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

function counts(machine: MachineSessions): string {
  return [
    machine.agents ? plural(machine.agents, 'agent') : '',
    machine.terminals ? plural(machine.terminals, 'terminal') : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** Asks before stopping every terminal and chat, on every machine or on one, listing what would stop where. */
export function StopAllDialog() {
  const target = useStopAllStore((state) => state.target);
  const close = useStopAllStore((state) => state.close);
  const [machines, setMachines] = useState<MachineSessions[] | null>(null);
  const [stopping, setStopping] = useState(false);
  const [left, setLeft] = useState(0);

  useEffect(() => {
    if (target === undefined) return;
    let current = true;
    setMachines(null);
    setLeft(0);
    void window.api.sessions.summary().then((all) => {
      if (!current) return;
      setMachines(
        all.filter((machine) => (target === null || (machine.host ?? THIS_MACHINE) === target) && counts(machine)),
      );
    });
    return () => {
      current = false;
    };
  }, [target]);

  useEffect(() => {
    if (target === undefined) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [target, close]);

  if (target === undefined || machines === null) return null;

  const name = target === null ? null : (machines[0]?.name ?? target);
  const total = machines.reduce((sum, machine) => sum + machine.agents + machine.terminals, 0);
  const stop = async () => {
    setStopping(true);
    try {
      const result = await window.api.sessions.stopAll(target);
      if (result.left === 0) close();
      else setLeft(result.left);
    } finally {
      setStopping(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[10004] flex justify-center" style={{ background: 'rgba(0, 0, 0, 0.18)' }}>
      <div
        role="alertdialog"
        aria-labelledby="stop-all-title"
        className="absolute top-16 w-[280px] rounded-[14px] bg-surface px-4 pt-5 pb-4 text-center text-text-primary border-[0.5px] border-ink/[0.16]"
        style={{ boxShadow: '0 0 0 0.5px rgba(0, 0, 0, 0.8), 0 24px 60px rgba(0, 0, 0, 0.6)' }}
      >
        <img src={appIcon} alt="" className="mx-auto mb-3 block h-16 w-16" />
        <div id="stop-all-title" className="mb-1.5 text-[13px] font-bold leading-[1.35]">
          {name ? `Stop sessions on ${name}?` : 'Stop all sessions?'}
        </div>
        <div className="text-[11px] leading-[1.45] text-text-primary/85">
          {total === 0
            ? 'No terminals or chats are running.'
            : `Agents and terminals on ${name ?? 'every machine'} will be stopped. Work they haven't saved is lost.`}
        </div>
        {machines.length > 0 && (
          <div className="mt-3 mb-0.5 rounded-lg bg-ink/[0.06] px-2.5 py-1.5 text-left text-[11px]">
            {machines.map((machine, index) => (
              <div
                key={machine.host ?? ''}
                className={`flex justify-between py-[3px] text-text-primary/90 ${index ? 'border-t-[0.5px] border-ink/[0.08]' : ''}`}
              >
                <span>{machine.name}</span>
                <span className="text-text-primary/55">{counts(machine)}</span>
              </div>
            ))}
          </div>
        )}
        {left > 0 && (
          <div className="mt-3 text-[11px] leading-[1.45] text-error">
            {plural(left, 'session')} could not be stopped.
          </div>
        )}
        <div className="mt-4 flex flex-col gap-2">
          {total > 0 && (
            <button
              className="flex h-7 items-center justify-center rounded-[7px] bg-ink/[0.14] text-[13px] text-error disabled:opacity-60"
              disabled={stopping}
              onClick={() => void stop()}
            >
              {stopping ? 'Stopping…' : `Stop ${plural(total, 'Session')}`}
            </button>
          )}
          <button
            autoFocus
            className="flex h-7 items-center justify-center rounded-[7px] bg-accent text-[13px] text-accent-ink"
            onClick={close}
          >
            {total > 0 ? 'Cancel' : 'OK'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
