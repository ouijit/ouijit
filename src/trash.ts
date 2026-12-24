import { getChatRepo, getTrashedTasks } from './db';
import { expired, purgeTask, TRASH_RETENTION_DAYS } from './taskTrash';
import { purgeHomeChat } from './chat/homeChat';
import { chatHost, isProjectChat } from './chat/host';
import { UNTITLED_CHAT } from './chat/preferences';
import { getLogger } from './logger';
import { isProtected } from './protectedPaths';
import type { ChatSessionInfo } from './chat/model';
import type { TrashContents, TrashedChatSummary } from './trashTypes';

const trashLog = getLogger().scope('trash');

export function listTrash(): TrashContents {
  return {
    tasks: getTrashedTasks().map((task) => ({
      projectPath: task.projectPath,
      taskNumber: task.taskNumber,
      name: task.name,
      ...(task.branch && { branch: task.branch }),
      trashedAt: task.trashedAt,
    })),
    chats: trashedChats(),
    retentionDays: TRASH_RETENTION_DAYS,
  };
}

/** A project's chat goes by what was first asked in it, as its project lists it, unless it was named. */
function trashedChats(): TrashedChatSummary[] {
  return getChatRepo()
    .listTrashed()
    .map((row) => {
      const label = (JSON.parse(row.info) as ChatSessionInfo).label;
      const named = label && label !== UNTITLED_CHAT ? label : null;
      const project = isProjectChat(row);
      return {
        id: row.id,
        title: named ?? (project ? chatHost.firstAsked(row.id) : null) ?? UNTITLED_CHAT,
        trashedAt: row.trashed_at!,
        messages: getChatRepo().messageCount(row.id),
        ...(project && { projectPath: row.project_path }),
      };
    });
}

export async function purgeChat(id: string): Promise<void> {
  const row = getChatRepo().get(id);
  if (isProjectChat(row) && row.trashed_at) await chatHost.discard(id);
  else await purgeHomeChat(id);
}

/**
 * Deletes for good what has been in the trash past the retention period, or
 * everything with `all`. A branch with unmerged commits is only deleted with
 * `all`, which the user asks for knowing it. Without `all` it runs unasked,
 * so it leaves alone a project in a folder macOS guards.
 */
export async function purgeTrash({ all, now = Date.now() }: { all: boolean; now?: number }): Promise<void> {
  const due = (trashedAt: string) => all || expired(trashedAt, now);
  const tasks = getTrashedTasks().filter((t) => due(t.trashedAt) && (all || !isProtected(t.projectPath)));
  for (const task of tasks) {
    try {
      await purgeTask(task.projectPath, task.taskNumber, { deleteBranch: all });
    } catch (error) {
      trashLog.warn('could not purge a trashed task', { taskNumber: task.taskNumber, error: String(error) });
    }
  }
  for (const chat of trashedChats().filter((c) => due(c.trashedAt))) {
    try {
      await purgeChat(chat.id);
    } catch (error) {
      trashLog.warn('could not purge a trashed conversation', { id: chat.id, error: String(error) });
    }
  }
}
