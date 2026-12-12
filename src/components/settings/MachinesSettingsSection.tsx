import { useEffect, useRef, useState } from 'react';
import { useProjectStore } from '../../stores/projectStore';
import { useMachineStore } from '../../stores/machineStore';
import { Icon } from '../terminal/Icon';
import { openMachineLogin } from '../machines/machineActions';
import { machineState } from '../machines/machineStatus';
import { MachineDot as Dot } from '../machines/MachineDot';
import type { MachineAdding, MachineInfo, SshHost } from '../../types';

const PANEL =
  'glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden divide-y divide-separator bg-terminal-bg';

const FIELD =
  'w-full h-[34px] px-3 text-[13.5px] text-text-primary bg-background border border-border rounded-md outline-none transition-all duration-150 ease-out focus:border-accent focus:ring-3 focus:ring-accent-light placeholder:text-text-tertiary';

async function attempt(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (error) {
    useProjectStore.getState().addToast(error instanceof Error ? error.message : String(error), 'error');
  }
}

function Tile() {
  return (
    <span className="w-8 h-8 rounded-[8px] bg-ink/[0.06] flex items-center justify-center text-text-secondary shrink-0">
      <Icon name="hard-drives" className="w-[17px] h-[17px]" />
    </span>
  );
}

function Name({ machine }: { machine: MachineInfo }) {
  return (
    <div className="flex items-baseline gap-2 text-sm text-text-primary min-w-0">
      <span className="truncate">{machine.name}</span>
      <span className="font-mono text-[11.5px] text-text-tertiary truncate">{machine.target}</span>
    </div>
  );
}

function MachineRow({ machine }: { machine: MachineInfo }) {
  const { dot, text } = machineState(machine, 'row');
  return (
    <button
      type="button"
      data-testid="machine-row"
      data-status={machine.status ?? 'idle'}
      onClick={() => useMachineStore.getState().openSheet(machine.host)}
      className="w-full flex items-center gap-3.5 px-4 py-3 text-left hover:bg-ink/[0.02]"
    >
      <Tile />
      <div className="flex-1 min-w-0">
        <Name machine={machine} />
        <div className="flex items-center gap-1.5 mt-0.5 text-xs text-text-tertiary min-w-0">
          <Dot dot={dot} />
          <span className="truncate">{text}</span>
        </div>
      </div>
      <Icon name="caret-right" className="w-3 h-3 text-text-tertiary" />
    </button>
  );
}

const STEPS: { step: MachineAdding['step']; label: string; doing: string }[] = [
  { step: 'connecting', label: 'Connected', doing: 'Connecting' },
  { step: 'installing', label: 'Installing Ouijit', doing: 'Installing Ouijit' },
  { step: 'starting', label: 'Starting', doing: 'Starting' },
];

const PROGRESS: Record<MachineAdding['step'], string> = { connecting: '18%', installing: '52%', starting: '86%' };

function Steps({ step }: { step: MachineAdding['step'] }) {
  const at = STEPS.findIndex((s) => s.step === step);
  return (
    <>
      <div className="flex items-center gap-3.5 text-xs mt-[3px]">
        {STEPS.map((s, i) =>
          i < at ? (
            <span key={s.step} className="flex items-center gap-1.5 text-text-secondary">
              <Icon name="check" className="w-3 h-3 text-status-ready" />
              {s.label}
            </span>
          ) : i === at ? (
            <span key={s.step} className="flex items-center gap-1.5 text-text-primary" aria-current="step">
              <span className="w-2.5 h-2.5 rounded-full border-[1.5px] border-ink/20 border-t-ink/85 animate-spin" />
              {s.doing}
            </span>
          ) : (
            <span key={s.step} className="flex items-center gap-1.5 text-text-tertiary">
              <span className="w-2 h-2 rounded-full border-[1.5px] border-text-tertiary" />
              {s.label}
            </span>
          ),
        )}
      </div>
      <div className="h-0.5 mt-[9px] rounded-sm bg-ink/[0.08] overflow-hidden">
        <div
          className="h-full rounded-sm bg-accent transition-[width] duration-300"
          style={{ width: PROGRESS[step] }}
        />
      </div>
    </>
  );
}

