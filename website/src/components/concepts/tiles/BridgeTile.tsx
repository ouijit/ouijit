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
import { KanbanPrBadgeView } from '../../../ouijit-ui/components/kanban/KanbanPrBadgeView';
import { Icon } from '../../../ouijit-ui/components/terminal/Icon';
import { KanbanCardView } from '../../../ouijit-ui/components/kanban/KanbanCardView';
import { DEFAULT_DISPLAY_STATE } from '../../../ouijit-ui/terminalDisplay';
import type { TaskWithWorkspace } from '../../../ouijit-ui/types';
import {
  FloatingPanel,
  MockTabbedPanel,
  PlanBody,
  PreviewBody,
  ShellBody,
  type PanelTabFixture,
} from '../../demo/MockPanels';
import { CHAT_TITLE, PLAN, PREVIEW } from '../../demo/heroStories';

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

/* Six tasks at once, each a GitHub issue at a different point of the same
   road: implemented, then simplified and reviewed until both passes come back
   clean, then moved to review with a draft pull request. Every cycle the five
   commands run top to bottom: the next issue is picked off the queue and
   started, and the task furthest along is finished. Issues keep arriving, so
   it never ends. */
const ISSUES = [
  'Mouse reports are NaN after opening an Ouijit link',
  'Folded hunks reopen when I come back to a diff',
  'Markdown panels should render inline images',
  'codex subcommands are swallowed by the wrapper',
  'OSC 8 links are not clickable in terminals',
  'Panels should open split with the terminal',
  'Agent asks cover the wrong terminal card',
  'Links use the shell’s repo, not the terminal’s project',
  'Settings are hard to navigate',
];
const SLOTS = 6;
/** Which slot each cycle refills, so finished tasks don't march across the grid in a row. */
const SLOT_ORDER = [0, 4, 2, 3, 1, 5];
const BEATS = [500, 850, 900, 900, 900, 1050];
const TICKS = BEATS.length;
const FIRST_ISSUE = 412;
const FIRST_TASK = 17;
const FIRST_PR = 431;
/* Cards are counted from the first one on the grid, which started five cycles before the loop did. */
const issueOf = (k: number) => ISSUES[(((k + SLOTS) % ISSUES.length) + ISSUES.length) % ISSUES.length];
const numberOf = (k: number, first: number) => first + k + SLOTS - 1;
const ORDER = 'Implement it. Then /simplify and /code-review until both come back clean.';

interface Loop {
  cycle: number;
  beat: number;
}
const step = (l: Loop): Loop => (l.beat === TICKS - 1 ? { cycle: l.cycle + 1, beat: 0 } : { ...l, beat: l.beat + 1 });

/** Where the task that started in cycle `k` has got to. */
function progress(k: number, slot: number, { cycle, beat }: Loop) {
  const since = (cycle - k) * TICKS + beat - 2;
  const stage = Math.min(5, Math.floor((since + (slot % 3)) / TICKS));
  const inReview = since >= 5 * TICKS + 2;
  const fixes = 3 + (((k % 3) + 3) % 3);
  const line = inReview
    ? 'In Review'
    : [
        'Reading the issue',
        `Implementing · ${2 + (((k % 2) + 2) % 2)} files changed`,
        `/simplify · ${fixes} fixes`,
        '/code-review · 2 issues fixed',
        '/simplify · 1 fix',
        '/code-review · clean',
      ][stage];
  return { stage, inReview, pr: since >= 5 * TICKS + 3, line };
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
    const t = window.setTimeout(() => setLoop(step), BEATS[loop.beat]);
    return () => clearTimeout(t);
  }, [seen, onScreen, loop]);
  return loop;
}

