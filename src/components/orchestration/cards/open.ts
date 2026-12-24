import { activateTask, focusTerminal, navigate } from '../../navigation';
import { openHomeChat } from '../../chat/homeChatActions';
import { openAutomation } from '../../automations/automationActions';
import { openPullRequestInPanel } from '../../../services/githubTaskActions';
import { useAppStore } from '../../../stores/appStore';
import { useTerminalStore } from '../../../stores/terminalStore';
import type { OrchChat, OrchTask } from '../../../orchestration/types';
import type { GNode, Tree } from '../graph';

async function openTask(task: OrchTask, sessions: OrchChat[]): Promise<void> {
  const shown = sessions.find((c) => useTerminalStore.getState().displayStates[c.id]);
  if (shown) return focusTerminal(shown.id, { projectPath: task.projectPath });
  const project = useAppStore.getState().projects.find((p) => p.path === task.projectPath);
  if (!project) return;
  const full = (await window.api.task.getAll(task.projectPath)).find((t) => t.taskNumber === task.number);
  if (full) await activateTask(project, full);
}

export function openNode(node: GNode, tree: Tree, spread: (group: GNode) => void): void {
  const r = node.ref;
  switch (r.kind) {
    case 'chat':
      if (r.chat.role === 'home') void navigate(() => openHomeChat(r.chat.id));
      else void navigate(() => focusTerminal(r.chat.id, { projectPath: r.chat.projectPath ?? undefined }));
      return;
    case 'task':
      void navigate(() => openTask(r.task, r.sessions));
      return;
    case 'pr':
      openPullRequestInPanel(r.pr.projectPath, r.pr.number);
      return;
    case 'auto':
      openAutomation(r.automation.folder);
      return;
    case 'group':
      spread(node);
      return;
    case 'sub': {
      const owner = node.parent ? tree.nodes.get(node.parent) : undefined;
      if (owner) openNode(owner, tree, spread);
      return;
    }
  }
}
