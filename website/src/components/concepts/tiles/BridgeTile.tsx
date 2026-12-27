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
import { PLAN, PREVIEW } from '../../demo/story';
import { useGrowIn } from './useGrowIn';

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
        url: `localhost:4321${PREVIEW.path}`,
        title: PREVIEW.title,
        page: (
          <iframe
            title={PREVIEW.title}
            src={PREVIEW.path}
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

/* The order plays out where it would in the app: in the chat it was given to,
   with the tasks it follows above the composer. A cycle starts with nothing
   followed and ends there: the issues assigned to you become tasks, each is
   implemented and then simplified and reviewed until both passes come back
   clean, they move to review with draft pull requests, and once those are
   approved they are merged and the tasks are done. Seven commands, top to
   bottom, then the next batch of issues; they keep arriving, so it never ends. */
const ISSUES = [
  'Mouse reports are NaN after opening an Ouijit link',
  'Folded hunks reopen when I come back to a diff',
  'Markdown panels should render inline images',
  'codex subcommands are swallowed by the wrapper',
  'OSC 8 links are not clickable in terminals',
  'Panels should open split with the terminal',
  'Agent asks cover the wrong terminal card',
];
/** Issues to a cycle, each its own task. */
const BATCH = 3;
/* Machinery: seven strokes to a cycle, one per command, all the same length, and every part moves on the stroke. */
const STROKE = 1000;
/* How a stroke splits between its sub-beats. Each row sums to one, so the stroke keeps time while the tasks inside it land a little unevenly, differently each stroke. */
const SPLITS = [
  [0.24, 0.31, 0.45],
  [0.36, 0.2, 0.44],
  [0.2, 0.42, 0.38],
  [0.3, 0.26, 0.44],
  [0.42, 0.22, 0.36],
];
const TICKS = 7;
/* A part driven home: fast, a hair past, and back. */
const THUNK = 'cubic-bezier(0.3, 1.12, 0.45, 1)';
/* A part eased into place, for what moves between strokes. */
/** The least the chat is laid out at in a row of the homepage, before it is scaled to its panel. */
const LOOP_FIT = { width: 440, height: 400 };
/** Finished cycles the chat keeps above the current one. */
const HISTORY = 2;
const GLIDE = 'cubic-bezier(0.4, 0, 0.2, 1)';
const FIRST_ISSUE = 412;
const FIRST_TASK = 17;
const FIRST_PR = 431;
const ASK =
  'Go through my GitHub issues and start a task for each one. Have them simplify and review until it’s clean, then open draft PRs. I’ll OK them and you merge.';
const ORDER = 'Implement it. Then /simplify and /code-review until both come back clean.';
const command = (title: string): ChatStep => ({ tool: 'command', title });

/* Each stroke has a sub-beat per task, so the three move one after another and not as one. */
interface Loop {
  cycle: number;
  beat: number;
  sub: number;
}
const step = (l: Loop): Loop =>
  l.sub < BATCH - 1
    ? { ...l, sub: l.sub + 1 }
    : l.beat === TICKS - 1
      ? { cycle: l.cycle + 1, beat: 0, sub: 0 }
      : { ...l, beat: l.beat + 1, sub: 0 };
/** Whether task `n` of the batch has made the move that `beat` brings. */
const reached = (l: Loop, beat: number, n: number) => l.beat > beat || (l.beat === beat && l.sub >= n);

/** A cycle's batch: its issues, with the task and pull request each one gets. */
function batchOf(cycle: number) {
  return Array.from({ length: BATCH }, (_, n) => {
    const k = cycle * BATCH + n;
    return { title: ISSUES[k % ISSUES.length], issue: FIRST_ISSUE + k, task: FIRST_TASK + k, pr: FIRST_PR + k };
  });
}
const span = (numbers: number[]) => `#${numbers[0]}–#${numbers[numbers.length - 1]}`;

/** The seven commands of a cycle. */
function commandsOf(cycle: number) {
  const batch = batchOf(cycle);
  const tasks = batch.map((b) => b.task).join(' ');
  return [
    'gh issue list --assignee @me',
    `ouijit task create-and-start "#${batch[0].issue} ${batch[0].title}" --run-hook`,
    `ouijit chat send T-${batch[0].task} "${ORDER}"`,
    `ouijit task bulk-set-status in_review ${tasks} --run-hook`,
    'gh pr create --draft --fill',
    `gh pr merge ${batch[0].pr} --squash`,
    `ouijit task bulk-set-status done ${tasks} --run-hook`,
  ];
}

/** What a cycle has added to the chat by `beat`. */
function turnNodes(cycle: number, beat: number): ChatFixtureNode[] {
  const batch = batchOf(cycle);
  const runs = commandsOf(cycle);
  const said = (id: string, text: string): ChatFixtureNode => ({ kind: 'said', id: `${cycle}-${id}`, text });
  const nodes: ChatFixtureNode[] = [];
  /* One fold from the first stroke, so its count climbs in place and nothing is swapped out. */
  const starts = batch.flatMap((b) => [
    ...(beat >= 1 ? [command(`ouijit task create-and-start "#${b.issue} ${b.title}" --run-hook`)] : []),
    ...(beat >= 2 ? [command(`ouijit chat send T-${b.task} "${ORDER}"`)] : []),
  ]);
  nodes.push({
    kind: 'work',
    id: `${cycle}-start`,
    ms: 3_000 * (Math.min(beat, 2) + 1),
    steps: [command(runs[0]), ...starts],
  });
  if (beat >= 2)
    nodes.push(said('started', `Started ${BATCH} tasks, one for each of ${span(batch.map((b) => b.issue))}.`));
  if (beat >= 3)
    nodes.push({
      kind: 'wake',
      id: `${cycle}-woke`,
      notes: batch.map((b) => ({ kind: 'event', text: `${b.title} finished its turn` })),
    });
  if (beat >= 4)
    nodes.push(
      said(
        'review',
        `All ${BATCH} came back clean. They’re in review, with draft PRs ${span(batch.map((b) => b.pr))}.`,
      ),
    );
  if (beat >= 5) nodes.push(said('merged', `You approved ${span(batch.map((b) => b.pr))}. Merged all ${BATCH}.`));
  if (beat >= 6) nodes.push(said('done', `Moved the ${BATCH} tasks to done.`));
  return nodes;
}

/** Runs the loop while the row is on screen; under reduced motion it holds on its first cycle's last beat. */
function useLoop(seen: boolean, el: RefObject<HTMLElement | null>): Loop {
  const [loop, setLoop] = useState<Loop>({ cycle: 0, beat: 0, sub: 0 });
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setLoop({ cycle: 0, beat: 4, sub: BATCH - 1 });
    if (!el.current) return;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting));
    io.observe(el.current);
    return () => io.disconnect();
  }, [el]);
  useEffect(() => {
    if (!seen || !onScreen) return;
    const split = SPLITS[(loop.cycle * TICKS + loop.beat) % SPLITS.length];
    const t = window.setTimeout(() => setLoop(step), STROKE * split[loop.sub]);
    return () => clearTimeout(t);
  }, [seen, onScreen, loop]);
  return loop;
}

