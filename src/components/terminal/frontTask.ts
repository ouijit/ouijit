import { useAppStore } from '../../stores/appStore';
import { selectedNodeId, useCanvasStore } from '../../stores/canvasStore';
import { useProjectFlags } from '../../stores/experimentalStore';
import { useProjectTask } from '../../stores/projectDataStore';
import { useProjectStore } from '../../stores/projectStore';
import { stackMembers, useTerminalStore } from '../../stores/terminalStore';
import { openShell, openTaskSessionInView } from '../navigation';
import type { TaskWithWorkspace } from '../../types';

interface FrontTask {
  projectPath: string;
  task: TaskWithWorkspace;
}

export function useOnCanvas(): boolean {
  const showsTerminal = useAppStore((s) => s.selection.kind === 'terminal');
  const projectPath = useAppStore((s) => s.activeProjectPath);
  const { canvas } = useProjectFlags(projectPath);
  const terminalLayout = useProjectStore((s) => s.terminalLayout);
  return showsTerminal && projectPath !== null && canvas && terminalLayout === 'canvas';
}

/** The task of the card in front, or selected on the canvas, once it has a worktree to open things in. */
export function useFrontTask(): FrontTask | null {
  const stack = useAppStore((s) => (s.selection.kind === 'terminal' ? s.selection.stack : null));
  const activeProject = useAppStore((s) => s.activeProjectPath);
  const onCanvas = useOnCanvas();
  const selectedNode = useCanvasStore((s) =>
    onCanvas && activeProject ? selectedNodeId(s, activeProject) : undefined,
  );
  const inFront = useTerminalStore((s) => (stack === null ? undefined : stackMembers(s, stack)[0]));
  const ptyId = onCanvas ? selectedNode : inFront;
  const projectPath = useTerminalStore((s) => (ptyId ? s.displayStates[ptyId]?.projectPath : undefined)) ?? '';
  const taskNumber = useTerminalStore((s) => (ptyId ? s.displayStates[ptyId]?.taskId : undefined)) ?? null;
  const task = useProjectTask(projectPath, taskNumber);
  return task?.branch ? { projectPath, task } : null;
}

export function openTerminalIn(front: FrontTask | null): void {
  const projectPath = useAppStore.getState().activeProjectPath;
  if (front) void openTaskSessionInView(front.projectPath, front.task, 'terminal');
  else if (projectPath) void openShell(projectPath);
  else void window.api.homePath().then((home) => openShell(home));
}
