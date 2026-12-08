import {
  CHAT_HOOK_LABELS,
  CHAT_SETTING_KEYS,
  isChatHookType,
  parseChatSettings,
  type ChatSettings,
  type TaskSurface,
} from '../chat/preferences';
import { getProjectConfig, projectTaskOpening, useProjectConfig } from '../stores/projectDataStore';
import { useHomeChatStore } from '../stores/homeChatStore';
import type { HookType, MoveHook, TaskWithWorkspace } from '../types';

export async function loadChatSettings(): Promise<ChatSettings> {
  const values = new Map<string, string | undefined>();
  await Promise.all(
    Object.values(CHAT_SETTING_KEYS).map(async (key) => values.set(key, await window.api.globalSettings.get(key))),
  );
  return parseChatSettings((key) => values.get(key));
}

/** `surface` is one chosen for this opening; without it, the project's own setting decides. */
export async function opensAsChat(projectPath: string, surface: TaskSurface | undefined): Promise<boolean> {
  const [{ enabled }, opening] = await Promise.all([loadChatSettings(), projectTaskOpening(projectPath)]);
  return enabled && (surface ?? opening.surface) === 'chat';
}

/**
 * Whose hooks a move runs: what was chosen for it, else what the task opened
 * as, else the project's setting. A start opens the task afresh, so only a
 * choice or the setting decides it.
 */
export async function moveSurface(
  projectPath: string,
  hookType: HookType | null,
  task: Pick<TaskWithWorkspace, 'surface'>,
  chosen: TaskSurface | undefined,
): Promise<TaskSurface> {
  const asked = chosen ?? (hookType === 'start' ? undefined : task.surface);
  return (await opensAsChat(projectPath, asked)) ? 'chat' : 'terminal';
}

/** A chat hook with neither a script nor a message is no hook. */
export async function hookForMove(
  projectPath: string,
  hookType: HookType | null,
  surface: TaskSurface,
): Promise<MoveHook | undefined> {
  if (!hookType) return undefined;
  if (surface === 'chat' && isChatHookType(hookType)) {
    const { script, message } = (await projectTaskOpening(projectPath)).chatHooks[hookType];
    if (!script.trim() && !message.trim()) return undefined;
    return {
      id: `chat-${hookType}`,
      type: hookType,
      name: CHAT_HOOK_LABELS[hookType],
      command: script.trim(),
      message: message.trim(),
    };
  }
  return (await window.api.hooks.get(projectPath))[hookType] ?? undefined;
}

/** As far as what is loaded knows, for a caller that cannot wait: a project not yet loaded opens in a terminal. */
export function tasksOpenAsChat(projectPath: string): boolean {
  return useHomeChatStore.getState().enabled && getProjectConfig(projectPath)?.taskOpening.surface === 'chat';
}

export function useTasksOpenAsChat(projectPath: string): boolean {
  const enabled = useHomeChatStore((s) => s.enabled);
  const surface = useProjectConfig(projectPath)?.taskOpening.surface;
  return enabled && surface === 'chat';
}
