import { catchUpChat, useChatStore } from '../../stores/chatStore';
import { terminalInstances } from './terminalRegistry';
import { reconnectOrphanedSessions } from './terminalActions';
import { reconnectChatSessions } from '../chat/chatActions';
import { useAppStore } from '../../stores/appStore';

/**
 * Cards follow ouid across its restarts: a terminal it started again redraws
 * from its saved screen, and after ouid itself comes back every card catches
 * up on what it missed, and any session started meanwhile gets a card.
 */
export function listenForReattach(): () => void {
  const offRestarted = window.api.pty.onRestarted((ptyId) => {
    void terminalInstances.get(ptyId)?.resync();
  });
  const offReconnected = window.api.onOuidReconnected(() => {
    for (const term of terminalInstances.values()) {
      if (term.surface !== 'chat') void term.resync();
    }
    for (const id of Object.keys(useChatStore.getState().sessions)) void catchUpChat(id);
    void reconnectOrphanedSessions().then(() => reconnectChatSessions());
  });
  // A machine that connects brings its projects, terminals and chats.
  const offMachines = window.api.machines.onChanged(async () => {
    useAppStore.getState().setProjects(await window.api.refreshProjects());
    await reconnectOrphanedSessions();
    await reconnectChatSessions();
  });
  return () => {
    offRestarted();
    offReconnected();
    offMachines();
  };
}
