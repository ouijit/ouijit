import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChatView } from '../../../ouijit-ui/components/chat/ChatView';
import type { ChatFixtureNode, FollowedFixture } from '../../../ouijit-ui/components/chat/types';
import {
  HERO,
  ASK_PROMPT,
  STARTED_ALL,
  STARTED_SAID,
  CHAT_TITLE,
  SPAWN,
  FLAKY,
  RELEASE,
  README,
  PROJECT,
  nameOf,
} from '../../demo/heroStories';
import { FloatingPanel } from '../../demo/MockPanels';

/* ─── Follow: Chat with the work it is following ─────────────────── */

/* The scene plays once as a short story of a morning's work coming back to
   one chat: each task that finishes wakes Chat, which says what changed (one
   with the screenshot it retook) and routine approvals fold to a line. The
   tasks still working show the agents they have running in the background.
   Each beat adds its nodes. */
const FOLLOWED = [SPAWN, FLAKY, RELEASE, README];
const woke = (id: string, n: number): ChatFixtureNode => ({
  kind: 'wake',
  id,
  notes: [{ kind: 'event', text: `${nameOf(n)} finished its turn` }],
});
const story = (shots: string[]): ChatFixtureNode[][] => [
  [ASK_PROMPT, STARTED_ALL, STARTED_SAID],
  [woke('k1', SPAWN), HERO.homeNodes[3]],
  [
    woke('k2', README),
    {
      kind: 'said',
      id: 'r4i',
      text: `**Refresh the README screenshots** is in review. All 9 scenes are retaken; here are the board, a chat and a diff.\n\n![The board](${shots[0]}) ![A chat](${shots[1]}) ![A diff](${shots[2]})`,
    },
  ],
  [
    {
      kind: 'approvals',
      id: 'ap1',
      summary: 'Approved 6 routine requests from 3 tasks',
    },
  ],
  [woke('k3', FLAKY), HERO.homeNodes[4]],
];
const BEATS = [1600, 2600, 3000, 1900, 2600];
/* Agents each task has running in the background while it works. */
const BACKGROUND: Record<number, number> = { [SPAWN]: 2, [FLAKY]: 3, [RELEASE]: 5 };
const EASE = 'cubic-bezier(0.45, 0, 0.25, 1)';
const DONE_AT: Record<number, number> = { [SPAWN]: 1, [README]: 2, [FLAKY]: 4 };

/** `shots` are the board, a chat and a diff, as thumbnail URLs. */
/**
 * What a step adds to a chat grows into place instead of appearing: a new
 * message opens from no height, so the chat's own pinning scrolls everything
 * above it up smoothly, frame by frame. Returns the ref for the chat's box.
 */
export function useGrowIn(step: unknown, duration = 850, easing = EASE) {
  const root = useRef<HTMLDivElement>(null);
  const seen = useRef<WeakSet<Element> | null>(null);
  useLayoutEffect(() => {
    if (!root.current) return;
    const all = [...root.current.querySelectorAll('.chat-scrollable *')];
    const before = seen.current;
    seen.current = new WeakSet(all);
    if (!before || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const fresh = all.filter(
      (el) => !before.has(el) && el.parentElement && before.has(el.parentElement),
    ) as HTMLElement[];
    const heights = fresh.map((el) => el.offsetHeight);
    fresh.forEach((el, i) =>
      el.animate(
        [
          { height: '0px', marginTop: '-12px', opacity: 0, overflow: 'hidden' },
          { opacity: 0, offset: 0.4 },
          { height: `${heights[i]}px`, marginTop: '0px', opacity: 1, overflow: 'hidden' },
        ],
        { duration, easing },
      ),
    );
  }, [step, duration, easing]);
  return root;
}

export function FollowScene({ shots }: { shots: string[] }) {
  const [beat, setBeat] = useState(0);
  const beats = useMemo(() => story(shots), [shots]);
  /* Fetch and decode the story's images before the beat that shows them. */
  useEffect(() => {
    for (const src of shots)
      void Object.assign(new Image(), { src })
        .decode?.()
        .catch(() => {});
  }, [shots]);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setBeat(BEATS.length);
    if (beat >= BEATS.length) return;
    const t = window.setTimeout(() => setBeat(beat + 1), BEATS[beat]);
    return () => clearTimeout(t);
  }, [beat]);

  const root = useGrowIn(beat);

  const following: FollowedFixture[] = FOLLOWED.map((n) => {
    const done = DONE_AT[n] !== undefined && beat >= DONE_AT[n];
    return {
      kind: 'task',
      key: `t${n}`,
      name: nameOf(n),
      project: PROJECT.name,
      status: done ? 'in_review' : 'in_progress',
      state: done ? 'unread' : 'thinking',
      ...(!done && BACKGROUND[n] ? { background: BACKGROUND[n], backgroundTurn: true } : {}),
      usage: { used: 41_000, window: 200_000 },
    };
  });

  return (
    <FloatingPanel className="flex flex-col ct-follow-panel">
      {/* A real box, so it is its own layer under the card's bevel: the chat's top fade is z-10 and would cover the lit rim. */}
      <div ref={root} className="flex-1 min-h-0 flex flex-col">
        <ChatView
          surface="page"
          nodes={beats.slice(0, beat + 1).flat()}
          following={following}
          followingOpen
          composer={{ usage: { used: 24_000, window: 200_000 } }}
        />
      </div>
      {/* As in the app: the title floats over the chat, which blurs and fades out beneath it.
          After the chat in the DOM and on the bevel's own layer or below, so the lit rim stays on top. */}
      <div className="ct-follow-fade" />
      <div className="ct-follow-title text-text-primary">{CHAT_TITLE}</div>
    </FloatingPanel>
  );
}