function LoopChat({ loop }: { loop: Loop }) {
  const { cycle, beat } = loop;
  /* Layout only moves on the stroke: messages are driven in, the followed list opens or shuts, and the chat takes
     the hit. Inside a stroke nothing changes size; each task only changes state, on its own sub-beat. */
  const stroke = cycle * TICKS + beat;
  const root = useGrowIn(stroke, 300, THUNK);
  /* While a stroke's parts are moving, the transcript is held to its bottom on every frame. The chat pins itself
     too, but a frame late, and it lets go when the list opens faster than its own threshold. */
  useLayoutEffect(() => {
    const scroller = root.current?.querySelector<HTMLElement>('.chat-scrollable');
    if (!scroller) return;
    const until = performance.now() + STROKE;
    let frame = 0;
    const hold = () => {
      scroller.scrollTop = scroller.scrollHeight;
      if (performance.now() < until) frame = requestAnimationFrame(hold);
    };
    hold();
    return () => cancelAnimationFrame(frame);
  }, [stroke, root]);
  const struck = useRef(false);
  useLayoutEffect(() => {
    if (!struck.current) return void (struck.current = true);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const list = root.current?.querySelector<HTMLElement>('[aria-label="Following"]');
    const shut = { height: '0px', paddingBlock: '0px', marginBottom: '0px', opacity: 0, overflow: 'hidden' };
    if (list && beat === 1) {
      /* The list opens around the tasks that just started. */
      const style = getComputedStyle(list);
      list.animate(
        [
          shut,
          {
            height: `${list.offsetHeight}px`,
            paddingBlock: style.paddingTop,
            marginBottom: style.marginBottom,
            opacity: 1,
            overflow: 'hidden',
          },
        ],
        { duration: 300, easing: THUNK },
      );
    }
    if (list && beat === TICKS - 1) {
      /* The tasks are done: once they have gone quiet the list closes, and is empty by the next stroke. */
      const style = getComputedStyle(list);
      list.animate(
        [
          {
            height: `${list.offsetHeight}px`,
            paddingBlock: style.paddingTop,
            marginBottom: style.marginBottom,
            opacity: 1,
            overflow: 'hidden',
          },
          shut,
        ],
        { duration: 380, delay: STROKE * 0.52, easing: GLIDE, fill: 'forwards' },
      );
    }
    root.current?.animate(
      [{ transform: 'translateY(0)' }, { transform: 'translateY(2px)', offset: 0.28 }, { transform: 'translateY(0)' }],
      { duration: 220, easing: 'cubic-bezier(0.2, 0, 0.2, 1)' },
    );
  }, [stroke, beat, root]);
  useLayoutEffect(() => {
    const el = root.current;
    const frame = el?.parentElement;
    if (!el || !frame) return;
    /* Scaled with a transform, not zoom: zoom skews the scroll metrics the chat pins itself to the bottom by. */
    const fit = () => {
      el.style.width = el.style.height = frame.style.height = '';
      if (rows.matches) {
        /* rows.css gives the frame its height; the chat is laid out to that shape. */
        const { clientWidth: w, clientHeight: h } = frame;
        const z = Math.min(w / LOOP_FIT.width, h / LOOP_FIT.height);
        el.style.setProperty('--lz', String(z));
        el.style.width = `${w / z}px`;
        el.style.height = `${h / z}px`;
        return;
      }
      const style = getComputedStyle(el);
      const z = Math.min(1.1, frame.clientWidth / parseFloat(style.width));
      el.style.setProperty('--lz', String(z));
      frame.style.height = `${parseFloat(style.height) * z}px`;
    };
    const rows = matchMedia('(min-width: 1101px)');
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(frame);
    rows.addEventListener('change', fit);
    return () => {
      ro.disconnect();
      rows.removeEventListener('change', fit);
    };
  }, [root]);

  /* The chat keeps enough finished cycles that what it drops is always scrolled out of sight; the ask leads until then. */
  const kept = Math.min(cycle, HISTORY);
  const nodes: ChatFixtureNode[] = [
    ...(cycle <= HISTORY ? [{ kind: 'user', id: 'ask', text: ASK } as ChatFixtureNode] : []),
    ...Array.from({ length: kept }, (_, n) => turnNodes(cycle - kept + n, TICKS - 1)).flat(),
    ...turnNodes(cycle, beat),
  ];
  /* Followed from the stroke that starts the tasks to the one that finishes them. Each task changes state on its own sub-beat. */
  const following: FollowedFixture[] =
    beat < 1
      ? []
      : batchOf(cycle).map((b, n) => {
          const inReview = reached(loop, 3, n);
          const working = reached(loop, 2, n) && !inReview;
          return {
            kind: 'task',
            key: `loop-${b.task}`,
            name: b.title,
            project: 'ouijit',
            status: reached(loop, 6, n) ? 'done' : inReview ? 'in_review' : 'in_progress',
            state: inReview ? (reached(loop, 5, n) ? 'ready' : 'unread') : 'thinking',
            ...(working ? { background: 1 + ((n + loop.sub + cycle) % 3), backgroundTurn: true } : {}),
            usage: { used: (inReview ? 118_000 : working ? 96_000 : 24_000) + n * 9_000, window: 200_000 },
          };
        });
  return (
    <div ref={root} className={`ct-loop-chat${beat === TICKS - 1 ? ' is-clearing' : ''}`}>
      <ChatView
        surface="card"
        nodes={nodes}
        following={following}
        followingOpen
        composer={{ usage: { used: 31_000, window: 200_000 }, busy: beat !== 2 }}
      />
    </div>
  );
}

