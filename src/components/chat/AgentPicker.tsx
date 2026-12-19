import { useEffect, useState } from 'react';
import { MenuItem, MenuPopover } from '../ui/Menu';
import { SettingsTrigger } from '../ui/SettingsTrigger';
import { ToggleRow } from '../ui/SettingsRows';
import { CHAT_AGENT_LABELS, CHAT_SETTING_KEYS } from '../../chat/preferences';
import { CHAT_AGENT_IDS, type ChatAgentId } from '../../chat/model';
import { loadChatSettings } from '../../services/chatSettings';
import { agentHint, useAgentProbes } from './chatAgentProbes';
import { machineHostOf } from '../../stores/machineStore';

function Row({ label, description, children }: { label: string; description?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-4 py-3 hover:bg-ink/[0.02]">
      <div className="flex-1 min-w-0">
        <div className="text-sm text-text-primary">{label}</div>
        {description && <div className="text-xs text-text-tertiary mt-0.5">{description}</div>}
      </div>
      {children}
    </div>
  );
}

/**
 * An agent choice, as rows in a settings panel, with what that agent alone
 * needs set under it. Those options are the agent's wherever it runs, so the
 * main chat and every project show the same values.
 *
 * Given `appDefault`, the choice can also be null: follow the app's agent.
 */
export function AgentPicker({
  label = 'Agent',
  agent: chosen,
  appDefault,
  ariaLabel,
  onChange,
  withOptions = true,
  projectPath,
}: {
  label?: string;
  agent: ChatAgentId | null;
  appDefault?: ChatAgentId;
  ariaLabel: string;
  onChange: (agent: ChatAgentId | null) => void;
  withOptions?: boolean;
  projectPath?: string;
}) {
  const agent = chosen ?? appDefault ?? 'claude';
  const probes = useAgentProbes(projectPath);
  const [open, setOpen] = useState(false);
  const [piApprovals, setPiApprovals] = useState(false);
  const [acpCommand, setAcpCommand] = useState('');
  useEffect(() => {
    void loadChatSettings().then((loaded) => {
      setPiApprovals(loaded.piApprovals);
      setAcpCommand(loaded.acpCommand);
    });
  }, []);
  const probe = probes[agent];

  return (
    <>
      <Row
        label={label}
        description={
          probe?.problem ??
          (probe?.loggedIn === false
            ? `${CHAT_AGENT_LABELS[agent]} is not logged in${projectPath && machineHostOf(projectPath) ? ` on ${machineHostOf(projectPath)}` : ''}`
            : probe?.version
              ? `${CHAT_AGENT_LABELS[agent]} ${probe.version}`
              : undefined)
        }
      >
        <MenuPopover
          open={open}
          onOpenChange={setOpen}
          className="w-56 max-h-[22rem]"
          trigger={(ref) => (
            <SettingsTrigger
              triggerRef={ref}
              label={ariaLabel}
              value={chosen ? CHAT_AGENT_LABELS[chosen] : `App default (${CHAT_AGENT_LABELS[agent]})`}
              open={open}
              onToggle={() => setOpen(!open)}
            />
          )}
        >
          {appDefault && (
            <MenuItem
              label="App default"
              hint={CHAT_AGENT_LABELS[appDefault]}
              selected={!chosen}
              onClick={() => {
                setOpen(false);
                onChange(null);
              }}
            />
          )}
          {CHAT_AGENT_IDS.map((id) => (
            <MenuItem
              key={id}
              label={CHAT_AGENT_LABELS[id]}
              hint={agentHint(id, probes)}
              selected={chosen === id || (!appDefault && agent === id)}
              onClick={() => {
                setOpen(false);
                onChange(id);
              }}
            />
          ))}
        </MenuPopover>
      </Row>
      {withOptions && agent === 'pi' && (
        <ToggleRow
          label="Ask before Pi runs tools"
          description="Pi runs tools without asking. This adds an approval before each one, in chat."
          checked={piApprovals}
          onChange={() => {
            const next = !piApprovals;
            setPiApprovals(next);
            void window.api.globalSettings.set(CHAT_SETTING_KEYS.piApprovals, next ? '1' : '');
          }}
        />
      )}
      {withOptions && agent === 'acp' && (
        <Row label="ACP agent command" description="Any agent that speaks the Agent Client Protocol over stdio.">
          <input
            className="field w-[16rem] font-mono text-[12px]"
            placeholder="gemini --experimental-acp"
            value={acpCommand}
            onChange={(event) => setAcpCommand(event.target.value)}
            onBlur={() => void window.api.globalSettings.set(CHAT_SETTING_KEYS.acpCommand, acpCommand.trim())}
          />
        </Row>
      )}
    </>
  );
}
