import { useAppStore } from '../../stores/appStore';
import { stackMembers, stackOf, useTerminalStore } from '../../stores/terminalStore';
import { useUIStore } from '../../stores/uiStore';
import { focusTerminal } from '../navigation';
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
  const groups =
    useUIStore.getState().sidebarGroupMode === 'tag'
      ? groupByTag(Object.values(terminalsByProject).flat(), displayStates).map((group) => group.ptyIds)
      : order.map((path) => terminalsByProject[path] ?? []);
  const tasks = groups.flatMap((ptyIds) => groupByTask(ptyIds, displayStates, taskCacheByProject, order).tasks);
  return [...new Map(tasks.reverse().map((task) => [task.key, task])).values()].reverse();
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
  if (!next) return;
  const stack = stackOf({ ptyId: '', projectPath: next.projectPath, taskId: next.taskId });
  void focusTerminal(stackMembers(terminals, stack)[0], { stack });
}
