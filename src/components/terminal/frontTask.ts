import { useAppStore } from '../../stores/appStore';
import { useCanvasStore } from '../../stores/canvasStore';
import { useProjectFlags } from '../../stores/experimentalStore';
import { useProjectTask } from '../../stores/projectDataStore';
import { useProjectStore } from '../../stores/projectStore';
import { stackMembers, useTerminalStore } from '../../stores/terminalStore';
import { openShell, openTaskSessionInView } from '../navigation';
import type { TaskWithWorkspace } from '../../types';

export interface FrontTask {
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
    onCanvas && activeProject ? s.canvasByProject[activeProject]?.nodes.find((n) => n.selected)?.id : undefined,
  );
  const inFront = useTerminalStore((s) => (stack === null ? undefined : stackMembers(s, stack)[0]));
  const ptyId = onCanvas ? selectedNode : inFront;
  const projectPath = useTerminalStore((s) => (ptyId ? s.displayStates[ptyId]?.projectPath : undefined)) ?? '';
  const taskNumber = useTerminalStore((s) => (ptyId ? s.displayStates[ptyId]?.taskId : undefined)) ?? null;
  const task = useProjectTask(projectPath, taskNumber);
  return task?.branch ? { projectPath, task } : null;
}

/** Opens a terminal in the front card's task, else in the project on screen, else at home. */
export function useOpenTerminal(): () => void {
  const front = useFrontTask();
  const projectPath = useAppStore((s) => s.activeProjectPath);
  return () => {
    if (front) void openTaskSessionInView(front.projectPath, front.task, 'terminal');
    else if (projectPath) void openShell(projectPath);
    else void window.api.homePath().then((home) => openShell(home));
  };
}
