import { catchUpChat, useChatStore } from '../../stores/chatStore';
import { terminalInstances } from './terminalRegistry';
import { reconnectOrphanedSessions } from './terminalActions';
import { reconnectChatSessions } from '../chat/chatActions';
import { useAppStore } from '../../stores/appStore';
import { listenForMachines } from '../../stores/machineStore';
import { onResync } from '../../services/serverResync';

/**
 * Cards follow ouid across its restarts: a terminal it started again redraws
 * from its saved screen, and after ouid itself comes back every card catches
 * up on what it missed, and any session started meanwhile gets a card.
 */
export function listenForReattach(): () => void {
  const offRestarted = window.api.pty.onRestarted((ptyId) => {
    void terminalInstances.get(ptyId)?.resync();
  });
  const offReconnected = onResync(async () => {
    for (const term of terminalInstances.values()) {
      if (term.surface !== 'chat') void term.resync();
    }
    await Promise.all(Object.keys(useChatStore.getState().sessions).map(catchUpChat));
    await reconnectOrphanedSessions();
    await reconnectChatSessions();
  });
  const offMachines = listenForMachines(async () => {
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
