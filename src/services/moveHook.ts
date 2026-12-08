import { resumableChat } from '../components/chat/chatActions';
import { projectDefaultSandbox } from '../stores/projectDataStore';
import { hookForMove, moveSurface } from './chatSettings';
import type { TaskSurface } from '../chat/preferences';
import type { ChatAgentId } from '../chat/model';
import type { HookType, MoveHook, SandboxPlacement, TaskWithWorkspace } from '../types';

export type TaskChat = { id: string; agent: ChatAgentId };

/**
 * The hook a move runs, of the surface the task opened as. Reopened with no
 * chat to pick back up, a chat task starts afresh, so runs its start hook.
 */
export async function resolveMove(
  projectPath: string,
  task: TaskWithWorkspace,
  moveType: HookType | null,
  chosen: { surface?: TaskSurface; sandbox?: SandboxPlacement; agent?: ChatAgentId },
): Promise<{
  surface: TaskSurface;
  hookType: HookType | null;
  hook: MoveHook | undefined;
  resumed: TaskChat | null;
  chatSandbox: SandboxPlacement;
}> {
  const surface = await moveSurface(projectPath, moveType, task, chosen.surface);
  const chatSandbox = chosen.sandbox ?? (await projectDefaultSandbox(projectPath));
  const resumed =
    surface === 'chat' && moveType === 'continue'
      ? await continuedChat(projectPath, task.taskNumber, chatSandbox, chosen.agent)
      : null;
  const hookType = moveType === 'continue' && surface === 'chat' && !resumed ? 'start' : moveType;
  return { surface, hookType, hook: await hookForMove(projectPath, hookType, surface), resumed, chatSandbox };
}

/** The chat a reopened task picks back up: its latest where it is reopened, unless another agent was asked for. */
async function continuedChat(
  projectPath: string,
  taskNumber: number,
  sandbox: SandboxPlacement,
  agent: ChatAgentId | undefined,
): Promise<TaskChat | null> {
  const latest = await resumableChat(projectPath, taskNumber, sandbox);
  return latest && (!agent || latest.agent === agent) ? latest : null;
}
