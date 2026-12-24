import { emptyTaskChat, resumableChat } from '../components/chat/chatActions';
import { projectDefaultSandbox } from '../stores/projectDataStore';
import { hookForMove, moveSurface } from './chatSettings';
import { hookSandbox } from './hookRun';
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
}> {
  const surface = await moveSurface(projectPath, moveType, task, chosen.surface);
  const hook = await hookForMove(projectPath, moveType, surface);
  if (surface !== 'chat' || (moveType !== 'continue' && moveType !== 'start')) {
    return { surface, hookType: moveType, hook, resumed: null };
  }
  const projectDefault = await projectDefaultSandbox(projectPath);
  const sandbox = hookSandbox(chosen.sandbox, hook, projectDefault);
  if (moveType === 'start') {
    return {
      surface,
      hookType: moveType,
      hook,
      resumed: await emptyChat(projectPath, task.taskNumber, sandbox, chosen.agent),
    };
  }
  const resumed = await continuedChat(projectPath, task.taskNumber, sandbox, chosen.agent);
  if (resumed) return { surface, hookType: moveType, hook, resumed };
  // The new chat starts where the task was reopened, or the next reopening would not find it either.
  const start = await hookForMove(projectPath, 'start', surface);
  const startHook = start && { ...start, sandbox: hook?.sandbox ?? projectDefault };
  return {
    surface,
    hookType: 'start',
    hook: startHook,
    resumed: await emptyChat(
      projectPath,
      task.taskNumber,
      hookSandbox(chosen.sandbox, startHook, projectDefault),
      chosen.agent,
    ),
  };
}

/** A task never gets a second chat by starting: one with nothing sent to it yet takes the start hook instead. */
async function emptyChat(
  projectPath: string,
  taskNumber: number,
  sandbox: SandboxPlacement,
  agent: ChatAgentId | undefined,
): Promise<TaskChat | null> {
  const empty = await emptyTaskChat(projectPath, taskNumber, sandbox);
  return empty && (!agent || empty.agent === agent) ? empty : null;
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
