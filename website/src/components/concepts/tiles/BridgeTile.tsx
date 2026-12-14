import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { ChatTurns } from '../../../ouijit-ui/components/chat/ChatTurns';
import { ManagedTasks } from '../../../ouijit-ui/components/chat/ManagedTasks';
import type { ChatFixtureNode, FollowedFixture } from '../../../ouijit-ui/components/chat/types';
import {
  FloatingPanel,
  MockTabbedPanel,
  PlanBody,
  PreviewBody,
  ShellBody,
  type PanelTabFixture,
} from '../../demo/MockPanels';
import { CHAT_TITLE, PLAN, PREVIEW, PROJECT, HERO_NUMBERS, nameOf } from '../../demo/heroStories';

/**
 * An agent in Ouijit knows the app. Three asks, each reaching further than the
 * last: one thing opened for you, another agent steered, then a standing order
 * that keeps a whole board moving. Each row is what you say, what the agent
 * runs, and the piece of the app that answers.
 */
interface Phrase {
  say: string;
  runs: string[];
  does: ReactNode;
}

/** A piece of the app's window: its surface, bevel and shadow, cut to the part that answers. */
function Piece({ children, height, className = '' }: { children: ReactNode; height?: number; className?: string }) {
  return (
    <FloatingPanel style={{ height }}>
      <div className={`relative ${height ? 'h-full' : ''} ${className}`}>{children}</div>
    </FloatingPanel>
  );
}

const PLAN_TAB: PanelTabFixture = {
  key: 'plan',
  icon: 'file-text',
  title: PLAN.filename,
  body: <PlanBody fixture={PLAN} />,
};
const PAGE_TAB: PanelTabFixture = {
  key: 'page',
  icon: 'globe-simple',
  favicon: PREVIEW.favicon,
  title: PREVIEW.title,
  body: (
    <PreviewBody
      fixture={{
        url: 'localhost:4321/1.12',
        title: PREVIEW.title,
        page: (
          <iframe
            title={PREVIEW.title}
            src={PREVIEW.frame}
            tabIndex={-1}
            loading="lazy"
            className="absolute top-0 left-0 border-0 origin-top-left"
            style={{ width: '200%', height: '200%', transform: 'scale(0.5)' }}
          />
        ),
      }}
    />
  ),
};
/* ─── The standing order: a loop that never finishes ──────────────── */

const PASSED = ` ✓ src/__tests__/taskLifecycle.test.ts (38)
 ✓ src/__tests__/cli/commands.test.ts (91)
 …
 Test Files  46 passed (46)
      Tests  412 passed (412)
   Duration  38.21s`;
const FAILED = ` ✓ src/__tests__/taskLifecycle.test.ts (38)
 ❯ src/__tests__/integration/worktreeLifecycle.test.ts (12 | 2 failed)
 …
 Test Files  1 failed | 45 passed (46)
      Tests  2 failed | 410 passed (412)
   Duration  41.07s`;
const RUNNING = `$ npm test

 RUN  v3.2.4
`;

/* What the backlog holds after the four tasks already at work; it comes round again, so the loop has no end. */
const BACKLOG = [
  'Keep folded hunks folded between visits',
  'Render images in markdown panels',
  'Pass codex subcommands through the wrapper',
  'Support OSC 8 links in terminals',
  'Fix NaN mouse reports from Ouijit links',
  'Bump the bundled nono',
];
const FIRST_NEW = Math.max(...HERO_NUMBERS) + 1;
const taskName = (n: number) => (n < FIRST_NEW ? nameOf(n) : BACKLOG[(n - FIRST_NEW) % BACKLOG.length]);
const USAGE = [61_000, 88_000, 72_000, 44_000];

/**
 * One turn of the loop, on the task in slot `at`: it finishes (1), its tests
 * run and come back (2), and if they passed the next task starts in its place
 * (3). Every third turn the tests fail and the task goes back to work instead.
 * `subject` is the task the turn is about, which by phase 3 has left its slot.
 */
interface Loop {
  slots: number[];
  at: number;
  phase: 0 | 1 | 2 | 3;
  turn: number;
  subject: number;
  next: number;
  out: string;
}
const LOOP_START: Loop = {
  slots: HERO_NUMBERS,
  at: 0,
  phase: 0,
  turn: 0,
  subject: HERO_NUMBERS[0],
  next: FIRST_NEW,
  out: PASSED,
};
const fails = (l: Loop) => l.turn % 3 === 1;
const HOLD = [1500, 1700, 1600, 1500];

function step(l: Loop): Loop {
  if (l.phase === 0) return { ...l, phase: 1, out: RUNNING };
  if (l.phase === 1) return { ...l, phase: 2, out: fails(l) ? FAILED : PASSED };
  if (l.phase === 2 && !fails(l))
    return { ...l, phase: 3, slots: l.slots.map((n, i) => (i === l.at ? l.next : n)), next: l.next + 1 };
  const at = (l.at + 1) % l.slots.length;
  return { ...l, phase: 0, at, turn: l.turn + 1, subject: l.slots[at] };
}

