import { get, projectQuery } from './api';

const START_WAIT_MS = 90_000;
/** A task's chat opens in the window after the start returns, once its worktree is made. */
const OPEN_WAIT_MS = 30_000;

const pause = () => new Promise((resolve) => setTimeout(resolve, 500));

/**
 * Why a chat opened with `--model` did not start, once it has started or not:
 * an agent without that model fails its start, naming the ones it has.
 */
export async function startRefusal(sessionId: string): Promise<string | null> {
  const until = Date.now() + START_WAIT_MS;
  while (Date.now() < until) {
    const chat = await get<{ info?: { status?: string; statusDetail?: string } }>(`/api/chats/${sessionId}`).catch(
      () => null,
    );
    const status = chat?.info?.status;
    if (status && status !== 'starting') {
      return status === 'error' ? (chat.info?.statusDetail ?? 'The chat did not start') : null;
    }
    await pause();
  }
  return null;
}

/** The chat a task's start opened, or null where none opened in time, as where its start hook waits on the user. */
export async function taskChat(project: string, taskNumber: number): Promise<string | null> {
  const until = Date.now() + OPEN_WAIT_MS;
  while (Date.now() < until) {
    const task = await get<{ sessions?: { sessionId: string; kind: string }[] }>(
      `/api/tasks/${taskNumber}${projectQuery(project)}`,
    ).catch(() => null);
    const chat = task?.sessions?.find((session) => session.kind === 'chat');
    if (chat) return chat.sessionId;
    await pause();
  }
  return null;
}
