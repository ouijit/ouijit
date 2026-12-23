import { getActiveSessions, getPtySpawnContext, getPtyTaskContext, isPtyActive, killPty } from './ptyManager';
import type { ActiveSession } from './types';
import { getTaskByNumber } from './db';
import { getHookStatus } from './hookStatus';
import { chatHost } from './chat/host';
import { stillWorking } from './chat/model';
import type { SandboxSpec } from './sandbox/types';

/**
 * A card's session is its PTY or its chat, under one id. What the CLI and the
 * hook server ask of "the calling terminal" has to hold for either, since an
 * agent in a chat card runs `ouijit` with the chat's id.
 */
export function isSessionLive(id: string): boolean {
  return isPtyActive(id) || chatHost.isLive(id);
}

export interface SessionContext {
  projectPath: string;
  taskId?: number;
  worktreePath?: string;
  sandbox?: SandboxSpec;
}

export function getSessionSpawnContext(id: string): SessionContext | null {
  const pty = getPtySpawnContext(id);
  if (pty) return pty;
  const chat = chatHost.list().find((info) => info.id === id);
  if (!chat) return null;
  return {
    projectPath: chat.projectPath,
    ...(chat.taskId != null && { taskId: chat.taskId }),
    ...(chat.worktreePath && { worktreePath: chat.worktreePath }),
    ...(chat.sandbox && { sandbox: chat.sandbox }),
  };
}

export function getSessionTaskContext(id: string): { projectPath: string; taskId: number } | null {
  if (isPtyActive(id)) return getPtyTaskContext(id);
  const chat = chatHost.context(id);
  return chat && chat.taskId != null ? { projectPath: chat.projectPath, taskId: chat.taskId } : null;
}

export interface SessionListing extends ActiveSession {
  surface: 'terminal' | 'chat';
  agentStatus: 'thinking' | 'ready' | null;
  /** A chat's work still running after its turn, by how many. */
  background?: number;
}

/** Every card's session: live PTYs and running chats. */
export function listSessions(): SessionListing[] {
  const ptys: SessionListing[] = getActiveSessions().map((session) => ({
    ...session,
    surface: 'terminal',
    agentStatus: getHookStatus(session.ptyId)?.status ?? null,
  }));
  const chats: SessionListing[] = chatHost
    .list()
    .filter((info) => !isPtyActive(info.id))
    .map((info) => ({
      ptyId: info.id,
      projectPath: info.projectPath,
      command: '',
      label: info.label ?? '',
      taskId: info.taskId ?? undefined,
      worktreePath: info.worktreePath ?? undefined,
      ...(info.sandbox && { sandbox: info.sandbox }),
      surface: 'chat',
      agentStatus: stillWorking(info)
        ? 'thinking'
        : info.status === 'idle' || info.status === 'awaiting'
          ? 'ready'
          : null,
      ...(info.background?.length && { background: info.background.length }),
    }));
  return [...ptys, ...chats];
}

/** Throws where a session would open on a task deleted since, as one still starting when its project is removed. */
export async function requireTask(projectPath: string | undefined, taskId: number | null | undefined): Promise<void> {
  if (taskId == null || !projectPath) return;
  if (!(await getTaskByNumber(projectPath, taskId))) throw new Error(`Task ${taskId} no longer exists`);
}

/** Resolves once its chats have stopped and written their transcripts. */
export async function endProjectSessions(projectPath: string): Promise<void> {
  for (const session of getActiveSessions()) {
    if (session.projectPath === projectPath) killPty(session.ptyId);
  }
  await chatHost.endProject(projectPath);
}
