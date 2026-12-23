import { useAppStore } from '../../stores/appStore';
import { stackMembers, useTerminalStore } from '../../stores/terminalStore';
import { useUIStore } from '../../stores/uiStore';
import { showTask } from '../../links/openLink';
import { groupByTag, groupByTask, type TaskGroup } from './sidebarTree';

/** Tasks with something open, each once, in the order the sidebar lists them. */
function openTasksInOrder(): TaskGroup[] {
  const { terminalsByProject, displayStates } = useTerminalStore.getState();
  const { projects, taskCacheByProject } = useAppStore.getState();
  const known = projects.map((p) => p.path);
  // The sidebar lists projects it no longer knows after the rest, by path.
  const order = [
    ...known,
    ...Object.keys(terminalsByProject)
      .filter((path) => !known.includes(path))
      .sort(),
  ];
  const ptyIds = Object.values(terminalsByProject).flat();
  const groups =
    useUIStore.getState().sidebarGroupMode === 'tag'
      ? groupByTag(ptyIds, displayStates).map((group) => group.ptyIds)
      : [ptyIds];
  const tasks = groups.flatMap((group) => groupByTask(group, displayStates, taskCacheByProject, order).tasks);
  return tasks.filter((task, i) => tasks.findIndex((t) => t.key === task.key) === i);
}

/**
 * Shows the next or previous of those tasks, around the ends. With no task on
 * screen it starts at the near end of the project's own, then of them all.
 */
export function showAdjacentTask(step: 1 | -1): void {
  const tasks = openTasksInOrder();
  if (tasks.length === 0) return;
  const { selection, activeProjectPath } = useAppStore.getState();
  const terminals = useTerminalStore.getState();
  const front =
    selection.kind === 'terminal'
      ? terminals.displayStates[stackMembers(terminals, selection.stack)[0] ?? '']
      : undefined;
  const at = tasks.findIndex((t) => t.projectPath === front?.projectPath && t.taskId === front?.taskId);
  const own = tasks.filter((t) => t.projectPath === activeProjectPath);
  const next = at >= 0 ? tasks.at((at + step) % tasks.length) : (own.length > 0 ? own : tasks).at(step === 1 ? 0 : -1);
  if (next) void showTask(next.projectPath, next.taskId);
}
