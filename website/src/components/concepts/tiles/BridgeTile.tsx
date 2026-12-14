import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { ChatTurns } from '../../../ouijit-ui/components/chat/ChatTurns';
import type { ChatFixtureNode } from '../../../ouijit-ui/components/chat/types';
import { KanbanBadgeView } from '../../../ouijit-ui/components/kanban/KanbanBadgeView';
import { KanbanCardView } from '../../../ouijit-ui/components/kanban/KanbanCardView';
import { KanbanColumnView } from '../../../ouijit-ui/components/kanban/KanbanColumnView';
import { DEFAULT_DISPLAY_STATE } from '../../../ouijit-ui/terminalDisplay';
import type { TaskStatus, TaskWithWorkspace } from '../../../ouijit-ui/types';
import { FloatingPanel, MockTabbedPanel, PlanBody, PreviewBody, type PanelTabFixture } from '../../demo/MockPanels';
import { CHAT_TITLE, PLAN, PREVIEW, HERO_NUMBERS, nameOf } from '../../demo/heroStories';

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

/* The board the order keeps moving. Each turn takes the two tasks that have
   finished: their tests run, the one that fails is sent back, the one that
   passes moves to review, and the next task starts. The task sent back is
   first in line next turn, fixed. Five commands, top to bottom, then round
   again; the backlog refills, so it never ends. */
const BACKLOG = [
  'Keep folded hunks folded between visits',
  'Render images in markdown panels',
  'Pass codex subcommands through the wrapper',
  'Support OSC 8 links in terminals',
  'Fix NaN mouse reports from Ouijit links',
  'Bump the bundled nono',
];
const EARLIER: Record<number, string> = { 11: 'Bump nono to 0.83', 12: 'Cut cold start time' };
const FIRST_NEW = Math.max(...HERO_NUMBERS) + 1;
const taskName = (n: number) => EARLIER[n] ?? (n < FIRST_NEW ? nameOf(n) : BACKLOG[(n - FIRST_NEW) % BACKLOG.length]);
const WORK = ['Editing the service', 'Reading the failing test', 'Writing the test', 'Running the linter'];
const FAILS = [2, 3, 2, 4];

type Note = { text: string; status: 'thinking' | 'ready' };
interface Loop {
  todo: number[];
  doing: number[];
  review: number[];
  /** How many tasks the loop has moved to review, on top of the two there at the start. */
  moved: number;
  /** 0 rests; 1 to 5 is the command being run. */
  phase: number;
  turn: number;
  /** This turn's two tasks: the one that passes and the one that fails. */
  pass: number;
  fail: number;
  next: number;
  notes: Record<number, Note>;
}
const LOOP_START: Loop = {
  todo: [16, 17, 18, 19],
  doing: [13, 14, 15],
  review: [12, 11],
  moved: 0,
  phase: 0,
  turn: 0,
  pass: 13,
  fail: 14,
  next: 20,
  notes: {},
};
const HOLD = [1500, 1050, 1050, 1400, 1400, 1400];
const TESTING: Note = { text: 'Running npm test', status: 'thinking' };

