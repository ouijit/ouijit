import type { ReactNode } from 'react';
import { Icon } from '../terminal/Icon';
import { CHAT_AGENT_LABELS } from '../../chat/preferences';
import type { ChatSessionInfo } from '../../chat/model';
import { useAppStore } from '../../stores/appStore';
import { useMachineStore } from '../../stores/machineStore';
import { useProjectStore } from '../../stores/projectStore';
import { useUIStore } from '../../stores/uiStore';
import { folderName } from '../../utils/folderName';
import { openAgentLogin } from '../machines/machineActions';
import { useAgentProbes, usableInstead } from './chatAgentProbes';
import { switchChatAgent } from './chatActions';
import { useMachineName } from './machineName';
import { PRODUCT_NAME } from '../../appIdentity';

const WARN = 'var(--color-ansi-yellow)';

/** Why a chat's agent has not started and is waiting, or null when it is not. */
export function chatBlocked(info: ChatSessionInfo | undefined): 'login' | 'sandbox' | null {
  if (!info || info.status !== 'error') return null;
  if (info.sandboxRefused) return 'sandbox';
  return info.agentLogin ? 'login' : null;
}

export function BlockedGlyph({ blocked }: { blocked: 'login' | 'sandbox' }) {
  return (
    <span
      className="inline-flex items-center justify-center shrink-0"
      role="img"
      aria-label={blocked === 'login' ? 'Needs a login' : 'No sandbox'}
    >
      <Icon name={blocked === 'login' ? 'key' : 'shield-slash'} className="w-3.5 h-3.5" style={{ color: WARN }} />
    </span>
  );
}

function BlockedCard({
  icon,
  title,
  children,
  actions,
}: {
  icon: string;
  title: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div
      role="status"
      className="rounded-[14px] border px-5 py-4 flex flex-col gap-1.5"
      style={{
        borderColor: `color-mix(in srgb, ${WARN} 28%, transparent)`,
        background: `color-mix(in srgb, ${WARN} 6%, var(--color-terminal-bg))`,
      }}
    >
      <div className="flex items-center gap-2.5 text-[14px] font-semibold text-text-primary">
        <Icon name={icon} className="w-4 h-4" style={{ color: WARN }} />
        {title}
      </div>
      <div className="text-[13px] leading-relaxed text-text-secondary">{children}</div>
      <div className="flex flex-wrap items-center gap-2 mt-1.5">{actions}</div>
    </div>
  );
}

function AgentLoginCard({ info }: { info: ChatSessionInfo }) {
  const where = useMachineName(info.projectPath);
  const here = useAgentProbes();
  const there = useAgentProbes(info.projectPath);
  const label = CHAT_AGENT_LABELS[info.agent];
  const loggedInHere = where.host && here[info.agent]?.loggedIn === true;
  const instead = usableInstead(info.agent, there);
  const on = where.host ? ` on ${where.name}` : '';
  return (
    <BlockedCard
      icon="key"
      title={`${label} isn't logged in${on}`}
      actions={
        <>
          <button
            type="button"
            className="btn-primary btn-compact inline-flex items-center gap-1.5"
            onClick={() => void openAgentLogin(info.projectPath, label, info.agentLogin!)}
          >
            <Icon name="terminal-window" className="w-3.5 h-3.5" />
            Log in{on}
          </button>
          {instead && (
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => void switchChatAgent(info.id, instead)}
            >
              Use {CHAT_AGENT_LABELS[instead]} Instead
            </button>
          )}
        </>
      }
    >
      {loggedInHere && `It's logged in on ${thisComputer()}, but each machine has its own login. `}
      Log in once{on} and this chat starts with your message.
    </BlockedCard>
  );
}

function thisComputer(): string {
  return navigator.platform.toLowerCase().includes('mac') ? 'this Mac' : 'this computer';
}

function SandboxRefusedCard({ info }: { info: ChatSessionInfo }) {
  const where = useMachineName(info.projectPath);
  const project = useAppStore(
    (s) => s.projects.find((p) => p.path === info.projectPath)?.name ?? folderName(info.projectPath),
  );
  const platform = info.sandboxRefused!.platform;
  return (
    <BlockedCard
      icon="shield-slash"
      title={`This chat didn't start: ${where.name} has no sandbox`}
      actions={
        <>
          {where.host && (
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => useMachineStore.getState().openSheet(where.host)}
            >
              {where.name} Details
            </button>
          )}
          <button
            type="button"
            className="btn-secondary btn-compact"
            onClick={() => void runUnsandboxed(info, where.host ? where.name : thisComputer())}
          >
            Run This Chat Unsandboxed…
          </button>
        </>
      }
    >
      {project} runs chats in the sandbox, and nono couldn't be verified for {platform} on {where.name}. {PRODUCT_NAME}{' '}
      won't drop the sandbox on its own.
    </BlockedCard>
  );
}

async function runUnsandboxed(info: ChatSessionInfo, machine: string): Promise<void> {
  const confirmed = await useUIStore.getState().requestConfirm({
    title: 'Run this chat without a sandbox?',
    lines: [
      `${CHAT_AGENT_LABELS[info.agent]} will run on ${machine} with the same access to files, keys and network that your account has there.`,
      'Only this chat runs this way. Other chats and terminals keep the sandbox.',
    ],
    confirmLabel: 'Run Unsandboxed',
    cancelByDefault: true,
  });
  if (!confirmed) return;
  try {
    await window.api.chat.runUnsandboxed(info.id);
  } catch (error) {
    useProjectStore.getState().addToast(String(error instanceof Error ? error.message : error), 'error');
  }
}

/** Marks a chat running without the sandbox it was given. */
export function UnsandboxedMark() {
  return (
    <span className="inline-flex items-center gap-1 shrink-0 text-xs text-text-tertiary">
      <Icon name="shield-slash" className="w-3.5 h-3.5" />
      Unsandboxed
    </span>
  );
}

export function ChatBlockedCard({ info }: { info: ChatSessionInfo }) {
  const blocked = chatBlocked(info);
  if (blocked === 'login') return <AgentLoginCard info={info} />;
  if (blocked === 'sandbox') return <SandboxRefusedCard info={info} />;
  return null;
}

export function useBlockedPlaceholder(info: ChatSessionInfo): string | null {
  const where = useMachineName(info.projectPath);
  const blocked = chatBlocked(info);
  if (blocked === 'login') {
    return `Waiting for ${CHAT_AGENT_LABELS[info.agent]} to log in${where.host ? ` on ${where.name}` : ''}.`;
  }
  if (blocked === 'sandbox') return 'This chat starts once it has a sandbox, or once you choose to run it without one.';
  return null;
}
