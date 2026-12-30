import type { CardSession, ChatSessionInfo, ChatSnapshot } from '../chat/model';
import { inScope, type EndedScope, type SessionsEnded } from '../endedScope';
import type { ActiveSession, CardState } from '../types';
import type { Hello } from './wire';

type Call = (channel: string, args: unknown[]) => Promise<unknown>;

/** `chat:list-cards` from an ouid that predates it, put together from the calls it has. */
export async function cardSessionsOfOlder(call: Call): Promise<CardSession[]> {
  const live = (await call('chat:list-live', [])) as ChatSessionInfo[];
  const cards = (await call('card:states', [])) as Record<string, CardState>;
  const running = new Set(live.map((info) => info.id));
  const stopped = await Promise.all(
    Object.entries(cards)
      .filter(([id, card]) => card.chat && !running.has(id))
      .map(([id]) => (call('chat:snapshot', [id]) as Promise<ChatSnapshot | null>).catch(() => null)),
  );
  return [
    ...live.filter((info) => info.role === 'card').map((info) => ({ info, live: true })),
    ...stopped.flatMap((snapshot) => (snapshot ? [{ info: snapshot.info, live: false }] : [])),
  ];
}

/**
 * Answers for channels this app calls that an older ouid lacks. Right after an
 * update the app talks to the ouid it replaces until that one's chats finish.
 */
export function standInsFor(hello: Hello, call: Call): Record<string, () => Promise<unknown>> {
  const standIns: Record<string, () => Promise<unknown>> = {};
  if (!hello.invoke.includes('chat:list-cards')) standIns['chat:list-cards'] = () => cardSessionsOfOlder(call);
  if (!hello.invoke.includes('orchestration:watch')) {
    standIns['orchestration:watch'] = async () => null;
    standIns['orchestration:renew'] = async () => false;
    standIns['orchestration:unwatch'] = async () => undefined;
    standIns['orchestration:task-git'] = async () => null;
  }
  return standIns;
}

/** What a call ends, and what goes on, where the ouid it is made to ends sessions itself. */
function endedBy(channel: string, args: unknown[]): SessionsEnded | null {
  const [first, second, third, fourth, fifth] = args;
  const task = { projectPath: first as string, taskNumber: second as number };
  switch (channel) {
    case 'sessions:end':
      return { scope: { sessionId: first as string }, kept: [] };
    case 'sessions:end-task':
      return { scope: task, kept: third as string[] };
    case 'task:set-status':
      return third === 'done' ? { scope: task, kept: (fourth as string[]) ?? [] } : null;
    case 'task:reorder':
      return third === 'done' ? { scope: task, kept: (fifth as string[]) ?? [] } : null;
    case 'task:trash':
      return { scope: task, kept: [] };
    case 'remove-project':
      return { scope: { projectPath: first as string }, kept: [] };
    default:
      return null;
  }
}

/** Channels an ouid may lack that `callEndingOlder` answers. */
export const ENDING_CHANNELS = ['sessions:end', 'sessions:end-task'];

export interface OlderOuid {
  hello: Hello;
  call: Call;
  send: (channel: string, args: unknown[]) => void;
  push: (channel: 'sessions:ended', args: [SessionsEnded]) => void;
}

/**
 * A call to an ouid from before `sessions:end`, which left it to the window to
 * end what ran on work that went away. Undefined where the call is as it was.
 */
export function callEndingOlder({ hello, call, send, push }: OlderOuid, channel: string, args: unknown[]) {
  const ended = hello.invoke.includes('sessions:end') ? null : endedBy(channel, args);
  if (!ended) return undefined;
  return (async () => {
    if (channel === 'task:reorder') {
      const before = (await call('task:get-by-number', args.slice(0, 2))) as { status: string } | null;
      if (before?.status === 'done') return call(channel, args);
    }
    const ending = (id: string, at: EndedScope) => !ended.kept.includes(id) && inScope(ended.scope, id, at);
    const at = (projectPath: string, taskId?: number | null): EndedScope => ({
      projectPath,
      ...(taskId != null && { taskNumber: taskId }),
    });
    const ptys = (await call('pty:get-active-sessions', [])) as ActiveSession[];
    const chats = (await call('chat:list-live', [])) as ChatSessionInfo[];
    const answer = channel.startsWith('sessions:') ? undefined : await call(channel, args);
    if ((answer as { success?: boolean } | undefined)?.success === false) return answer;
    const terminals = ptys.filter((s) => ending(s.ptyId, at(s.projectPath, s.taskId))).map((s) => s.ptyId);
    const ids = chats.filter((c) => ending(c.id, at(c.projectPath, c.taskId))).map((c) => c.id);
    const beside = ptys.filter((s) => s.parentPtyId && [...terminals, ...ids].includes(s.parentPtyId));
    for (const id of new Set([...terminals, ...beside.map((s) => s.ptyId)])) send('pty:kill', [id]);
    push('sessions:ended', [ended]);
    await Promise.all(ids.map((id) => call('chat:stop', [id])));
    return answer;
  })();
}
