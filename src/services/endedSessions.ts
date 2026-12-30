import { disposeHomePanelHost } from '../components/chat/homeChatPanels';
import { dropCard } from '../components/terminal/terminalActions';
import { inScope, type SessionsEnded } from '../endedScope';
import { useAppStore } from '../stores/appStore';
import { isHomeChat } from '../stores/homeChatStore';
import { getProjectTasks, loadTasks } from '../stores/projectDataStore';
import { useTerminalStore } from '../stores/terminalStore';
import { useWaitingStore } from '../stores/waitingStore';

/**
 * A card outlives the terminal or chat it shows, and holds its task's row in
 * the sidebar while it is open, so every card in the scope goes, one whose
 * program had already ended included. A card still opening on a task is left:
 * ouid refuses to start it once the task is gone.
 */
export async function dropEnded({ scope, kept }: SessionsEnded): Promise<void> {
  const { displayStates } = useTerminalStore.getState();
  const oneTask = 'projectPath' in scope && scope.taskNumber !== undefined;
  for (const { ptyId, projectPath, taskId, isLoading } of Object.values(displayStates)) {
    if (kept.includes(ptyId) || (oneTask && isLoading)) continue;
    if (!inScope(scope, ptyId, { projectPath, ...(taskId != null && { taskNumber: taskId }) })) continue;
    useWaitingStore.getState().cardClosed(ptyId);
    if (isHomeChat(ptyId)) disposeHomePanelHost(ptyId);
    else dropCard(ptyId);
  }
  if ('sessionId' in scope) return;
  const { projectPath, taskNumber } = scope;
  if (taskNumber === undefined) useAppStore.getState().setProjects(await window.api.refreshProjects());
  else if (getProjectTasks(projectPath).some((task) => task.taskNumber === taskNumber)) await loadTasks(projectPath);
}