function step(l: Loop): Loop {
  const note = (n: number, v: Note) => ({ ...l.notes, [n]: v });
  const k = FAILS[l.turn % FAILS.length];
  switch (l.phase) {
    case 0:
      return { ...l, phase: 1, notes: note(l.pass, TESTING) };
    case 1:
      return { ...l, phase: 2, notes: note(l.fail, TESTING) };
    case 2:
      return { ...l, phase: 3, notes: note(l.fail, { text: `${k} tests fail · sent back`, status: 'ready' }) };
    case 3:
      return {
        ...l,
        phase: 4,
        doing: l.doing.filter((n) => n !== l.pass),
        review: [l.pass, ...l.review].slice(0, 4),
        moved: l.moved + 1,
        notes: note(l.pass, { text: '412 tests pass', status: 'ready' }),
      };
    case 4:
      return {
        ...l,
        phase: 5,
        todo: [...l.todo.slice(1), l.next],
        doing: [...l.doing, l.todo[0]],
        next: l.next + 1,
        notes: note(l.todo[0], { text: 'Setting up its worktree', status: 'thinking' }),
      };
    default: {
      const started = l.doing[l.doing.length - 1];
      const notes = { ...l.notes, [l.fail]: { text: `Fixing ${k} failing tests`, status: 'thinking' as const } };
      delete notes[started];
      return { ...l, phase: 0, turn: l.turn + 1, pass: l.doing[0], fail: l.doing[1], notes };
    }
  }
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

const EASE = 'cubic-bezier(0.3, 0.7, 0.2, 1)';

/**
 * The board, drawn at one size and zoomed to fit its column. A card that
 * changes column glides there from where it was, and the cards it leaves
 * close up behind it.
 */
function LoopBoard({ loop }: { loop: Loop }) {
  const board = useRef<HTMLDivElement>(null);
  const zoom = useRef(1);
  const was = useRef(new Map<string, DOMRect>());

  useLayoutEffect(() => {
    const el = board.current;
    const frame = el?.parentElement;
    if (!el || !frame) return;
    const fit = () => {
      zoom.current = Math.min(1.25, frame.clientWidth / parseFloat(getComputedStyle(el).width));
      el.style.setProperty('--lz', String(zoom.current));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(frame);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = board.current;
    if (!el) return;
    const before = was.current;
    const now = new Map<string, DOMRect>();
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const card of el.querySelectorAll<HTMLElement>('[data-task-number]')) {
      const key = card.dataset.taskNumber!;
      const rect = card.getBoundingClientRect();
      now.set(key, rect);
      const old = before.get(key);
      if (still || before.size === 0 || rect.width === 0) continue;
      if (!old || old.width === 0) {
        card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: 'ease' });
        continue;
      }
      const dx = (old.left - rect.left) / zoom.current;
      const dy = (old.top - rect.top) / zoom.current;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      const crossing = Math.abs(dx) > 20;
      card.animate(
        [
          { transform: `translate(${dx}px, ${dy}px)`, zIndex: crossing ? 5 : 1 },
          { transform: 'none', zIndex: crossing ? 5 : 1 },
        ],
        { duration: crossing ? 720 : 520, easing: EASE },
      );
    }
    was.current = now;
  }, [loop.todo, loop.doing, loop.review]);

  const subject = [0, loop.pass, loop.fail, loop.fail, loop.pass, loop.doing[loop.doing.length - 1]][loop.phase];
  const card = (n: number, status: TaskStatus) => {
    const note =
      loop.notes[n] ?? (status === 'in_progress' ? { text: WORK[n % WORK.length], status: 'thinking' as const } : null);
    const reviewed = status === 'in_review' ? { text: '412 tests pass', status: 'ready' as const } : null;
    const line = status === 'todo' ? null : (reviewed ?? note);
    const task: TaskWithWorkspace = {
      taskNumber: n,
      name: taskName(n),
      status,
      branch: `t-${n}`,
      createdAt: '2026-12-08T09:00:00Z',
    };
    return (
      <KanbanCardView
        key={n}
        task={task}
        isSelected={loop.phase > 0 && n === subject}
        showBadge
        badge={<KanbanBadgeView taskNumber={n} />}
        connectedDisplays={
          line
            ? [{ ...DEFAULT_DISPLAY_STATE, ptyId: `loop-${n}`, projectPath: '', label: line.text, status: line.status }]
            : []
        }
      />
    );
  };
  return (
    <div ref={board} className="ct-loop-board">
      <KanbanColumnView status="todo" label="To Do" count={loop.todo.length + 5}>
        {loop.todo.map((n) => card(n, 'todo'))}
      </KanbanColumnView>
      <KanbanColumnView status="in_progress" label="In Progress" count={loop.doing.length}>
        {loop.doing.map((n) => card(n, 'in_progress'))}
      </KanbanColumnView>
      <KanbanColumnView status="in_review" label="In Review" count={loop.moved + 2}>
        {loop.review.map((n) => card(n, 'in_review'))}
      </KanbanColumnView>
    </div>
  );
}

function LoopPhrase({ seen, i }: { seen: boolean; i: number }) {
  const row = useRef<HTMLDivElement>(null);
  const loop = useLoop(seen, row);
  /* The task the last command starts: the head of the backlog until it has moved. */
  const starting = loop.phase === 5 ? loop.doing[loop.doing.length - 1] : loop.todo[0];
  const runs = [
    `ouijit script run test --task ${loop.pass}`,
    `ouijit script run test --task ${loop.fail}`,
    `ouijit chat send T-${loop.fail} "${FAILS[loop.turn % FAILS.length]} tests fail. Output attached."`,
    `ouijit task set-status ${loop.pass} in_review --run-hook`,
    `ouijit task start ${starting} --run-hook`,
  ];
  return (
    <div ref={row} className="ct-phrase" style={{ '--i': i } as CSSProperties}>
      <p className="ct-phrase-say">
        Work through the backlog. When tasks finish, run their tests: send failures back, move the rest to review and
        start the next one.
      </p>
      <div className="ct-phrase-runs ct-phrase-runs--live">
        {runs.map((line, n) => (
          <code key={n} className={n === loop.phase - 1 ? 'is-on' : undefined}>
            {line}
          </code>
        ))}
      </div>
      <div className="ct-phrase-does" inert>
        <FloatingPanel>
          <div className="ct-loop-frame">
            <LoopBoard loop={loop} />
          </div>
        </FloatingPanel>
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
