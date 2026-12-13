import { useEffect, useState } from 'react';
import { useWaitingStore, type Waiting } from '../../stores/waitingStore';
import { Icon } from '../terminal/Icon';
import { WaitingCard } from './AskView';
import { useWaitingAt } from './placement';

const FADE_MS = 150;

/** How many things a chat is waiting on the user for. */
export function useWaitingCount(id: string): number {
  return useWaitingAt(id).length;
}

/** "2 of 3", with the arrows that step between them. */
export function Stepper({ at, count, onStep }: { at: number; count: number; onStep: (index: number) => void }) {
  return (
    <span className="flex items-center gap-0.5 text-[12px] text-text-tertiary tabular-nums">
      <button
        type="button"
        className={stepButton}
        aria-label="Previous"
        disabled={at === 0}
        onClick={() => onStep(at - 1)}
      >
        <Icon name="caret-left" className="w-3 h-3" />
      </button>
      <span>
        {at + 1} of {count}
      </span>
      <button
        type="button"
        className={stepButton}
        aria-label="Next"
        disabled={at === count - 1}
        onClick={() => onStep(at + 1)}
      >
        <Icon name="caret-right" className="w-3 h-3" />
      </button>
    </span>
  );
}

const stepButton =
  'flex items-center justify-center w-5 h-5 rounded-full text-text-tertiary enabled:hover:text-text-primary enabled:hover:bg-ink/[0.06] disabled:opacity-40 transition-colors duration-100';

/**
 * What a chat is waiting on the user for, its own asks and those of the work it
 * follows, one card at a time between its transcript and its composer.
 */
export function WaitingArea({ at }: { at: string }) {
  useEffect(() => useWaitingStore.getState().cardMounted(at), [at]);
  const items = useWaitingAt(at);
  // Answered, a card goes at once; the main process says so a round trip later.
  const [answered, setAnswered] = useState<ReadonlySet<number>>(() => new Set());
  const [leaving, setLeaving] = useState<Waiting | null>(null);
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLeaving(null), FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  const open = items.filter((item) => !answered.has(item.id));
  const shown = Math.max(0, Math.min(index, open.length - 1));
  const item = leaving ?? open[shown];
  if (!item) return null;
  const answer = () => {
    setAnswered((ids) => new Set(ids).add(item.id));
    setLeaving(item);
  };
  const stepper = !leaving && open.length > 1 && <Stepper at={shown} count={open.length} onStep={setIndex} />;
  // The last card closes the gap it leaves as it fades, rather than dropping the transcript at once.
  const closing = leaving && open.length === 0;
  return (
    <div
      data-waiting-area
      className={`grid transition-[grid-template-rows,opacity] duration-150 ${closing ? 'grid-rows-[0fr]' : 'grid-rows-[1fr]'} ${leaving ? 'opacity-0 pointer-events-none' : ''}`}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="mx-4 mb-1.5 max-h-[50vh] overflow-y-auto">
          <WaitingCard key={item.id} item={item} at={at} onAnswer={answer} stepper={stepper} />
        </div>
      </div>
    </div>
  );
}
