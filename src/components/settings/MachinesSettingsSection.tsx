import { useEffect, useState, type ReactNode } from 'react';
import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { ToggleRow } from '../ui/SettingsRows';
import { Icon } from '../terminal/Icon';
import { openMachineLogin } from '../machines/machineActions';
import { releaseOf } from '../../stores/machineStore';
import type { MachineInfo, MachineOption } from '../../types';

const PANEL =
  'glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden divide-y divide-separator bg-terminal-bg';

const FIELD =
  'flex-1 min-w-0 px-3 py-1.5 text-sm font-mono bg-ink/[0.04] border border-ink/10 rounded-md text-text-primary placeholder:text-text-tertiary outline-none focus:border-accent focus:ring-2 focus:ring-accent-light';

function statusLine(machine: MachineInfo): string {
  const detail = machine.detail ? `: ${machine.detail}` : '';
  switch (machine.status) {
    case 'connected':
      if (machine.detail) return `Connected. ${machine.detail}`;
      return machine.version ? `Connected · Ouijit ${releaseOf(machine.version)}` : 'Connected';
    case 'connecting':
      return 'Connecting…';
    case 'installing':
      return machine.detail ?? 'Installing Ouijit…';
    case 'needs_install':
      return `Ouijit isn't installed there. ${machine.installs ?? ''}`;
    case 'needs_update':
      return machine.detail ?? 'Needs an update';
    case 'needs_login':
      return machine.detail ?? 'Needs a login';
    case 'rebuilt':
      return 'This machine was rebuilt or replaced';
    case 'unreachable':
      return `Unreachable${detail}`;
    case 'unsupported':
      return `Can't run here${detail}`;
    default:
      return 'Connects when you open one of its projects';
  }
}

async function attempt(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (error) {
    useProjectStore.getState().addToast(error instanceof Error ? error.message : String(error), 'error');
  }
}

function Action({ label, onClick }: { label: string; onClick: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn-secondary btn-compact shrink-0"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void attempt(onClick).finally(() => setBusy(false));
      }}
    >
      {label}
    </button>
  );
}

/** The one thing to do about the machine's state, if there is one. */
function machineAction(machine: MachineInfo): ReactNode {
  const { host } = machine;
  const install = () => window.api.machines.install(host);
  if (machine.status === 'needs_install') return <Action label="Install" onClick={install} />;
  if (machine.update) return <Action label={`Update to ${releaseOf(machine.update.to)}`} onClick={install} />;
  if (machine.status === 'needs_login') return <Action label="Log in" onClick={() => openMachineLogin(host)} />;
  if (machine.status === 'rebuilt') return <Action label="Connect" onClick={() => window.api.machines.trust(host)} />;
  if (machine.status === 'idle' || machine.status === 'unreachable')
    return <Action label="Connect" onClick={() => window.api.machines.connect(host)} />;
  return null;
}

function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-1.5 rounded-[7px] bg-ink/[0.05] pl-2 pr-1 py-1">
      <code className="flex-1 min-w-0 truncate font-mono text-[11.5px] text-text-primary">{command}</code>
      <button
        type="button"
        className="shrink-0 flex items-center gap-1 px-1.5 h-6 rounded-md text-xs text-text-secondary hover:text-text-primary hover:bg-ink/10"
        onClick={() => void navigator.clipboard.writeText(command).then(() => setCopied(true))}
      >
        <Icon name={copied ? 'check' : 'copy'} className="w-3.5 h-3.5" />
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function TextAction({
  value,
  placeholder,
  label,
  button,
  onChange,
  onSubmit,
}: {
  value: string;
  placeholder: string;
  label: string;
  button: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-4 py-3">
      <input
        value={value}
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && onSubmit()}
        className={FIELD}
      />
      <button type="button" className="btn-secondary btn-compact" onClick={onSubmit}>
        {button}
      </button>
    </div>
  );
}

function AddRemoteProject({ host }: { host: string }) {
  const [folder, setFolder] = useState('');
  const add = async () => {
    const trimmed = folder.trim();
    if (!trimmed.startsWith('/')) return;
    const result = await window.api.addProject(`ssh://${host}${trimmed}`);
    if (!result.success) {
      useProjectStore.getState().addToast(result.error ?? 'Could not add that folder', 'error');
      return;
    }
    setFolder('');
    useAppStore.getState().setProjects(await window.api.refreshProjects());
  };
  return (
    <TextAction
      value={folder}
      placeholder="/path/to/repo"
      label={`Add a project on ${host}`}
      button="Add project"
      onChange={setFolder}
      onSubmit={() => void add()}
    />
  );
}

function AddMachine({ onAdded }: { onAdded: (machines: MachineInfo[]) => void }) {
  const [target, setTarget] = useState('');
  const add = () =>
    attempt(async () => {
      if (!target.trim()) return;
      onAdded(await window.api.machines.add(target));
      setTarget('');
    });
  return (
    <TextAction
      value={target}
      placeholder="user@host:port"
      label="Add a machine"
      button="Add machine"
      onChange={setTarget}
      onSubmit={() => void add()}
    />
  );
}

function MachineRow({ machine, onChange }: { machine: MachineInfo; onChange: (machines: MachineInfo[]) => void }) {
  const { host } = machine;
  const toggle = async () => {
    onChange(await window.api.machines.setEnabled(host, !machine.enabled));
    if (machine.enabled) useAppStore.getState().setProjects(await window.api.refreshProjects());
  };
  const setOption = (option: MachineOption) =>
    void attempt(async () => onChange(await window.api.machines.setOption(host, option, !machine[option])));
  const action = machine.enabled ? machineAction(machine) : null;
  return (
    <div data-testid="machine-row" data-status={machine.enabled ? (machine.status ?? 'idle') : 'off'}>
      <ToggleRow
        label={host}
        description={machine.enabled ? statusLine(machine) : 'Off'}
        checked={machine.enabled}
        onChange={() => void toggle()}
      />
      {action && <div className="flex justify-end px-4 pb-3 -mt-1">{action}</div>}
      {machine.enabled && machine.linger && (
        <div className="flex flex-col gap-1.5 px-4 pb-3 text-xs text-text-tertiary">
          <div className="text-text-secondary">Agents on {host} stop when you disconnect</div>
          <div>
            The server ends your programs when your last login closes, for example when your laptop sleeps. Run this on{' '}
            {host} once:
          </div>
          <CopyCommand command={machine.linger} />
        </div>
      )}
      {machine.enabled && machine.noSandbox && (
        <div className="px-4 pb-3 text-xs text-text-tertiary">{machine.noSandbox}</div>
      )}
      {machine.enabled && machine.status === 'connected' && (
        <>
          <ToggleRow
            label="Forward SSH agent"
            description="Terminals and agents there can use this computer's SSH keys."
            checked={machine.forwardAgent}
            onChange={() => setOption('forwardAgent')}
          />
          <ToggleRow
            label="Start at boot"
            description="Starts Ouijit there when the machine starts."
            checked={machine.startAtBoot}
            onChange={() => setOption('startAtBoot')}
          />
          <AddRemoteProject host={host} />
        </>
      )}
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
    <>
      <p className="text-xs text-text-tertiary">
        Run projects on another Mac or Linux machine you reach over SSH. Its terminals and chats show up here beside
        your own, and its agents keep running while this computer sleeps.
      </p>
      <div className={PANEL}>
        {machines.map((machine) => (
          <MachineRow key={machine.host} machine={machine} onChange={setMachines} />
        ))}
        <AddMachine onAdded={setMachines} />
      </div>
    </>
  );
}
