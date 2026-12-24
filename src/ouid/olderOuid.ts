import type { CardSession, ChatSessionInfo, ChatSnapshot } from '../chat/model';
import type { CardState } from '../types';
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