/** A command that wraps between words: a browser would break a flag after its hyphens. */
function Command({ line }: { line: string }) {
  return line.split(/(--[\w-]+)/).map((part, i) =>
    i % 2 ? (
      <span key={i} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

function LoopPhrase({ seen, i }: { seen: boolean; i: number }) {
  const row = useRef<HTMLDivElement>(null);
  const loop = useLoop(seen, row);
  /* A marker rides the commands: one line a stroke, then back to the top like a carriage. */
  const runs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = runs.current;
    const line = el?.querySelectorAll<HTMLElement>('code')[loop.beat];
    if (!el || !line) return;
    el.style.setProperty('--my', `${line.offsetTop}px`);
    el.style.setProperty('--mh', `${line.offsetHeight}px`);
  }, [loop]);
  return (
    <div ref={row} className="ct-phrase" style={{ '--i': i } as CSSProperties}>
      <p className="ct-phrase-say">{ASK}</p>
      <div ref={runs} className="ct-phrase-runs ct-phrase-runs--live">
        <i className="ct-run-marker" aria-hidden="true" />
        {commandsOf(loop.cycle).map((line, k) => (
          <code key={k} className={k === loop.beat ? 'is-on' : undefined}>
            <Command line={line} />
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
    from: { name: 'Chat', detail: 'Release', chat: true },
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
    say: 'Pull up the automations docs.',
    runs: ['ouijit panel open browser localhost:4321/docs/automations/'],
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
              <code key={line}>
                <Command line={line} />
              </code>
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
