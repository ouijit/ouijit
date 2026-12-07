import { useEffect } from 'react';
import { useWaitingStore } from '../../stores/waitingStore';
import { useRevealGate } from '../chat/ChatTurns';
import { AskView } from './AskView';
import { useFollowedRuns, useWaitingAt } from './placement';

/** How many things a chat is waiting on the user for. */
export function useWaitingCount(id: string): number {
  return useWaitingAt(id).length;
}

/**
 * What a chat is waiting on the user for, and the asks running for the work it
 * follows, as cards at the end of its transcript. Its own asks are lines in the
 * transcript itself.
 */
export function WaitingCards({ at }: { at: string }) {
  useEffect(() => useWaitingStore.getState().cardMounted(at), [at]);
  const items = useWaitingAt(at).filter((item) => item.kind !== 'ask' || item.from !== at);
  const runs = useFollowedRuns(at);
  const keys = [...items.map((item) => `q${item.id}`), ...runs.map(({ run }) => `r${run.askId}`)];
  const visible = useRevealGate(keys);
  const cards = [
    ...items
      .filter((item) => visible.has(`q${item.id}`))
      .map((item) => <AskView key={`q${item.id}`} shown={{ kind: 'waiting', item }} at={at} />),
    ...runs
      .filter(({ run }) => visible.has(`r${run.askId}`))
      .map(({ from, run }) => <AskView key={`r${run.askId}`} shown={{ kind: 'run', from, run }} at={at} />),
  ];
  if (cards.length === 0) return null;
  return <div className="chat-said-in flex flex-col gap-3 pt-1">{cards}</div>;
}
