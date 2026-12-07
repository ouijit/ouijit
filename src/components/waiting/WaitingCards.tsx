import { useEffect, useState } from 'react';
import { useWaitingStore, type Waiting } from '../../stores/waitingStore';
import { useIsHomeChat } from '../../stores/homeChatStore';
import { useRevealGate } from '../chat/ChatTurns';
import { DecisionCard } from '../chat/ChatRequest';
import { ReviewDialog, useAsker } from './WaitingDialog';
import { useWaitingAt } from './placement';
import { askHeadline, moveTitle, needsReview, useTaskName, useWaitingNote, waitingActions } from './waitingCopy';

/** How many things a chat is waiting on the user for. */
export function useWaitingCount(id: string): number {
  return useWaitingAt(id).length;
}

function Command({ text }: { text: string }) {
  return (
    <pre className="m-0 px-2.5 py-2 rounded-[8px] bg-ink/[0.05] font-mono text-[12px] leading-[18px] text-text-primary whitespace-pre-wrap break-all">
      {text}
    </pre>
  );
}

function WaitingCard({ item, at }: { item: Waiting; at: string }) {
  const asker = useAsker(item.from);
  const ownHome = useIsHomeChat(item.from) && item.from === at;
  const taskName = useTaskName(item);
  const { note, risks } = useWaitingNote(item);
  const [reviewing, setReviewing] = useState(false);
  const review = needsReview(item);
  const actions = waitingActions(item).filter((action) => !review || action.key === 'decline');
  const title =
    item.kind === 'move' ? moveTitle(item, taskName) : `${ownHome ? 'Chat' : asker.name} ${askHeadline(item.ask)}`;
  return (
    <DecisionCard
      data-chat-decision
      title={title}
      actions={
        <>
          {actions.map((action, index) => (
            <button
              key={action.key}
              type="button"
              className={
                !review && index === actions.length - 1 ? 'btn-primary btn-compact' : 'btn-secondary btn-compact'
              }
              onClick={action.act}
            >
              {action.label}
            </button>
          ))}
          {review && (
            <button type="button" className="btn-primary btn-compact" onClick={() => setReviewing(true)}>
              Review script
            </button>
          )}
        </>
      }
    >
      <Command text={item.kind === 'ask' ? (item.ask.url ?? item.ask.command) : item.command} />
      {item.kind === 'ask' && item.ask.message && <div className="text-text-secondary">{item.ask.message}</div>}
      {(note || risks.length > 0) && (
        <div className="text-[12px] text-text-tertiary">
          {note}
          {risks.length > 0 && <span className="text-error"> {risks.join('. ')}.</span>}
        </div>
      )}
      {reviewing && <ReviewDialog item={item} onClose={() => setReviewing(false)} />}
    </DecisionCard>
  );
}

/** What a chat is waiting on the user for, its own and the work it follows, as cards at the end of its transcript. */
export function WaitingCards({ at }: { at: string }) {
  useEffect(() => useWaitingStore.getState().cardMounted(at), [at]);
  const items = useWaitingAt(at);
  const visible = useRevealGate(items.map((item) => `q${item.id}`));
  const cards = items
    .filter((item) => visible.has(`q${item.id}`))
    .map((item) => <WaitingCard key={item.id} item={item} at={at} />);
  if (cards.length === 0) return null;
  return <div className="chat-said-in flex flex-col gap-3 pt-1">{cards}</div>;
}
