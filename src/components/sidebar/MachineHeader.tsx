import { useState } from 'react';
import { Icon } from '../terminal/Icon';
import { Tooltip } from '../ui/Tooltip';
import { MenuPopover } from '../ui/Menu';
import { openMachineLogin } from '../machines/machineActions';
import { releaseOf } from '../../stores/machineStore';
import type { MachineInfo, MachineStatus } from '../../types';

const STATE_TEXT: Record<MachineStatus, string> = {
  idle: 'Not connected',
  connecting: 'Connecting…',
  installing: 'Installing…',
  connected: '',
  needs_install: 'Needs install',
  needs_update: 'Needs update',
  needs_login: 'Needs login',
  rebuilt: 'Rebuilt',
  unreachable: 'Unreachable',
  unsupported: "Can't run here",
};

const LINK = 'shrink-0 text-[11.5px] text-text-secondary hover:text-text-primary underline-offset-2 hover:underline';

function LingerWarning({ host, command }: { host: string; command: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const warning = `Agents on ${host} stop when you disconnect`;
  return (
    <MenuPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setCopied(false);
      }}
      placement="bottom-start"
      className="w-72"
      trigger={(ref) => (
        <Tooltip text="Agents stop when you disconnect. Click for the fix." placement="bottom">
          <button
            ref={ref}
            type="button"
            aria-label={warning}
            className="w-5 h-5 flex items-center justify-center shrink-0 rounded-md text-vcs-modified hover:bg-ink/10"
            onClick={() => setOpen(!open)}
          >
            <Icon name="warning" className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
      )}
    >
      <div className="flex flex-col gap-2 p-1.5 text-[12.5px] text-text-secondary">
        <p className="text-text-primary">{warning}</p>
        <p>The server ends your programs when your last login closes, for example when your laptop sleeps.</p>
        <p>Run this on {host} once:</p>
        <div className="flex items-center gap-1.5 rounded-[7px] bg-ink/[0.05] pl-2 pr-1 py-1">
          <code className="flex-1 min-w-0 truncate font-mono text-[11.5px] text-text-primary">{command}</code>
          <button
            type="button"
            className="shrink-0 flex items-center gap-1 px-1.5 h-6 rounded-md text-text-secondary hover:text-text-primary hover:bg-ink/10"
            onClick={() => void navigator.clipboard.writeText(command).then(() => setCopied(true))}
          >
            <Icon name={copied ? 'check' : 'copy'} className="w-3.5 h-3.5" />
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
    </MenuPopover>
  );
}

/**
 * Heads a machine's projects: its name, whether it is connected, and the one
 * thing to do when it cannot be. `machine` is undefined for this computer, and
 * for a machine its projects name that is no longer turned on.
 */
export function MachineHeader({ host, machine }: { host: string | null; machine?: MachineInfo }) {
  const status = host ? (machine?.status ?? 'idle') : 'connected';
  const connected = status === 'connected';
  const name = host ?? 'This computer';
  let action = null;
  if (host && status === 'needs_login') {
    action = (
      <button type="button" className={LINK} onClick={() => void openMachineLogin(host)}>
        Log in
      </button>
    );
  } else if (host && (status === 'needs_install' || machine?.update)) {
    const update = machine?.update;
    action = (
      <Tooltip
        text={
          update
            ? `Updates Ouijit there from ${releaseOf(update.from)} to ${releaseOf(update.to)}.`
            : (machine?.installs ?? '')
        }
        placement="bottom"
      >
        <button type="button" className={LINK} onClick={() => void window.api.machines.install(host)}>
          {update ? 'Update' : 'Install'}
        </button>
      </Tooltip>
    );
  } else if (host && status === 'rebuilt') {
    action = (
      <Tooltip text="This machine was rebuilt or replaced. Click to connect to the new one." placement="bottom">
        <button type="button" className={LINK} onClick={() => void window.api.machines.trust(host)}>
          Connect
        </button>
      </Tooltip>
    );
  }
  const dialable = host && machine && (status === 'idle' || status === 'unreachable');
  return (
    <div
      className="h-[26px] flex items-center gap-1.5 pl-2.5 pr-1 text-[11.5px]"
      data-machine={host ?? 'local'}
      data-status={status}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${connected ? 'bg-success' : 'bg-text-tertiary'}`}
        aria-hidden
      />
      <button
        type="button"
        disabled={!dialable}
        className="min-w-0 truncate font-semibold text-text-secondary enabled:hover:text-text-primary disabled:cursor-default text-left"
        title={dialable ? `Connect to ${host}` : undefined}
        onClick={() => host && void window.api.machines.connect(host)}
      >
        {name}
      </button>
      {(!connected || action) && (
        <span className="shrink-0 text-text-tertiary">
          {STATE_TEXT[status]}
          {action && !connected && ' ·'}
        </span>
      )}
      {action}
      <span className="flex-1" />
      {host && machine?.linger && <LingerWarning host={host} command={machine.linger} />}
    </div>
  );
}
