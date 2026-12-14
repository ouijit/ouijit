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
import { TerminalHeaderView, TerminalHeaderName } from '../../../ouijit-ui/components/terminal/TerminalHeaderView';
import {
  FloatingPanel,
  MockTabbedPanel,
  PlanBody,
  PreviewBody,
  ShellBody,
  type PanelTabFixture,
} from '../../demo/MockPanels';
import { CHAT_TITLE, PLAN, PREVIEW, RELEASE, nameOf } from '../../demo/heroStories';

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

/* Each turn is one finished task, on its own card: a panel opens and runs the
   tests, they fail and the output goes back to the task's agent, the tests run
   again and pass, the page opens in a browser tab, and the task moves to
   review. Five commands, top to bottom, then the next task; the list comes
   round again, so it never ends. */
interface LoopTask {
  name: string;
  done: string;
  url: string;
  frame: string;
  title: string;
  fails: number;
  file: string;
}
const LOOP_TASKS: LoopTask[] = [
  {
    name: nameOf(RELEASE),
    done: 'The 1.12 page is written, with every release note linked.',
    url: 'localhost:4321/1.12',
    frame: PREVIEW.frame,
    title: PREVIEW.title,
    fails: 2,
    file: 'src/content/links.test.ts',
  },
  {
    name: 'Add 1.12 to the changelog',
    done: 'The 1.12 entry is in, above 1.11.4.',
    url: 'localhost:4321/changelog',
    frame: '/changelog/',
    title: 'Changelog',
    fails: 1,
    file: 'src/pages/changelog.test.ts',
  },
  {
    name: 'Document the chat hooks',
    done: 'The hooks page now covers chat hooks, with an example of each.',
    url: 'localhost:4321/docs/hooks',
    frame: '/docs/hooks/',
    title: 'Hooks',
    fails: 3,
    file: 'src/content/docs.test.ts',
  },
];
const FIRST_LOOP = RELEASE;

interface Loop {
  /** Tasks done so far; the one on the card is FIRST_LOOP + turn. */
  turn: number;
  /** 0 rests; 1 to 5 is the command being run. */
  phase: number;
}
const HOLD = [1500, 3000, 2600, 2800, 2800, 1900];
const step = (l: Loop): Loop => (l.phase === 5 ? { turn: l.turn + 1, phase: 0 } : { ...l, phase: l.phase + 1 });

/** Runs the loop while the row is on screen; under reduced motion it holds on the open page. */
function useLoop(seen: boolean, el: RefObject<HTMLElement | null>): Loop {
  const [loop, setLoop] = useState<Loop>({ turn: 0, phase: 0 });
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setLoop({ turn: 0, phase: 4 });
    if (!el.current) return;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting));
    io.observe(el.current);
    return () => io.disconnect();
  }, [el]);
  useEffect(() => {
    if (!seen || !onScreen) return;
    const t = window.setTimeout(() => setLoop(step), HOLD[loop.phase]);
    return () => clearTimeout(t);
  }, [seen, onScreen, loop]);
  return loop;
}

/** A test run as the script panel prints it: each line arrives in turn, the verdict last. */
function TestRun({ task, pass }: { task: LoopTask; pass: boolean }) {
  const lines: [string, string?][] = [
    ['$ npm test'],
    [''],
    [' ✓ src/pages/routes.test.ts (14)'],
    pass ? [` ✓ ${task.file} (9)`] : [` ❯ ${task.file} (9 | ${task.fails} failed)`, 'text-diff-removed'],
    [''],
    pass
      ? ['      Tests  23 passed (23)', 'text-diff-added']
      : [`      Tests  ${task.fails} failed | ${23 - task.fails} passed (23)`, 'text-diff-removed'],
    ['   Duration  6.41s'],
  ];
  return (
    <ShellBody>
      {lines.map(([text, tone], n) => (
        <div key={n} className={`ct-run-line ${tone ?? ''}`} style={{ '--n': n } as CSSProperties}>
          {text || '\u00a0'}
        </div>
      ))}
    </ShellBody>
  );
}

