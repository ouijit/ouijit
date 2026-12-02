import { getTrashedTasks } from './db';
import { expired, purgeTask, TRASH_RETENTION_DAYS } from './taskTrash';
import { listTrashedHomeChats, purgeHomeChat } from './chat/homeChat';
import { getLogger } from './logger';
import type { TrashContents } from './trashTypes';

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
    chats: listTrashedHomeChats(),
    retentionDays: TRASH_RETENTION_DAYS,
  };
}

/**
 * Deletes for good what has been in the trash past the retention period, or
 * everything with `all`. A branch with unmerged commits is only deleted with
 * `all`, which the user asks for knowing it.
 */
export async function purgeTrash({ all, now = Date.now() }: { all: boolean; now?: number }): Promise<void> {
  const due = (trashedAt: string) => all || expired(trashedAt, now);
  for (const task of getTrashedTasks().filter((t) => due(t.trashedAt))) {
    try {
      await purgeTask(task.projectPath, task.taskNumber, { deleteBranch: all });
    } catch (error) {
      trashLog.warn('could not purge a trashed task', { taskNumber: task.taskNumber, error: String(error) });
    }
  }
  for (const chat of listTrashedHomeChats().filter((c) => due(c.trashedAt))) {
    try {
      await purgeHomeChat(chat.id);
    } catch (error) {
      trashLog.warn('could not purge a trashed conversation', { id: chat.id, error: String(error) });
    }
  }
}
