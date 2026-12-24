import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { DialogOverlay } from '../dialogs/DialogOverlay';
import { ToggleRow } from '../ui/SettingsRows';
import { Icon } from '../terminal/Icon';
import { addProjectTerminal } from '../terminal/terminalActions';
import { useMachineStore, releaseOf } from '../../stores/machineStore';
import { useStopAllStore } from '../../stores/stopAllStore';
import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { useUIStore } from '../../stores/uiStore';
import { CHAT_AGENT_LABELS } from '../../chat/preferences';
import { stillWorking, type ChatSessionInfo } from '../../chat/model';
import { ago, machineState, plural, when } from './machineStatus';
import type { MachineInfo, MachineOption, MachineSessions } from '../../types';
import { PRODUCT_NAME, REMOTE_FOLDER } from '../../appIdentity';

const PANEL =
  'glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden divide-y divide-separator bg-terminal-bg';

async function attempt(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (error) {
    useProjectStore.getState().addToast(error instanceof Error ? error.message : String(error), 'error');
  }
}

function folderName(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() ?? path;
}

type Attention = 'rebuilt' | 'updating' | 'update' | 'sandbox' | 'linger' | null;

function attentionOf(machine: MachineInfo, updateAsked: boolean): Attention {
  if (machine.status === 'rebuilt') return 'rebuilt';
  if (machine.updatingTo) return 'updating';
  if (machine.update && updateAsked) return 'update';
  if (machine.noSandbox) return 'sandbox';
  if (machine.linger) return 'linger';
  return null;
}

function Callout({
  tone,
  icon,
  title,
  children,
}: {
  tone: 'info' | 'warn';
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div
      data-testid="machine-attention"
      className={`rounded-[12px] px-4 py-3.5 border ${
        tone === 'info' ? 'bg-accent/[0.08] border-accent/25' : 'bg-ansi-yellow/[0.08] border-ansi-yellow/20'
      }`}
    >
      <div className="flex items-center gap-2 text-[13.5px] font-semibold text-text-primary">
        <span className={tone === 'info' ? 'text-accent' : 'text-ansi-yellow'}>{icon}</span>
        {title}
      </div>
      {children}
    </div>
  );
}

function Body({ children }: { children: ReactNode }) {
  return <div className="text-[12.5px] text-text-secondary mt-1 leading-normal">{children}</div>;
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex gap-2 mt-3">{children}</div>;
}