function Consent({ machine, consent }: { machine: MachineInfo; consent: NonNullable<MachineAdding['consent']> }) {
  return (
    <>
      <div className="flex items-center gap-1.5 mt-0.5 text-xs text-text-tertiary">
        <Dot dot="ok" />
        Reached {machine.name}. Ouijit isn't installed there yet.
      </div>
      <div className="text-[13.5px] text-text-primary mt-3.5">Install copies these to {machine.name}:</div>
      <div className="mt-3 rounded-[10px] bg-black/25 border border-separator divide-y divide-separator">
        {consent.map((row) => (
          <div key={row.what} className="flex items-baseline gap-3 px-3 py-[9px] text-[13px]">
            <span className="w-[200px] shrink-0 text-text-primary">{row.what}</span>
            <span className="flex-1 min-w-0 truncate font-mono text-[11.5px] text-text-secondary">{row.where}</span>
            <span className="text-xs text-text-tertiary">{row.size}</span>
          </div>
        ))}
      </div>
      <p className="text-xs text-text-tertiary mt-2.5 leading-normal">
        Nothing needs sudo, and nothing changes outside ~/.ouijit. Ouijit only installs or updates when you ask, never
        on its own while reconnecting. Removing {machine.name} deletes it all.
      </p>
      <div className="flex justify-end gap-2 mt-3.5">
        <button
          type="button"
          className="btn-secondary btn-compact"
          onClick={() => void attempt(() => window.api.machines.cancelAdd(machine.host))}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn-primary btn-compact"
          onClick={() => void attempt(() => window.api.machines.install(machine.host))}
        >
          Install
        </button>
      </div>
    </>
  );
}

function AddingRow({ machine, adding }: { machine: MachineInfo; adding: MachineAdding }) {
  const { host } = machine;
  const cancel = () => void attempt(() => window.api.machines.cancelAdd(host));
  const retry = () =>
    void attempt(() => window.api.machines.add(host, machine.name === host ? undefined : machine.name));
  const failedRow = !!adding.error;
  return (
    <div
      data-testid="machine-row"
      data-status={adding.error ? 'failed' : adding.consent ? 'consent' : adding.step}
      className={`flex gap-3.5 px-4 py-3 ${failedRow || adding.consent ? 'items-start' : 'items-center'} ${adding.consent ? 'pb-4' : ''}`}
    >
      <Tile />
      <div className="flex-1 min-w-0">
        <Name machine={machine} />
        {adding.error ? (
          <>
            <div className="mt-0.5 text-xs text-error">{adding.error.reason}</div>
            <div className="mt-1 text-xs text-text-tertiary">{adding.error.hint}</div>
          </>
        ) : adding.consent ? (
          <Consent machine={machine} consent={adding.consent} />
        ) : (
          <Steps step={adding.step} />
        )}
      </div>
      {adding.error ? (
        <div className="flex items-center gap-2 self-center">
          {adding.error.login && (
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => void attempt(() => openMachineLogin(host))}
            >
              <Icon name="terminal-window" className="w-3.5 h-3.5" />
              Log in
            </button>
          )}
          <button type="button" className="btn-secondary btn-compact" onClick={retry}>
            Try Again
          </button>
          <button
            type="button"
            aria-label="Dismiss"
            className="w-7 h-7 rounded-[7px] flex items-center justify-center text-text-tertiary hover:text-text-primary hover:bg-ink/[0.06]"
            onClick={cancel}
          >
            <Icon name="x" className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : (
        !adding.consent && (
          <button type="button" className="btn-secondary btn-compact" onClick={cancel}>
            Cancel
          </button>
        )
      )}
    </div>
  );
}

let focusedFor = 0;