function LoopStage({ loop }: { loop: Loop }) {
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = stage.current;
    const frame = el?.parentElement;
    if (!el || !frame) return;
    const fit = () =>
      el.style.setProperty('--lz', String(Math.min(1.2, frame.clientWidth / parseFloat(getComputedStyle(el).width))));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(frame);
    return () => ro.disconnect();
  }, []);

  const { cycle, beat } = loop;
  /* The issue the cycle picks up is in the queue until the second command starts its task. */
  const head = beat >= 2 ? cycle + 1 : cycle;
  const newest = beat >= 5 ? cycle - 5 : cycle - 6;
  return (
    <div ref={stage} className="ct-loop-stage">
      <div className="ct-loop-rail">
        <span className="ct-loop-rail-label">
          <Icon name="github-logo" className="w-3.5 h-3.5" />
          Assigned to you
        </span>
        <div className="ct-loop-run">
          {[0, 1, 2, 3].map((n) => {
            const k = head + n;
            return (
              <span
                key={k}
                className={`ct-loop-chip${k === cycle && beat === 1 ? ' is-on' : ''}`}
                style={{ '--at': n } as CSSProperties}
              >
                <Icon name="circle-dashed" className="w-3.5 h-3.5 shrink-0 text-vcs-added" />
                <span className="font-mono opacity-60">#{numberOf(k, FIRST_ISSUE)}</span>
                <span className="truncate">{issueOf(k)}</span>
              </span>
            );
          })}
        </div>
      </div>
      <div className="ct-loop-grid">
        {SLOT_ORDER.map((slot, p) => {
          /* The latest cycle that refilled this slot. */
          let k = cycle - ((((cycle - p) % SLOTS) + SLOTS) % SLOTS);
          if (k === cycle && beat < 2) k -= SLOTS;
          const at = progress(k, slot, loop);
          const task: TaskWithWorkspace = {
            taskNumber: numberOf(k, FIRST_TASK),
            name: issueOf(k),
            status: at.inReview ? 'in_review' : 'in_progress',
            branch: '',
            createdAt: '2026-12-08T09:00:00Z',
          };
          return (
            <div
              key={k}
              className={`ct-loop-task${at.inReview ? ' is-done' : ''}`}
              style={{ gridArea: `s${slot}`, '--stage': at.stage } as CSSProperties}
            >
              <KanbanCardView
                task={task}
                showBadge
                badge={<KanbanBadgeView taskNumber={task.taskNumber} />}
                prBadge={
                  at.pr ? (
                    <span className="ct-pop">
                      <KanbanPrBadgeView prNumber={numberOf(k, FIRST_PR)} />
                    </span>
                  ) : undefined
                }
                connectedDisplays={[
                  {
                    ...DEFAULT_DISPLAY_STATE,
                    ptyId: `loop-${k}`,
                    projectPath: '',
                    label: at.line,
                    status: at.inReview ? 'ready' : 'thinking',
                  },
                ]}
              />
              <span className="ct-loop-track" aria-hidden="true">
                {[0, 1, 2, 3, 4, 5].map((n) => (
                  <i key={n} className={at.inReview || n < at.stage ? 'is-past' : n === at.stage ? 'is-now' : ''} />
                ))}
              </span>
            </div>
          );
        })}
      </div>
      <div className="ct-loop-rail ct-loop-rail--out">
        <span className="ct-loop-rail-label">
          <Icon name="git-pull-request" className="w-3.5 h-3.5" />
          Draft PRs
          <span className="tabular-nums text-text-primary">{numberOf(newest, 9)}</span>
        </span>
        <div className="ct-loop-run">
          {[0, 1, 2, 3, 4, 5, 6].map((n) => {
            const k = newest - n;
            return (
              <span key={k} className="ct-loop-pr" style={{ '--at': n } as CSSProperties}>
                <KanbanPrBadgeView prNumber={numberOf(k, FIRST_PR)} />
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function LoopPhrase({ seen, i }: { seen: boolean; i: number }) {
  const row = useRef<HTMLDivElement>(null);
  const loop = useLoop(seen, row);
  const { cycle, beat } = loop;
  /* The commands name the issue being started and the task being finished this cycle. */
  const runs = [
    'gh issue list --assignee @me',
    `ouijit task create-and-start "#${numberOf(cycle, FIRST_ISSUE)} ${issueOf(cycle)}" --run-hook`,
    `ouijit chat send T-${numberOf(cycle, FIRST_TASK)} "${ORDER}"`,
    `ouijit task set-status ${numberOf(cycle - 5, FIRST_TASK)} in_review --run-hook`,
    'gh pr create --draft --fill',
  ];
  return (
    <div ref={row} className="ct-phrase" style={{ '--i': i } as CSSProperties}>
      <p className="ct-phrase-say">
        Take each GitHub issue assigned to me and start a task that implements it, then simplifies and reviews its own
        work until nothing is left. Move it to review and open a draft PR.
      </p>
      <div className="ct-phrase-runs ct-phrase-runs--live">
        {runs.map((line, k) => (
          <code key={k} className={k === beat - 1 ? 'is-on' : undefined}>
            {line}
          </code>
        ))}
      </div>
      <div className="ct-phrase-does" inert>
        <FloatingPanel>
          <div className="ct-loop-frame">
            <LoopStage loop={loop} />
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