/** Runs the loop while the row is on screen; under reduced motion it stays on its first frame. */
function useLoop(seen: boolean, el: RefObject<HTMLElement | null>): Loop {
  const [loop, setLoop] = useState(LOOP_START);
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    if (!el.current) return;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting));
    io.observe(el.current);
    return () => io.disconnect();
  }, [el]);
  useEffect(() => {
    if (!seen || !onScreen || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = window.setTimeout(() => setLoop(step), HOLD[loop.phase]);
    return () => clearTimeout(t);
  }, [seen, onScreen, loop]);
  return loop;
}

function LoopPhrase({ seen, i }: { seen: boolean; i: number }) {
  const row = useRef<HTMLDivElement>(null);
  const loop = useLoop(seen, row);
  const failed = fails(loop);
  const starting = loop.phase === 3 ? loop.next - 1 : loop.next;
  const runs = [
    `ouijit script run test --task ${loop.subject}`,
    `ouijit chat send T-${loop.subject} "2 tests still fail. Output attached."`,
    `ouijit task set-status ${loop.subject} in_review --run-hook`,
    `ouijit task start ${starting} --run-hook`,
  ];
  const live = loop.phase === 1 ? 0 : loop.phase === 2 ? (failed ? 1 : 2) : loop.phase === 3 ? 3 : -1;
  const items: FollowedFixture[] = loop.slots.map((n, slot) => {
    const mine = slot === loop.at;
    const finished = mine && loop.phase === 1;
    const passed = mine && loop.phase === 2 && !failed;
    return {
      kind: 'task',
      key: `l${n}`,
      name: taskName(n),
      project: PROJECT.name,
      status: passed ? 'in_review' : 'in_progress',
      state: finished || passed ? 'unread' : 'thinking',
      usage: { used: USAGE[slot], window: 200_000 },
    };
  });
  return (
    <div ref={row} className="ct-phrase" style={{ '--i': i } as CSSProperties}>
      <p className="ct-phrase-say">
        Work through the backlog. When a task finishes, run its tests: send failures back, move the rest to review and
        start the next one.
      </p>
      <div className="ct-phrase-runs ct-phrase-runs--live">
        {runs.map((line, n) => (
          <code key={n} className={n === live ? 'is-on' : undefined}>
            {line}
          </code>
        ))}
      </div>
      <div className="ct-phrase-does ct-loop" inert>
        <div className="flex flex-col gap-3">
          <Piece className="pt-3 pb-1.5">
            <ManagedTasks items={items} open />
          </Piece>
          <Piece height={196}>
            <MockTabbedPanel
              tabs={[
                { ...PLAN_TAB, body: null },
                {
                  key: 'test',
                  icon: 'terminal',
                  title: `test · T-${loop.subject}`,
                  body: <ShellBody>{loop.out}</ShellBody>,
                },
              ]}
              active="test"
            />
          </Piece>
        </div>
      </div>
    </div>
  );
}

/* The cleanup task's own chat, a minute after the message lands: its agent already at work on it. */
const STEERED: ChatFixtureNode[] = [
  {
    kind: 'user',
    id: 'steer',
    text: 'Check the other integration tests for the same afterEach.',
    from: { name: 'Chat', detail: CHAT_TITLE, chat: true },
  },
  { kind: 'said', id: 'found', text: 'Two more files remove their tmpdir before pruning the worktree. Fixing both.' },
  {
    kind: 'work',
    id: 'fixing',
    open: true,
    ms: 48_000,
    steps: [
      { tool: 'read', title: 'src/__tests__/integration/worktreeLifecycle.test.ts' },
      { tool: 'read', title: 'src/__tests__/integration/taskTrash.test.ts' },
      { tool: 'edit', title: 'src/__tests__/integration/worktreeLifecycle.test.ts', added: 3, removed: 2 },
      { tool: 'edit', title: 'src/__tests__/integration/taskTrash.test.ts', added: 3, removed: 2 },
    ],
  },
  { kind: 'working', id: 'running', phrase: 'Running the integration tests', ms: 12_000 },
];

const PHRASES: Phrase[] = [
  {
    say: 'Pull up the release page.',
    runs: ['ouijit panel open browser localhost:4321/1.12'],
    does: (
      <Piece height={230}>
        <MockTabbedPanel tabs={[PLAN_TAB, PAGE_TAB]} active="page" />
      </Piece>
    ),
  },
  {
    say: 'Have the cleanup fix check the other tests too.',
    runs: ['ouijit chat send T-14 "Check the other integration tests for the same afterEach."'],
    does: (
      <Piece className="px-4 py-3.5">
        <ChatTurns nodes={STEERED} />
      </Piece>
    ),
  },
];

export default function BridgeTile() {
  const root = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        setSeen(true);
        io.disconnect();
      },
      { threshold: 0.15 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={root} className={`ct-phrases${seen ? ' is-seen' : ''}`}>
      <div className="ct-phrase ct-phrase--head" aria-hidden="true">
        <span>You say</span>
        <span>Your agent runs</span>
        <span>Ouijit does</span>
      </div>
      {PHRASES.map((p, i) => (
        <div key={p.say} className="ct-phrase" style={{ '--i': i } as CSSProperties}>
          <p className="ct-phrase-say">{p.say}</p>
          <div className="ct-phrase-runs">
            {p.runs.map((line) => (
              <code key={line}>{line}</code>
            ))}
          </div>
          <div className="ct-phrase-does" inert>
            {p.does}
          </div>
        </div>
      ))}
      <LoopPhrase seen={seen} i={PHRASES.length} />
    </div>
  );
}
