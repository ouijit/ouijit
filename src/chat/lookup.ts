import { getTaskByNumber, type TaskMetadata } from '../db';
import { getFromMachine } from '../ouid/machines';
import { chatHost } from './host';
import type { ChatSessionInfo } from './model';

/** A task here or on another machine; throws when its machine is not connected. */
export async function findTask(projectPath: string, taskNumber: number): Promise<TaskMetadata | null> {
  const remote = await getFromMachine([projectPath], ['tasks', String(taskNumber)], [['project', projectPath]]);
  return remote === undefined ? getTaskByNumber(projectPath, taskNumber) : (remote as TaskMetadata | null);
}

/** A chat here or on another machine; throws when its machine is not connected. */
export async function findChat(id: string): Promise<ChatSessionInfo | null> {
  const remote = (await getFromMachine([id], ['chats', id])) as { info: ChatSessionInfo } | null | undefined;
  return remote === undefined ? (chatHost.snapshot(id)?.info ?? null) : (remote?.info ?? null);
}
