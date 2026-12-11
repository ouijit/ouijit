import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { ChatComposer } from './ChatComposer';
import { ChatTurns } from './ChatTurns';
import { ManagedTasks } from './ManagedTasks';
import { WaitingArea } from './Waiting';
import type { ChatFixtureNode, ComposerFixture, FollowedFixture, WaitingFixture } from './types';

const TOP_FADE = `linear-gradient(to bottom, ${[
  [100, 0],
  [74, 20],
  [45, 40],
  [22, 60],
  [7, 80],
  [0, 100],
]
  .map(([alpha, at]) => `color-mix(in srgb, var(--color-background) ${alpha}%, transparent) ${at}%`)
  .join(', ')})`;

/**
 * A conversation: its transcript, then what it follows, what waits on the
 * user and the composer. `page` sits on the window's background, as Chat's
 * own page does; `card` is the surface inside a task's terminal card.
 */
export function ChatView({
  nodes,
  surface = 'card',
  following = [],
  followingOpen,
  onFollowedOpen,
  waiting = [],
  waitingIndex,
  onWaitingStep,
  onWaitingAnswer,
  composer,
  status,
}: {
  nodes: ChatFixtureNode[];
  surface?: 'card' | 'page';
  following?: FollowedFixture[];
  followingOpen?: boolean;
  onFollowedOpen?: (item: FollowedFixture) => void;
  waiting?: WaitingFixture[];
  waitingIndex?: number;
  onWaitingStep?: (index: number) => void;
  onWaitingAnswer?: (item: WaitingFixture, action: string) => void;
  composer?: ComposerFixture;
  /** Under the transcript, as "Claude Code is ready." */
  status?: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // A scene reveals its transcript over time, streaming text and growing the
  // waiting area; the newest of it stays in view unless the reader scrolled up.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [nodes]);
  useEffect(() => {
    const element = scroller.current;
    if (!element || !content.current) return;
    const follow = () => {
      if (pinned.current) element.scrollTop = element.scrollHeight;
    };
    const onScroll = () => {
      pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
    };
    const observer = new ResizeObserver(follow);
    observer.observe(content.current);
    observer.observe(element);
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', onScroll);
    };
  }, []);
  return (
    <div
      className="flex-1 min-h-0 min-w-0 flex flex-col"
      style={{ background: surface === 'page' ? 'var(--color-background)' : 'var(--color-terminal-bg)' }}
    >
      {surface === 'page' && (
        <div className="pointer-events-none h-4 shrink-0 -mb-4 relative z-10" style={{ background: TOP_FADE }} />
      )}
      <div
        ref={scroller}
        className="chat-scrollable flex-1 min-h-0 overflow-y-auto overflow-x-hidden [overflow-anchor:none]">
        <div ref={content} className="mx-auto max-w-[52rem] min-w-0 px-6 pt-14 pb-12 flex flex-col gap-3">
          <ChatTurns nodes={nodes} />
          {status}
        </div>
      </div>
      {surface === 'page' && (
        <div
          className="pointer-events-none h-6 shrink-0 -mt-6 relative z-10"
          style={{ background: 'linear-gradient(to top, var(--color-background), transparent)' }}
        />
      )}
      <div className="relative mx-auto w-full max-w-[52rem]">
        <ManagedTasks items={following} open={followingOpen} onOpen={onFollowedOpen} />
        <WaitingArea items={waiting} index={waitingIndex} onStep={onWaitingStep} onAnswer={onWaitingAnswer} />
        <ChatComposer {...composer} />
      </div>
    </div>
  );
}