function LoopCard({ loop }: { loop: Loop }) {
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = card.current;
    const frame = el?.parentElement;
    if (!el || !frame) return;
    const fit = () =>
      el.style.setProperty('--lz', String(Math.min(1.2, frame.clientWidth / parseFloat(getComputedStyle(el).width))));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(frame);
    return () => ro.disconnect();
  }, []);

  const { phase } = loop;
  const n = FIRST_LOOP + loop.turn;
  const task = LOOP_TASKS[loop.turn % LOOP_TASKS.length];
  const tests = `${task.fails} ${task.fails === 1 ? 'test fails' : 'tests fail'}`;
  const nodes: ChatFixtureNode[] = [{ kind: 'said', id: 'done', text: task.done }];
  if (phase >= 2)
    nodes.push({
      kind: 'user',
      id: 'back',
      text: `${tests}. Output attached.`,
      from: { name: 'Chat', detail: CHAT_TITLE, chat: true },
    });
  if (phase === 2)
    nodes.push({ kind: 'working', id: 'fixing', phrase: `Fixing ${task.file.split('/').pop()}`, ms: 9_000 });
  if (phase >= 3) nodes.push({ kind: 'said', id: 'fixed', text: 'Fixed. Ready for another run.' });

  const tabs: PanelTabFixture[] = [
    {
      key: 'test',
      icon: 'terminal',
      title: 'test',
      body: phase >= 3 ? <TestRun key="pass" task={task} pass /> : <TestRun key="fail" task={task} pass={false} />,
    },
  ];
  if (phase >= 4)
    tabs.push({
      key: 'page',
      icon: 'globe-simple',
      favicon: PREVIEW.favicon,
      title: task.title,
      body: (
        <PreviewBody
          fixture={{
            url: task.url,
            title: task.title,
            page: (
              <iframe
                title={task.title}
                src={task.frame}
                tabIndex={-1}
                className="absolute top-0 left-0 border-0 origin-top-left"
                style={{ width: '200%', height: '200%', transform: 'scale(0.5)' }}
              />
            ),
          }}
        />
      ),
    });

  return (
    <div ref={card} className={`ct-loop-card${phase >= 1 ? ' is-open' : ''}`}>
      {/* Keyed by task, so the next one arrives as a new card. */}
      <div key={n} className="ct-loop-turn">
        <TerminalHeaderView
          status={phase === 2 ? 'thinking' : 'ready'}
          isActive
          nameContent={<TerminalHeaderName label={task.name} />}
        />
        <div className="relative flex-1 flex flex-row min-h-0 overflow-hidden">
          <div className="ct-loop-chat">
            <ChatTurns nodes={nodes} />
            <div className={`ct-loop-moved${phase === 5 ? ' is-on' : ''}`}>
              <KanbanBadgeView taskNumber={n} />
              Moved to In Review
            </div>
          </div>
          <div className="ct-loop-panel">
            <div className="pane-seam relative w-px shrink-0" />
            <div className="ct-loop-panel-body">
              <MockTabbedPanel tabs={tabs} active={phase >= 4 ? 'page' : 'test'} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function LoopPhrase({ seen, i }: { seen: boolean; i: number }) {
  const row = useRef<HTMLDivElement>(null);
  const loop = useLoop(seen, row);
  const n = FIRST_LOOP + loop.turn;
  const task = LOOP_TASKS[loop.turn % LOOP_TASKS.length];
  const runs = [
    `ouijit panel open script test T-${n}`,
    `ouijit chat send T-${n} "${task.fails} ${task.fails === 1 ? 'test fails' : 'tests fail'}. Output attached."`,
    `ouijit panel open script test T-${n}`,
    `ouijit panel open browser ${task.url} T-${n}`,
    `ouijit task set-status ${n} in_review --run-hook`,
  ];
  return (
    <div ref={row} className="ct-phrase" style={{ '--i': i } as CSSProperties}>
      <p className="ct-phrase-say">
        As each task finishes, run its tests until they pass, sending failures back. Then open its page and move it to
        review.
      </p>
      <div className="ct-phrase-runs ct-phrase-runs--live">
        {runs.map((line, k) => (
          <code key={k} className={k === loop.phase - 1 ? 'is-on' : undefined}>
            {line}
          </code>
        ))}
      </div>
      <div className="ct-phrase-does" inert>
        <FloatingPanel>
          <div className="ct-loop-frame">
            <LoopCard loop={loop} />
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
