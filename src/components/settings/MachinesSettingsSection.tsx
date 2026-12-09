import { useEffect, useState } from 'react';
import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { ToggleRow } from '../ui/SettingsRows';
import type { MachineInfo } from '../../types';

const PANEL =
  'glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden divide-y divide-separator bg-terminal-bg';

function statusLine(machine: MachineInfo): string {
  switch (machine.status) {
    case 'connected':
      return machine.warning ? `Connected. ${machine.warning}` : 'Connected';
    case 'connecting':
      return 'Connecting…';
    case 'installing':
      return 'Installing Ouijit…';
    case 'unsupported':
      return `Can't run here: ${machine.detail ?? 'unsupported'}`;
    case 'offline':
      return machine.detail ? `Offline: ${machine.detail}` : 'Offline';
    default:
      return 'Off';
  }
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
    <div className="flex items-center gap-2 px-4 py-3">
      <input
        value={folder}
        placeholder="/path/to/repo"
        aria-label={`Add a project on ${host}`}
        onChange={(e) => setFolder(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void add()}
        className="flex-1 min-w-0 px-3 py-1.5 text-sm font-mono bg-ink/[0.04] border border-ink/10 rounded-md text-text-primary placeholder:text-text-tertiary outline-none focus:border-accent focus:ring-2 focus:ring-accent-light"
      />
      <button type="button" className="btn-secondary btn-compact" onClick={() => void add()}>
        Add project
      </button>
    </div>
  );
}

export function MachinesSettingsSection() {
  const [machines, setMachines] = useState<MachineInfo[] | null>(null);

  useEffect(() => {
    void window.api.machines.list().then(setMachines);
    return window.api.machines.onChanged(setMachines);
  }, []);

  const toggle = async (machine: MachineInfo) => {
    setMachines(await window.api.machines.setEnabled(machine.host, !machine.enabled));
    if (machine.enabled) useAppStore.getState().setProjects(await window.api.refreshProjects());
  };

  if (!machines) return null;
  return (
    <>
      <p className="text-xs text-text-tertiary">
        Run projects on another computer you reach over SSH. Its terminals and chats keep running there and show up here
        beside your own. Ouijit installs itself on the machine, a Mac or Linux, when you turn it on.
      </p>
      {machines.length === 0 && <p className="text-sm text-text-secondary">No hosts in ~/.ssh/config.</p>}
      {machines.length > 0 && (
        <div className={PANEL}>
          {machines.map((machine) => (
            <div key={machine.host} data-testid="machine-row">
              <ToggleRow
                label={machine.host}
                description={statusLine(machine)}
                checked={machine.enabled}
                onChange={() => void toggle(machine)}
              />
              {machine.status === 'connected' && <AddRemoteProject host={machine.host} />}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
