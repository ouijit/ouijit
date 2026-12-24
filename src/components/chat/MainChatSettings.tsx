import { useEffect, useState } from 'react';
import { useChatStore } from '../../stores/chatStore';
import { useProjectStore } from '../../stores/projectStore';
import { MenuItem, MenuPopover } from '../ui/Menu';
import { SettingsTrigger } from '../ui/SettingsTrigger';
import { MainChatInstructionsRow } from './MainChatInstructionsRow';
import {
  DEFAULT_HOME_CHAT_SETTINGS,
  HOME_CHAT_SETTING_KEYS,
  WAKE_EVENTS,
  WAKE_EVENT_LABELS,
  parseHomeChatSettings,
  type HomeChatSettings,
  type WakeEvent,
} from '../../chat/preferences';
import type { ChatAgentId } from '../../chat/model';
import {
  SANDBOX_LABELS,
  SANDBOX_PROVIDER_IDS,
  defaultCliAccess,
  isSandboxCliAccess,
  sandboxCliAccessSettingKey,
  type SandboxCliAccess,
  type SandboxProviderId,
} from '../../sandbox/types';
import { AgentPicker } from './AgentPicker';
import { SandboxProfileRow } from '../scripts/SandboxProfileRow';
import { CustomLauncherRow } from '../scripts/CustomLauncherRow';
import { CliAccessRow } from '../scripts/SandboxSection';
import { saveSetting } from '../../services/saveSetting';
import { SettingsRow, ToggleRow } from '../ui/SettingsRows';

async function loadHomeChatSettings(): Promise<HomeChatSettings> {
  const values = new Map<string, string | undefined>();
  await Promise.all(
    Object.values(HOME_CHAT_SETTING_KEYS).map(async (key) => values.set(key, await window.api.globalSettings.get(key))),
  );
  return parseHomeChatSettings((key) => values.get(key));
}

export const PANEL =
  'glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden divide-y divide-separator bg-terminal-bg';

export function MainChatSettings() {
  const [settings, setSettings] = useState<HomeChatSettings>(DEFAULT_HOME_CHAT_SETTINGS);
  const [runInOpen, setRunInOpen] = useState(false);
  const [cliChanges, setCliChanges] = useState(0);

  useEffect(() => {
    const load = () =>
      void loadHomeChatSettings().then((loaded) => {
        setSettings(loaded);
      });
    load();
    return window.api.onCliChatSettingsChanged(() => {
      load();
      setCliChanges((n) => n + 1);
    });
  }, []);

  const [chatDir, setChatDir] = useState<string | null>(null);
  const [cliAccess, setCliAccess] = useState<SandboxCliAccess>(defaultCliAccess(true));
  useEffect(() => {
    void window.api.homeChat.dir().then(async (dir) => {
      setChatDir(dir);
      const stored = await window.api.globalSettings.get(sandboxCliAccessSettingKey(dir));
      if (isSandboxCliAccess(stored)) setCliAccess(stored);
    });
  }, []);

  const restart = async () => {
    try {
      useChatStore.getState().adopt(await window.api.homeChat.reconfigure());
    } catch (error) {
      useProjectStore.getState().addToast(String(error), 'error');
    }
  };

  /** Agent, sandbox and instructions reach an agent only at launch, so a change restarts the conversations. */
  const save = async (
    key: keyof typeof HOME_CHAT_SETTING_KEYS,
    stored: string,
    change: Partial<HomeChatSettings>,
    restarts: boolean,
  ) => {
    if (!(await saveSetting(HOME_CHAT_SETTING_KEYS[key], stored))) return;
    setSettings((current) => ({ ...current, ...change }));
    if (restarts) await restart();
  };

  const setAgent = (agent: ChatAgentId) => {
    void save('agent', agent, { agent }, true);
  };
  const setSandbox = (sandbox: SandboxProviderId) => {
    void save('sandbox', sandbox, { sandbox }, true);
  };
  const saveInstructions = (text: string) => {
    const next = text.trim();
    if (next === settings.instructions) return;
    void save('instructions', next, { instructions: next }, true);
  };
  const toggleWake = (event: WakeEvent) => {
    const wake = { ...settings.wake, [event]: !settings.wake[event] };
    void save('wake', JSON.stringify(wake), { wake }, false);
  };

  return (
    <section aria-label="Main chat" className="space-y-6">
      <div>
        <h3 className="text-sm font-semibold text-text-primary">Main chat</h3>
        <p className="text-xs text-text-tertiary mt-1">
          Changing its agent, where it runs, or its instructions restarts each running conversation once it is free.
        </p>
      </div>

      <div className={PANEL}>
        <AgentPicker
          agent={settings.agent}
          ariaLabel="Choose the main chat's agent"
          onChange={(agent) => agent && setAgent(agent)}
        />
        <SettingsRow
          label="Run in"
          description={
            settings.sandbox === 'none'
              ? 'On your computer.'
              : settings.sandbox === 'nono'
                ? 'Limited by its sandbox profile.'
                : 'Inside your launcher.'
          }
        >
          <MenuPopover
            open={runInOpen}
            onOpenChange={setRunInOpen}
            className="w-44"
            trigger={(ref) => (
              <SettingsTrigger
                triggerRef={ref}
                label="Choose where the main chat runs"
                value={SANDBOX_LABELS[settings.sandbox]}
                open={runInOpen}
                onToggle={() => setRunInOpen(!runInOpen)}
              />
            )}
          >
            {SANDBOX_PROVIDER_IDS.map((provider) => (
              <MenuItem
                key={provider}
                label={SANDBOX_LABELS[provider]}
                selected={settings.sandbox === provider}
                onClick={() => {
                  setRunInOpen(false);
                  setSandbox(provider);
                }}
              />
            ))}
          </MenuPopover>
        </SettingsRow>
        {settings.sandbox === 'nono' && chatDir && (
          <SandboxProfileRow projectPath={chatDir} onChange={() => void restart()} />
        )}
        {settings.sandbox === 'custom' && chatDir && (
          <CustomLauncherRow key={cliChanges} projectPath={chatDir} onChange={() => void restart()} />
        )}
        {settings.sandbox !== 'none' && chatDir && (
          <CliAccessRow
            value={cliAccess}
            levels={['read', 'all']}
            forChat
            onChange={async (level) => {
              if (!(await saveSetting(sandboxCliAccessSettingKey(chatDir), level))) return;
              setCliAccess(level);
              await restart();
            }}
          />
        )}
        <MainChatInstructionsRow instructions={settings.instructions} onSave={saveInstructions} />
        {WAKE_EVENTS.map((event) => (
          <ToggleRow
            key={event}
            label={WAKE_EVENT_LABELS[event]}
            checked={settings.wake[event]}
            onChange={() => toggleWake(event)}
          />
        ))}
      </div>
    </section>
  );
}
