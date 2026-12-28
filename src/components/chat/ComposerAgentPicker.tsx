import { useEffect, useState } from 'react';
import { MenuPopover } from '../ui/Menu';
import { Icon } from '../terminal/Icon';
import { CHAT_AGENT_LABELS } from '../../chat/preferences';
import { NAMED_AGENT_IDS } from '../../agents/registry';
import type { ChatAgentId, ChatSessionInfo } from '../../chat/model';
import { openAgentLogin } from '../machines/machineActions';
import { useMachineProbes } from './chatAgentProbes';
import { switchChatAgent } from './chatActions';
import { useMachineName } from './machineName';

function ago(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
}

/** The agent a chat runs, changeable until it has taken a turn, as each one stands on the chat's machine. */
export function ComposerAgentPicker({ cardId, info }: { cardId: string; info: ChatSessionInfo }) {
  const [open, setOpen] = useState(false);
  const { probes, at, checkAgain } = useMachineProbes(info.projectPath);
  const where = useMachineName(info.projectPath);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(tick);
  }, [open]);

  const choose = (agent: ChatAgentId) => {
    setOpen(false);
    if (agent !== info.agent) void switchChatAgent(cardId, agent);
  };

  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      placement="top-start"
      className="w-72 max-h-[24rem]"
      trigger={(ref) => (
        <button
          ref={ref}
          type="button"
          aria-label="Agent"
          aria-expanded={open}
          className={`flex items-center gap-1 h-6 px-2 rounded-[7px] text-[12px] transition-colors duration-100 shrink-0 ${
            open ? 'bg-ink/[0.08] text-text-primary' : 'text-text-primary bg-ink/[0.05] hover:bg-ink/[0.08]'
          }`}
          onClick={() => setOpen(!open)}
        >
          {CHAT_AGENT_LABELS[info.agent]}
          <Icon name="caret-down" className="w-3 h-3 shrink-0 opacity-60" />
        </button>
      )}
    >
      <div className="flex items-center gap-2 px-2.5 pt-1 pb-1.5 text-[12px] text-text-tertiary">
        <Icon name={where.host ? 'hard-drives' : 'desktop'} className="w-3.5 h-3.5" />
        Agents on {where.name}
      </div>
      {NAMED_AGENT_IDS.map((agent) => {
        const probe = probes[agent];
        const selected = agent === info.agent;
        const missing = probe?.installed === false;
        return (
          <div
            key={agent}
            role="menuitemradio"
            aria-checked={selected}
            aria-disabled={missing}
            tabIndex={missing ? -1 : 0}
            className={`flex items-center gap-2 px-2.5 py-1.5 rounded-[7px] text-sm transition-colors duration-100 ${
              missing ? 'cursor-default' : 'cursor-pointer hover:bg-ink/[0.08]'
            } ${selected ? 'bg-ink/[0.06]' : ''}`}
            onClick={() => !missing && choose(agent)}
            onKeyDown={(event) => {
              if (!missing && (event.key === 'Enter' || event.key === ' ')) choose(agent);
            }}
          >
            <Icon name="check" className={`w-3.5 h-3.5 shrink-0 text-accent ${selected ? '' : 'invisible'}`} />
            <span className={`flex-1 min-w-0 truncate ${missing ? 'text-text-tertiary' : 'text-text-primary'}`}>
              {CHAT_AGENT_LABELS[agent]}
            </span>
            {missing ? (
              <span className="text-[12px] text-text-tertiary">Not installed</span>
            ) : probe?.loggedIn === false ? (
              <span className="flex items-center gap-2 text-[12px]">
                <span style={{ color: 'var(--color-ansi-yellow)' }}>Not logged in</span>
                {probe.login && (
                  <button
                    type="button"
                    className="text-text-primary underline underline-offset-2"
                    onClick={(event) => {
                      event.stopPropagation();
                      setOpen(false);
                      void openAgentLogin(info.projectPath, CHAT_AGENT_LABELS[agent], probe.login!);
                    }}
                  >
                    Log in
                  </button>
                )}
              </span>
            ) : (
              probe?.version && <span className="font-mono text-[11px] text-text-tertiary">{probe.version}</span>
            )}
          </div>
        );
      })}
      <div className="mt-1 mx-1.5 pt-2 pb-1 px-1 flex items-center gap-2 border-t border-separator text-[12px]">
        <span className="flex-1 text-text-tertiary">
          {at === null
            ? `Checking${where.host ? ` on ${where.name}` : ''}…`
            : `Checked${where.host ? ` on ${where.name}` : ''} ${ago(now - at)}`}
        </span>
        <button
          type="button"
          className="text-text-secondary underline underline-offset-2 hover:text-text-primary"
          onClick={checkAgain}
        >
          Check again
        </button>
      </div>
    </MenuPopover>
  );
}
