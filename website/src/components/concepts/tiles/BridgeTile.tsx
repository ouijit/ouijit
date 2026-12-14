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
import { ChatView } from '../../../ouijit-ui/components/chat/ChatView';
import type { ChatFixtureNode, ChatStep, FollowedFixture } from '../../../ouijit-ui/components/chat/types';
import {
  FloatingPanel,
  MockTabbedPanel,
  PlanBody,
  PreviewBody,
  ShellBody,
  type PanelTabFixture,
} from '../../demo/MockPanels';
import { CHAT_TITLE, PLAN, PREVIEW, PROJECT } from '../../demo/heroStories';
import { useGrowIn } from './Media';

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

/* The order plays out where it would in the app: in the chat it was given to.
   The tasks it follows sit above the composer, each with the passes it has
   running in the background. Every cycle the five commands run top to bottom:
   the next GitHub issue becomes a task, and the task furthest along comes
   back clean, moves to review and gets its draft pull request. Issues keep
   arriving, so it never ends. */
const ISSUES = [
  'Mouse reports are NaN after opening an Ouijit link',
  'Folded hunks reopen when I come back to a diff',
  'Markdown panels should render inline images',
  'codex subcommands are swallowed by the wrapper',
  'OSC 8 links are not clickable in terminals',
  'Panels should open split with the terminal',
  'Agent asks cover the wrong terminal card',
];
const SLOTS = 4;
/* Machinery: six strokes to a cycle, all the same length, and every part moves on the stroke. */
const STROKE = 1000;
const TICKS = 6;
/* A part driven home: fast, a hair past, and back. */
const THUNK = 'cubic-bezier(0.3, 1.45, 0.45, 1)';
const FIRST_ISSUE = 412;
const FIRST_TASK = 17;
const FIRST_PR = 431;
/* Tasks are counted from the first one followed, which started three cycles before the loop did. */
const issueOf = (k: number) => ISSUES[(((k + SLOTS) % ISSUES.length) + ISSUES.length) % ISSUES.length];
const numberOf = (k: number, first: number) => first + k + SLOTS - 1;
const ASK =
  'Take each GitHub issue assigned to me and start a task that implements it, then simplifies and reviews its own work until nothing is left. Move it to review and open a draft PR.';
const ORDER = 'Implement it. Then /simplify and /code-review until both come back clean.';
const command = (title: string): ChatStep => ({ tool: 'command', title });

interface Loop {
  cycle: number;
  beat: number;
}
const step = (l: Loop): Loop => (l.beat === TICKS - 1 ? { cycle: l.cycle + 1, beat: 0 } : { ...l, beat: l.beat + 1 });

/** The five commands of a cycle: they start issue `cycle` and finish the task three cycles older. */
function commandsOf(cycle: number) {
  return [
    'gh issue list --assignee @me',
    `ouijit task create-and-start "#${numberOf(cycle, FIRST_ISSUE)} ${issueOf(cycle)}" --run-hook`,
    `ouijit chat send T-${numberOf(cycle, FIRST_TASK)} "${ORDER}"`,
    `ouijit task set-status ${numberOf(cycle - 3, FIRST_TASK)} in_review --run-hook`,
    'gh pr create --draft --fill',
  ];
}

/** What a cycle has added to the chat by `beat`. */
function turnNodes(cycle: number, beat: number): ChatFixtureNode[] {
  const runs = commandsOf(cycle);
  const done = cycle - 3;
  const nodes: ChatFixtureNode[] = [];
  if (beat === 1) nodes.push({ kind: 'working', id: `${cycle}-look`, phrase: 'Checking GitHub issues', ms: 2_000 });
  if (beat >= 2)
    nodes.push({ kind: 'work', id: `${cycle}-start`, ms: 6_000, steps: runs.slice(0, beat >= 3 ? 3 : 2).map(command) });
  if (beat >= 3)
    nodes.push({
      kind: 'said',
      id: `${cycle}-started`,
      text: `Started **${issueOf(cycle)}** from #${numberOf(cycle, FIRST_ISSUE)}.`,
    });
  if (beat >= 4)
    nodes.push({
      kind: 'wake',
      id: `${cycle}-woke`,
      notes: [{ kind: 'event', text: `${issueOf(done)} finished its turn` }],
    });
  if (beat >= 5)
    nodes.push({
      kind: 'said',
      id: `${cycle}-done`,
      text: `**${issueOf(done)}** came back clean after ${3 + (((done % 3) + 3) % 3)} passes. It’s in review, with draft PR #${numberOf(done, FIRST_PR)}.`,
    });
  return nodes;
}

