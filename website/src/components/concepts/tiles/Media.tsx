import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { TerminalCardView } from '../../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderView, TerminalHeaderName } from '../../../ouijit-ui/components/terminal/TerminalHeaderView';
import { ChatView } from '../../../ouijit-ui/components/chat/ChatView';
import { BranchLabel } from '../../demo/stackParts';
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

/** The app's floating panel: bevelled glass on terminal-bg. */
function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`glass-bevel relative flex flex-col rounded-[14px] border border-bezel-panel overflow-hidden ${className}`}
      style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-panel)' }}
    >
      {children}
    </div>
  );
}

/* ─── Follow: Chat with the work it is following ─────────────────── */

/* The scene plays once as a short story of a morning's work coming back to
   one chat: each task that finishes wakes Chat, which says what changed (one
   with the screenshot it retook), routine approvals fold to a line, and at the
   end a task stops to ask for a command outside its sandbox. It holds there,
   waiting on you. Each beat adds its nodes; ASK_AT is the beat the ask lands. */
const FOLLOWED = [SPAWN, FLAKY, RELEASE, README];
const woke = (id: string, n: number): ChatFixtureNode => ({
  kind: 'wake',
  id,
  notes: [{ kind: 'event', text: `${nameOf(n)} finished its turn` }],
});
const SHOTS = ['/assets/screenshots/kanban.png', '/assets/screenshots/chat.png', '/assets/screenshots/diff.png'];
const STORY: ChatFixtureNode[][] = [
  [ASK_PROMPT, STARTED_ALL, STARTED_SAID],
  [woke('k1', SPAWN), HERO.homeNodes[3]],
  [
    woke('k2', README),
    {
      kind: 'said',
      id: 'r4i',
      text: `**Refresh the README screenshots** is in review. All 9 scenes are retaken; here are the board, a chat and a diff.\n\n![The board](${SHOTS[0]}) ![A chat](${SHOTS[1]}) ![A diff](${SHOTS[2]})`,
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
const ASK_AT = BEATS.length;
const EASE = 'cubic-bezier(0.45, 0, 0.25, 1)';
const DONE_AT: Record<number, number> = { [SPAWN]: 1, [README]: 2, [FLAKY]: 4 };

export function FollowScene() {
  const [beat, setBeat] = useState(0);
  /* Fetch and decode the story's images before the beat that shows them. */
  useEffect(() => {
    for (const src of SHOTS)
      void Object.assign(new Image(), { src })
        .decode?.()
        .catch(() => {});
  }, []);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setBeat(BEATS.length);
    if (beat >= BEATS.length) return;
    const t = window.setTimeout(() => setBeat(beat + 1), BEATS[beat]);
    return () => clearTimeout(t);
  }, [beat]);

  /* What a beat adds grows into place instead of appearing: a new message
     opens from no height, and the ask's row opens from 0fr, so the chat's own
     pinning scrolls everything above it up smoothly, frame by frame. */
  const root = useRef<HTMLDivElement>(null);
  const seen = useRef<WeakSet<Element> | null>(null);
  useLayoutEffect(() => {
    if (!root.current) return;
    const all = [...root.current.querySelectorAll('.chat-scrollable *, [data-waiting-area]')];
    const before = seen.current;
    seen.current = new WeakSet(all);
    if (!before || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const el of all) {
      if (before.has(el) || !el.parentElement || !(before.has(el.parentElement) || el.matches('[data-waiting-area]')))
        continue;
      if (el.matches('[data-waiting-area]')) {
        el.animate(
          [
            { gridTemplateRows: '0fr', opacity: 0 },
            { opacity: 0, offset: 0.35 },
            { gridTemplateRows: '1fr', opacity: 1 },
          ],
          { duration: 950, easing: EASE },
        );
      } else {
        const height = (el as HTMLElement).offsetHeight;
        el.animate(
          [
            { height: '0px', marginTop: '-12px', opacity: 0, overflow: 'hidden' },
            { opacity: 0, offset: 0.4 },
            { height: `${height}px`, marginTop: '0px', opacity: 1, overflow: 'hidden' },
          ],
          { duration: 850, easing: EASE },
        );
      }
    }
  }, [beat]);

  /* When the ask arrives, the task list folds to its count so the ask has the
     floor. The list keeps its own open state, so the fold is its own button,
     pressed once the box has eased down to its folded height. */
  useLayoutEffect(() => {
    if (beat < BEATS.length) return;
    const button = root.current?.querySelector<HTMLButtonElement>(
      '[aria-label="Following"] > button[aria-expanded="true"]',
    );
    const box = button?.parentElement;
    if (!button || !box) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return button.click();
    const folded =
      button.offsetHeight + box.offsetHeight - box.clientHeight + 2 * parseFloat(getComputedStyle(box).paddingTop);
    const fold = box.animate(
      [
        { height: `${box.offsetHeight}px`, overflow: 'hidden' },
        { height: `${folded}px`, overflow: 'hidden' },
      ],
      {
        duration: 950,
        easing: EASE,
        fill: 'forwards',
      },
    );
    /* The caret turns with the fold, from its first frame. It keeps the turn
       after the press, or the button's own transition would replay it. */
    const caret = button.querySelector('.transition-transform');
    const turn = caret?.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(-90deg)' }], {
      duration: 950,
      easing: EASE,
      fill: 'forwards',
    });
    fold.onfinish = () => {
      button.click();
      fold.cancel();
    };
    return () => {
      fold.cancel();
      turn?.cancel();
    };
  }, [beat]);

  const following: FollowedFixture[] = FOLLOWED.map((n) => {
    const done = DONE_AT[n] !== undefined && beat >= DONE_AT[n];
    return {
      kind: 'task',
      key: `t${n}`,
      name: nameOf(n),
      project: PROJECT.name,
      status: done ? 'in_review' : 'in_progress',
      state: done ? 'unread' : 'thinking',
      usage: { used: 41_000, window: 200_000 },
    };
  });

  return (
    <Panel className="ct-follow-panel">
      {/* A real box, so it is its own layer under the card's bevel: the chat's top fade is z-10 and would cover the lit rim. */}
      <div ref={root} className="flex-1 min-h-0 flex flex-col">
        <ChatView
          surface="page"
          nodes={STORY.slice(0, beat + 1).flat()}
          following={following}
          followingOpen
          waiting={
            beat >= ASK_AT
              ? [{ id: 'ask1', asker: nameOf(RELEASE), command: 'npx playwright install chromium', sandboxed: true }]
              : []
          }
          composer={{ usage: { used: 24_000, window: 200_000 } }}
        />
      </div>
      {/* As in the app: the title floats over the chat, which blurs and fades out beneath it.
          After the chat in the DOM and on the bevel's own layer or below, so the lit rim stays on top. */}
      <div className="ct-follow-fade" />
      <div className="ct-follow-title text-text-primary">{CHAT_TITLE}</div>
    </Panel>
  );
}

/* ─── Sandbox: a task's agent, held to its worktree ──────────────── */

export function SandboxScene() {
  return (
    <div style={{ width: 760, height: 620 }}>
      <TerminalCardView isActive>
        <TerminalHeaderView
          status="thinking"
          sandboxed
          isActive
          nameContent={<TerminalHeaderName label={nameOf(FLAKY)} />}
          branchContent={<BranchLabel branch="fix-the-flaky-worktree-cleanup-test-14" />}
        />
        <div className="relative flex-1 min-h-0 flex flex-col">
          <ChatView
            nodes={HERO.tasks[FLAKY].nodes}
            composer={{ usage: { used: 38_000, window: 200_000 }, busy: true }}
          />
        </div>
      </TerminalCardView>
    </div>
  );
}