function CommandLine({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 mt-2.5 h-[34px] pl-3 pr-1.5 rounded-[8px] bg-black/35 font-mono text-xs text-text-primary">
      <span className="flex-1 min-w-0 truncate">{children}</span>
      {action}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn-secondary btn-compact"
      onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
    >
      <Icon name={copied ? 'check' : 'copy'} className="w-3.5 h-3.5" />
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function sandboxReason(noSandbox: string): string {
  return /\(([^)]*)\)\s*$/.exec(noSandbox)?.[1] ?? noSandbox;
}

function systemName(machine: MachineInfo): string {
  const arch = machine.system?.split(', ')[1];
  const os = machine.system?.startsWith('macOS') ? 'macOS' : 'Linux';
  return arch ? `${os} ${arch}` : os;
}

function AttentionBlock({
  kind,
  machine,
  busyChats,
  onDismiss,
  onClose,
}: {
  kind: Attention;
  machine: MachineInfo;
  busyChats: string[];
  onDismiss: () => void;
  onClose: () => void;
}) {
  const { host, name } = machine;
  if (kind === 'update' && machine.update) {
    return (
      <Callout
        tone="info"
        icon={<Icon name="arrow-circle-up" className="w-[15px] h-[15px]" />}
        title={`${PRODUCT_NAME} ${releaseOf(machine.update.to)} is on this Mac. ${name} has ${releaseOf(machine.update.from)}.`}
      >
        <Body>
          Updating copies this Mac's version there. {PRODUCT_NAME} waits for chats to finish their current turn, then
          restarts. Terminals and agents keep running.
        </Body>
        <Actions>
          <button
            type="button"
            className="btn-primary btn-compact"
            onClick={() => void attempt(() => window.api.machines.install(host))}
          >
            Update {name}
          </button>
          <button type="button" className="btn-secondary btn-compact" onClick={onDismiss}>
            Not Now
          </button>
        </Actions>
      </Callout>
    );
  }
  if (kind === 'updating') {
    const waiting = busyChats.length;
    return (
      <Callout
        tone="info"
        icon={
          <span className="block w-[13px] h-[13px] rounded-full border-[1.5px] border-ink/20 border-t-ink/85 animate-spin" />
        }
        title={
          waiting
            ? `Waiting for ${plural(waiting, 'chat')} to finish ${waiting === 1 ? 'its' : 'their'} turn`
            : `Restarting ${PRODUCT_NAME} on ${name}`
        }
      >
        <Body>
          {waiting
            ? `${busyChats.join(', ')} ${waiting === 1 ? 'is' : 'are'} mid-reply. ${PRODUCT_NAME} restarts on ${name} as soon as ${waiting === 1 ? 'it stops' : 'they stop'}. Nothing is cut off.`
            : `${PRODUCT_NAME} restarts on ${name} now. Nothing is cut off.`}
        </Body>
        <div className="h-0.5 mt-3 rounded-sm bg-ink/[0.08] overflow-hidden">
          <div className="h-full w-[35%] bg-accent" />
        </div>
        <Actions>
          <button
            type="button"
            className="btn-secondary btn-compact"
            onClick={() => void attempt(() => window.api.machines.cancelUpdate(host))}
          >
            Cancel Update
          </button>
        </Actions>
      </Callout>
    );
  }
  if (kind === 'rebuilt') {
    const projects = useAppStore
      .getState()
      .projects.filter((project) => project.path.startsWith(`ssh://${host}/`))
      .map((project) => project.name);
    return (
      <Callout
        tone="warn"
        icon={<Icon name="warning" className="w-[15px] h-[15px]" />}
        title={`A different ${PRODUCT_NAME} answered at ${name}`}
      >
        <Body>
          The machine may have been rebuilt or replaced. {PRODUCT_NAME} won't send it anything until you trust it.
          {projects.length > 0 &&
            ` Your ${projects.join(', ')} ${projects.length === 1 ? 'project stays' : 'projects stay'} listed.`}
        </Body>
        {machine.identity && (
          <CommandLine>
            <span className="text-text-tertiary">Was</span> {machine.identity.was}{' '}
            <span className="text-text-tertiary">· now</span> {machine.identity.now}
          </CommandLine>
        )}
        <Actions>
          <button
            type="button"
            className="btn-primary btn-compact"
            onClick={() => void attempt(() => window.api.machines.trust(host))}
          >
            Connect
          </button>
          <button type="button" className="btn-secondary btn-compact" onClick={onClose}>
            Not Now
          </button>
        </Actions>
      </Callout>
    );
  }
  if (kind === 'sandbox') {
    return (
      <Callout
        tone="warn"
        icon={<Icon name="shield-slash" className="w-[15px] h-[15px]" />}
        title={`No sandbox on ${name}`}
      >
        <Body>
          nono couldn't be verified for {systemName(machine)}, so {PRODUCT_NAME} didn't install it. Sandboxed chats and
          terminals won't start here. Unsandboxed ones run as usual.
        </Body>
        <Actions>
          <button
            type="button"
            className="btn-secondary btn-compact"
            onClick={() => void attempt(() => window.api.machines.retrySandbox(host))}
          >
            Try Again
          </button>
        </Actions>
      </Callout>
    );
  }
  if (kind === 'linger' && machine.linger) {
    const home = machine.home;
    return (
      <Callout
        tone="warn"
        icon={<Icon name="warning" className="w-[15px] h-[15px]" />}
        title={`Agents on ${name} stop when you disconnect`}
      >
        <Body>
          The server ends your programs when your last login closes, for example when this Mac sleeps. Run this on{' '}
          {name} once:
        </Body>
        <CommandLine action={<CopyButton text={machine.linger} />}>{machine.linger}</CommandLine>
        {home && (
          <Actions>
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => {
                onClose();
                void attempt(() => addProjectTerminal(home, undefined, { label: `Terminal on ${name}` }));
              }}
            >
              <Icon name="terminal-window" className="w-3.5 h-3.5" />
              Open Terminal on {name}
            </button>
          </Actions>
        )}
      </Callout>
    );
  }
  return null;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-3.5 py-2.5 text-[13px]">
      <span className="w-[170px] shrink-0 text-text-secondary">{label}</span>
      <span className="flex-1 min-w-0 text-text-primary">{children}</span>
    </div>
  );
}

function Dim({ children }: { children: ReactNode }) {
  return <span className="text-text-tertiary">{children}</span>;
}

