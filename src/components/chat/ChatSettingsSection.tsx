import { useState } from 'react';
import { MenuItem, MenuPopover } from '../ui/Menu';
import { saveSetting } from '../../services/saveSetting';
import { SettingsRow, ToggleRow } from '../ui/SettingsRows';
import { SettingsTrigger } from '../ui/SettingsTrigger';
import { MOD_LABEL } from '../../utils/modKey';
import { CHAT_SETTING_KEYS, type ChatSendKey } from '../../chat/preferences';
import { setChatEnabled } from './chatActions';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { AgentPicker } from './AgentPicker';
import { MainChatSettings, PANEL } from './MainChatSettings';

const SEND_KEYS: Record<ChatSendKey, { label: string; description: string }> = {
  enter: { label: 'Enter', description: 'Shift+Enter adds a line.' },
  'mod-enter': { label: `${MOD_LABEL.trim()} Enter`, description: 'Enter adds a line.' },
};

function SendKeyRow() {
  const sendKey = useHomeChatStore((s) => s.sendKey);
  const [open, setOpen] = useState(false);
  return (
    <SettingsRow label="Send messages with" description={SEND_KEYS[sendKey].description}>
      <MenuPopover
        open={open}
        onOpenChange={setOpen}
        className="w-44"
        trigger={(ref) => (
          <SettingsTrigger
            triggerRef={ref}
            label="Choose what sends a message"
            value={SEND_KEYS[sendKey].label}
            open={open}
            onToggle={() => setOpen(!open)}
          />
        )}
      >
        {(Object.keys(SEND_KEYS) as ChatSendKey[]).map((key) => (
          <MenuItem
            key={key}
            label={SEND_KEYS[key].label}
            selected={sendKey === key}
            onClick={async () => {
              setOpen(false);
              useHomeChatStore.getState().setSendKey(key);
              if (!(await saveSetting(CHAT_SETTING_KEYS.sendKey, key))) useHomeChatStore.getState().setSendKey(sendKey);
            }}
          />
        ))}
      </MenuPopover>
    </SettingsRow>
  );
}

export function ChatSettingsSection() {
  const enabled = useHomeChatStore((s) => s.enabled);
  const taskAgent = useHomeChatStore((s) => s.taskAgent);
  return (
    <>
      <div className={PANEL}>
        <ToggleRow
          label="Chat"
          description="A conversation that runs your tasks across projects, and tasks that open as a chat."
          checked={enabled}
          onChange={async () => {
            if (await saveSetting(CHAT_SETTING_KEYS.enabled, enabled ? '' : '1')) await setChatEnabled(!enabled);
          }}
        />
        {enabled && <SendKeyRow />}
      </div>
      {enabled && <MainChatSettings />}
      {enabled && (
        <section aria-label="Task chats" className="space-y-3">
          <h3 className="text-sm font-semibold text-text-primary">Task chats</h3>
          <div className={PANEL}>
            <AgentPicker
              label="Default agent"
              agent={taskAgent}
              ariaLabel="Choose the agent task chats run"
              onChange={async (agent) => {
                if (agent && (await saveSetting(CHAT_SETTING_KEYS.taskAgent, agent)))
                  useHomeChatStore.getState().setTaskAgent(agent);
              }}
            />
          </div>
        </section>
      )}
    </>
  );
}
