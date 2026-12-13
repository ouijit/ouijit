import { useProjectConfig } from '../../stores/projectDataStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { isChatHookType } from '../../chat/preferences';
import type { HookType, ProjectHooks } from '../../types';

const NO_HOOKS: ProjectHooks = {};

/** The board shows and edits the hooks of what new tasks open as. */
export function useBoardHooks(projectPath: string) {
  const config = useProjectConfig(projectPath);
  const chatEnabled = useHomeChatStore((s) => s.enabled);
  const terminalHooks = config?.hooks ?? NO_HOOKS;
  const chatHooks = chatEnabled ? config?.taskOpening.chatHooks : undefined;
  const opensAsChat = !!chatHooks && config?.taskOpening.surface === 'chat';

  const hasChatHook = (type: HookType) => {
    if (!chatHooks || !isChatHookType(type)) return false;
    const { script, message } = chatHooks[type];
    return !!(script.trim() || message.trim());
  };

  return {
    opensAsChat,
    terminalHooks,
    hasHook: (type: HookType) => (opensAsChat ? hasChatHook(type) : !!terminalHooks[type]),
  };
}