function running(sessions: MachineSessions | undefined, machine: MachineInfo): string | null {
  if (!sessions) return null;
  const parts = [
    sessions.agents ? plural(sessions.agents, 'agent') : null,
    sessions.terminals ? plural(sessions.terminals, 'terminal') : null,
  ].filter(Boolean);
  if (parts.length === 0) return 'Nothing';
  return `${parts.join(', ')}${machine.noSandbox ? ', unsandboxed' : ''}`;
}

function DetailRows({ machine, sessions }: { machine: MachineInfo; sessions: MachineSessions | undefined }) {
  if (machine.status === 'rebuilt') {
    const projects = useAppStore
      .getState()
      .projects.filter((project) => project.path.startsWith(`ssh://${machine.host}/`))
      .map((project) => project.name);
    return (
      <>
        {machine.lastSeen && <Row label="Last connected">{when(machine.lastSeen)}</Row>}
        {projects.length > 0 && <Row label="Projects">{projects.join(', ')}</Row>}
      </>
    );
  }
  const now = running(sessions, machine);
  const agents = (machine.agents ?? [])
    .filter((agent) => agent.installed)
    .map((agent) =>
      [CHAT_AGENT_LABELS[agent.agent as keyof typeof CHAT_AGENT_LABELS] ?? agent.agent, agent.version]
        .filter(Boolean)
        .join(' '),
    );
  const lingerRow = machine.lingerChecked !== undefined && (
    <Row label="After you disconnect">
      {machine.linger ? (
        <>
          Agents stop <Dim>· checked {ago(machine.lingerChecked)}</Dim>
        </>
      ) : (
        'Agents keep running'
      )}
    </Row>
  );
  const sandboxRow = machine.noSandbox ? (
    <Row label="Sandbox">
      Not available <Dim>· {sandboxReason(machine.noSandbox)}</Dim>
    </Row>
  ) : (
    machine.sandbox && (
      <Row label="Sandbox">
        nono {machine.sandbox} <Dim>· checksum verified</Dim>
      </Row>
    )
  );
  return (
    <>
      {now && machine.status === 'connected' && <Row label="Running now">{now}</Row>}
      {machine.linger && lingerRow}
      {agents.length > 0 && <Row label="Agents">{agents.join(' · ')}</Row>}
      {sandboxRow}
      {!machine.linger && lingerRow}
      {machine.status !== 'connected' && machine.lastSeen && <Row label="Last connected">{when(machine.lastSeen)}</Row>}
    </>
  );
}

function UpdateButton({
  machine,
  attention,
  onAsk,
}: {
  machine: MachineInfo;
  attention: Attention;
  onAsk: () => void;
}) {
  if (machine.status !== 'connected' || (attention && attention !== 'updating')) return null;
  if (machine.updatingTo) {
    return (
      <button type="button" className="btn-secondary btn-compact" disabled>
        Updating…
      </button>
    );
  }
  if (machine.update) {
    return (
      <button type="button" className="btn-primary btn-compact" onClick={onAsk}>
        Update…
      </button>
    );
  }
  return (
    <button type="button" className="btn-secondary btn-compact" disabled>
      Up to Date
    </button>
  );
}

async function confirmRemove(machine: MachineInfo, close: () => void): Promise<void> {
  const { host, name } = machine;
  const confirmed = await useUIStore.getState().requestConfirm({
    title: `Remove ${name}?`,
    lines: [
      `Agents and terminals on ${name} stop.`,
      `${PRODUCT_NAME} and its tasks and chats there, all in ~/${REMOTE_FOLDER}, are deleted. Your repositories aren't touched.`,
    ],
    confirmLabel: 'Remove',
  });
  if (!confirmed) return;
  close();
  await attempt(async () => {
    const { removed } = await window.api.machines.remove(host);
    if (!removed) {
      const forget = await useUIStore.getState().requestConfirm({
        title: `Can't reach ${name}`,
        lines: [
          `Nothing on ${name} was uninstalled.`,
          `Forget it here anyway? What ${PRODUCT_NAME} installed there, in ~/${REMOTE_FOLDER}, stays.`,
        ],
        confirmLabel: 'Forget',
      });
      if (!forget) return;
      await window.api.machines.remove(host, true);
    }
    useAppStore.getState().setProjects(await window.api.refreshProjects());
  });
}