function AddMachineForm({ taken }: { taken: Set<string> }) {
  const [host, setHost] = useState('');
  const [name, setName] = useState('');
  const [hosts, setHosts] = useState<SshHost[]>([]);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const hostRef = useRef<HTMLInputElement>(null);
  const addRequested = useMachineStore((s) => s.addRequested);

  useEffect(() => {
    void window.api.machines.sshHosts().then(setHosts);
  }, []);

  useEffect(() => {
    if (addRequested === focusedFor) return;
    focusedFor = addRequested;
    hostRef.current?.focus();
  }, [addRequested]);

  const typed = host.trim().toLowerCase();
  const matches = hosts.filter(
    (candidate) => !taken.has(candidate.host) && (!typed || candidate.host.toLowerCase().includes(typed)),
  );
  const showing = open && matches.length > 0 && !matches.some((m) => m.host === host.trim());

  const add = () =>
    attempt(async () => {
      if (!host.trim()) return;
      await window.api.machines.add(host.trim(), name.trim() || undefined);
      setHost('');
      setName('');
    });

  const pick = (choice: SshHost) => {
    setHost(choice.host);
    setOpen(false);
  };

  return (
    <div className={`${PANEL} overflow-visible`}>
      <div className="grid grid-cols-[1fr_200px_auto] gap-2.5 p-4 items-end">
        <div className="relative">
          <label htmlFor="machine-host" className="block text-xs text-text-secondary mb-1.5">
            Host
          </label>
          <input
            id="machine-host"
            ref={hostRef}
            value={host}
            placeholder="gpu-server or user@host"
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-expanded={showing}
            aria-controls="machine-host-options"
            className={`${FIELD} font-mono text-[12.5px]`}
            onChange={(e) => {
              setHost(e.target.value);
              setOpen(true);
              setHighlight(0);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 120)}
            onKeyDown={(e) => {
              if (showing && e.key === 'ArrowDown') {
                e.preventDefault();
                setHighlight((i) => Math.min(i + 1, matches.length - 1));
              } else if (showing && e.key === 'ArrowUp') {
                e.preventDefault();
                setHighlight((i) => Math.max(i - 1, 0));
              } else if (showing && e.key === 'Enter') {
                e.preventDefault();
                pick(matches[highlight]);
              } else if (e.key === 'Escape' && showing) {
                e.stopPropagation();
                setOpen(false);
              } else if (e.key === 'Enter') void add();
            }}
          />
          {showing && (
            <div
              id="machine-host-options"
              role="listbox"
              className="absolute left-0 right-0 top-[62px] z-20 p-1 glass-bevel border border-bezel rounded-[12px]"
              style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-menu)' }}
            >
              {matches.map((choice, i) => (
                <button
                  key={choice.host}
                  type="button"
                  role="option"
                  aria-selected={i === highlight}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setHighlight(i)}
                  onClick={() => pick(choice)}
                  className={`w-full h-[30px] flex items-center gap-2.5 px-2.5 rounded-[7px] text-left ${
                    i === highlight ? 'bg-ink/[0.08]' : ''
                  }`}
                >
                  <Icon name="hard-drives" className="w-[15px] h-[15px] text-text-secondary" />
                  <span className="font-mono text-[12.5px] text-text-primary truncate">{choice.host}</span>
                  <span className="ml-auto pl-4 font-mono text-xs text-text-tertiary truncate">{choice.target}</span>
                </button>
              ))}
              <div className="h-px bg-ink/[0.08] mx-1.5 my-[5px]" />
              <div className="h-6 flex items-center px-2.5 text-xs text-text-tertiary">From ~/.ssh/config</div>
            </div>
          )}
        </div>
        <div>
          <label htmlFor="machine-name" className="block text-xs text-text-secondary mb-1.5">
            Name <span className="text-text-tertiary">(optional)</span>
          </label>
          <input
            id="machine-name"
            value={name}
            placeholder="Same as host"
            className={FIELD}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void add()}
          />
        </div>
        <button type="button" className="btn-primary h-[34px]" disabled={!host.trim()} onClick={() => void add()}>
          Add machine
        </button>
        <div className="col-span-2 text-xs text-text-tertiary -mt-0.5">
          A host from <code className="font-mono text-[11.5px] text-text-secondary">~/.ssh/config</code>, or{' '}
          <code className="font-mono text-[11.5px] text-text-secondary">user@host:port</code>.
        </div>
      </div>
    </div>
  );
}

export function MachinesSettingsSection() {
  const [machines, setMachines] = useState<MachineInfo[] | null>(null);

  useEffect(() => {
    void window.api.machines.list().then(setMachines);
    return window.api.machines.onChanged(setMachines);
  }, []);

  if (!machines) return null;
  return (
    <div>
      <p className="text-xs text-text-tertiary leading-[1.55] mb-6">
        Run projects on another computer you reach over SSH. Its terminals and chats keep running there and show up here
        beside your own. Ouijit asks before installing anything there.
      </p>
      {machines.length > 0 && (
        <div className={PANEL}>
          {machines.map((machine) =>
            machine.adding ? (
              <AddingRow key={machine.host} machine={machine} adding={machine.adding} />
            ) : (
              <MachineRow key={machine.host} machine={machine} />
            ),
          )}
        </div>
      )}
      <h2 className="text-[15px] font-semibold text-text-primary mt-9 mb-1">Add a machine</h2>
      <p className="text-xs text-text-tertiary mb-3.5">
        Ouijit connects, asks before installing, and saves the machine once it's running.
      </p>
      <AddMachineForm taken={new Set(machines.map((m) => m.host))} />
    </div>
  );
}