/** Runs the loop while the row is on screen; under reduced motion it holds on its first cycle's last beat. */
function useLoop(seen: boolean, el: RefObject<HTMLElement | null>): Loop {
  const [loop, setLoop] = useState<Loop>({ cycle: 0, beat: 0 });
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setLoop({ cycle: 0, beat: TICKS - 1 });
    if (!el.current) return;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting));
    io.observe(el.current);
    return () => io.disconnect();
  }, [el]);
  useEffect(() => {
    if (!seen || !onScreen) return;
    const t = window.setTimeout(() => setLoop(step), STROKE);
    return () => clearTimeout(t);
  }, [seen, onScreen, loop]);
  return loop;
}

function LoopChat({ loop }: { loop: Loop }) {
  const { cycle, beat } = loop;
  const root = useGrowIn(loop, 300, THUNK);
  /* The whole chat takes each stroke: a short drop and back, like a press landing. */
  const struck = useRef(false);
  useLayoutEffect(() => {
    if (!struck.current) return void (struck.current = true);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    root.current?.animate(
      [{ transform: 'translateY(0)' }, { transform: 'translateY(3px)', offset: 0.28 }, { transform: 'translateY(0)' }],
      { duration: 240, easing: 'cubic-bezier(0.2, 0, 0.2, 1)' },
    );
  }, [loop, root]);
  useLayoutEffect(() => {
    const el = root.current;
    const frame = el?.parentElement;
    if (!el || !frame) return;
    const fit = () =>
      el.style.setProperty('--lz', String(Math.min(1.1, frame.clientWidth / parseFloat(getComputedStyle(el).width))));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(frame);
    return () => ro.disconnect();
  }, [root]);

  /* The chat keeps the last cycle and this one; the ask itself leads the first. */
  const nodes: ChatFixtureNode[] = [
    ...(cycle === 0 ? [{ kind: 'user', id: 'ask', text: ASK } as ChatFixtureNode] : turnNodes(cycle - 1, TICKS - 1)),
    ...turnNodes(cycle, beat),
  ];
  const following: FollowedFixture[] = Array.from({ length: SLOTS }, (_, p) => {
    /* The latest cycle that refilled this slot. */
    let k = cycle - ((((cycle - p) % SLOTS) + SLOTS) % SLOTS);
    if (k === cycle && beat < 2) k -= SLOTS;
    const since = (cycle - k) * TICKS + beat - 2;
    const inReview = since >= 3 * TICKS + 2;
    const background = since < 3 ? 0 : 1 + ((Math.floor(since / 3) + p) % 3);
    return {
      kind: 'task',
      key: `loop-${k}`,
      name: issueOf(k),
      project: PROJECT.name,
      status: inReview ? 'in_review' : 'in_progress',
      state: inReview ? 'unread' : 'thinking',
      ...(!inReview && background ? { background, backgroundTurn: true } : {}),
      usage: { used: Math.min(150_000, 18_000 + Math.max(0, since) * 6_500), window: 200_000 },
    };
  });
  return (
    <div ref={root} className="ct-loop-chat">
      <ChatView
        surface="page"
        nodes={nodes}
        following={following}
        followingOpen
        composer={{ usage: { used: 31_000, window: 200_000 }, busy: beat >= 1 && beat <= 3 }}
      />
    </div>
  );
}

function LoopPhrase({ seen, i }: { seen: boolean; i: number }) {
  const row = useRef<HTMLDivElement>(null);
  const loop = useLoop(seen, row);
  /* A marker rides the commands: one line a stroke, then back to the top like a carriage. */
  const runs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = runs.current;
    const line = el?.querySelectorAll<HTMLElement>('code')[Math.max(0, loop.beat - 1)];
    if (!el || !line) return;
    el.style.setProperty('--my', `${line.offsetTop}px`);
    el.style.setProperty('--mh', `${line.offsetHeight}px`);
  }, [loop]);
  return (
    <div ref={row} className="ct-phrase" style={{ '--i': i } as CSSProperties}>
      <p className="ct-phrase-say">{ASK}</p>
      <div ref={runs} className={`ct-phrase-runs ct-phrase-runs--live${loop.beat === 0 ? ' is-home' : ''}`}>
        <i className="ct-run-marker" aria-hidden="true" />
        {commandsOf(loop.cycle).map((line, k) => (
          <code key={k} className={k === loop.beat - 1 ? 'is-on' : undefined}>
            {line}
          </code>
        ))}
      </div>
      <div className="ct-phrase-does" inert>
        <FloatingPanel>
          <div className="ct-loop-frame">
            <LoopChat loop={loop} />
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