function Sheet({ machine, onClose }: { machine: MachineInfo; onClose: () => void }) {
  const [visible, setVisible] = useState(false);
  const [sessions, setSessions] = useState<MachineSessions | undefined>();
  const [busyChats, setBusyChats] = useState<string[]>([]);
  const [updateAsked, setUpdateAsked] = useState(false);
  const { host, name } = machine;

  useEffect(() => {
    requestAnimationFrame(() => setVisible(true));
  }, []);

  useEffect(() => {
    let live = true;
    const read = async () => {
      const summary = await window.api.sessions.summary().catch(() => null);
      if (live) setSessions(summary?.find((entry) => entry.host === host));
      const chats = (await window.api.chat.listLive().catch(() => [])) as ChatSessionInfo[];
      if (!live) return;
      setBusyChats(
        chats
          .filter(
            (chat) =>
              chat.projectPath.startsWith(`ssh://${host}/`) && (stillWorking(chat) || chat.status === 'awaiting'),
          )
          .map((chat) => [folderName(chat.projectPath), chat.label].filter(Boolean).join(' / ')),
      );
    };
    void read();
    const timer = setInterval(() => void read(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [host]);

  const dismiss = useCallback(() => {
    setVisible(false);
    setTimeout(onClose, 200);
  }, [onClose]);

  const setOption = (option: MachineOption) =>
    void attempt(() => window.api.machines.setOption(host, option, !machine[option]));

  const text = machineState(machine, 'sheet');
  const attention = attentionOf(machine, updateAsked);

  return (
    <DialogOverlay visible={visible} onDismiss={dismiss} maxWidth={600}>
      <div data-testid="machine-sheet" aria-label={name} role="dialog">
        <div className="flex items-center gap-3.5">
          <span className="w-10 h-10 rounded-[10px] bg-ink/[0.07] grid place-items-center text-text-secondary">
            <Icon name="hard-drives" className="w-[21px] h-[21px]" />
          </span>
          <div className="min-w-0">
            <div className="text-[17px] font-semibold text-text-primary truncate">{name}</div>
            <div className="font-mono text-[11.5px] text-text-tertiary truncate">{machine.target}</div>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={dismiss}
            className="ml-auto self-start w-7 h-7 rounded-lg grid place-items-center text-text-tertiary hover:text-text-primary hover:bg-ink/[0.06]"
          >
            <Icon name="x" className="w-4 h-4" />
          </button>
        </div>
        <div className="flex items-center gap-2 text-[13px] text-text-secondary mt-3.5 mb-4">
          {text}
          {machine.status === 'connected' && machine.update && !machine.updatingTo && (
            <span className="text-text-tertiary">· {releaseOf(machine.update.to)} is available</span>
          )}
        </div>
        <AttentionBlock
          kind={attention}
          machine={machine}
          busyChats={busyChats}
          onDismiss={() => setUpdateAsked(false)}
          onClose={dismiss}
        />
        <div className={`${PANEL} ${attention ? 'mt-3.5' : ''}`}>
          <DetailRows machine={machine} sessions={sessions} />
        </div>
        <div className="text-xs font-medium text-text-tertiary mt-[18px] mb-2 mx-0.5">Options</div>
        <div className={PANEL}>
          <ToggleRow
            label="Start at boot"
            description={`Starts ${PRODUCT_NAME} on ${name} when it boots, so chats come back after a restart.`}
            checked={machine.startAtBoot}
            onChange={() => setOption('startAtBoot')}
          />
          <ToggleRow
            label="Forward SSH agent"
            description={`Lets git and signing on ${name} use this Mac's SSH keys.`}
            checked={machine.forwardAgent}
            onChange={() => setOption('forwardAgent')}
          />
        </div>
        <div className="flex items-center gap-2 mt-5">
          <button
            type="button"
            className="mr-auto px-0.5 py-1 text-[13px] text-error hover:underline"
            onClick={() => void confirmRemove(machine, dismiss)}
          >
            Remove {name}…
          </button>
          <button
            type="button"
            className="btn-secondary btn-compact"
            onClick={() => useStopAllStore.getState().open(host)}
          >
            Stop Sessions Here
          </button>
          <UpdateButton machine={machine} attention={attention} onAsk={() => setUpdateAsked(true)} />
        </div>
      </div>
    </DialogOverlay>
  );
}

/** The open machine's sheet, from Settings › Machines or its sidebar heading. */
export function MachineSheet() {
  const host = useMachineStore((s) => s.sheet);
  const machine = useMachineStore((s) => s.machines.find((m) => m.host === host));
  const close = useCallback(() => useMachineStore.getState().openSheet(null), []);
  if (!host || !machine) return null;
  return <Sheet key={host} machine={machine} onClose={close} />;
}
