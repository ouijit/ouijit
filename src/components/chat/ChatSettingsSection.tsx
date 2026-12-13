import { ToggleRow } from '../ui/SettingsRows';
import { CHAT_SETTING_KEYS } from '../../chat/preferences';
import { setChatEnabled } from './chatActions';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { AgentPicker } from './AgentPicker';
import { MainChatSettings, PANEL } from './MainChatSettings';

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
          onChange={() => {
            void window.api.globalSettings.set(CHAT_SETTING_KEYS.enabled, enabled ? '' : '1');
            void setChatEnabled(!enabled);
          }}
        />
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
              onChange={(agent) => {
                if (!agent) return;
                useHomeChatStore.getState().setTaskAgent(agent);
                void window.api.globalSettings.set(CHAT_SETTING_KEYS.taskAgent, agent);
              }}
            />
          </div>
        </section>
      )}
    </>
  );
}
