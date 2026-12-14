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
import { TerminalHeaderView, TerminalHeaderName } from '../../../ouijit-ui/components/terminal/TerminalHeaderView';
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

/* Each turn is one GitHub issue: it is picked off the inbox, a task starts for
   it, its agent implements the fix and then simplifies and reviews its own
   work until both passes come back clean, the task moves to review and a draft
   pull request opens. Five commands, top to bottom, then the next issue; new
   ones keep arriving, so it never ends. */
interface Issue {
  title: string;
  label: string;
  files: [string, number, number][];
}
const ISSUES: Issue[] = [
  {
    title: 'Mouse reports are NaN after opening an Ouijit link',
    label: 'bug',
    files: [
      ['src/terminal/mouseReports.ts', 9, 4],
      ['src/__tests__/terminal/mouseReports.test.ts', 22, 0],
    ],
  },
  {
    title: 'Folded hunks reopen when I come back to a diff',
    label: 'bug',
    files: [
      ['src/stores/diffFoldStore.ts', 14, 3],
      ['src/components/diff/DiffHunk.tsx', 6, 5],
    ],
  },
  {
    title: 'Markdown panels should render inline images',
    label: 'feature',
    files: [
      ['src/components/panels/MarkdownBody.tsx', 31, 2],
      ['src/utils/markdownImages.ts', 18, 0],
    ],
  },
  {
    title: 'codex subcommands are swallowed by the wrapper',
    label: 'bug',
    files: [
      ['src/sandbox/wrapper.ts', 7, 6],
      ['src/__tests__/sandbox/wrapper.test.ts', 26, 0],
    ],
  },
  {
    title: 'OSC 8 links are not clickable in terminals',
    label: 'feature',
    files: [
      ['src/terminal/linkProvider.ts', 24, 1],
      ['src/terminal/osc8.ts', 37, 0],
    ],
  },
];
const FIRST_ISSUE = 412;
const FIRST_TASK = 17;
const FIRST_PR = 431;
const issueAt = (k: number) => ISSUES[k % ISSUES.length];
const ORDER = 'Implement it. Then /simplify and /code-review until both come back clean.';
/* The passes after the fix, as many as it takes: each finds less than the last. */
const PASSES = [
  '**/simplify** applied 4 fixes',
  '**/code-review** found 2 issues, fixed both',
  '**/simplify** applied 1 fix',
  '**/code-review** came back clean',
];

/** The beats of a turn: the command lit during each (1 to 5; 0 rests) and how long it holds. */
const BEATS: [number, number][] = [
  [0, 1100],
  [1, 1500],
  [2, 1500],
  [3, 1700],
  [3, 1200],
  [3, 1200],
  [3, 1100],
  [3, 1300],
  [4, 1500],
  [5, 2100],
];
const IMPLEMENTED = 4;
interface Loop {
  turn: number;
  beat: number;
}
const step = (l: Loop): Loop =>
  l.beat === BEATS.length - 1 ? { turn: l.turn + 1, beat: 0 } : { ...l, beat: l.beat + 1 };

/** Runs the loop while the row is on screen; under reduced motion it holds on a finished issue. */
function useLoop(seen: boolean, el: RefObject<HTMLElement | null>): Loop {
  const [loop, setLoop] = useState<Loop>({ turn: 0, beat: 0 });
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setLoop({ turn: 0, beat: BEATS.length - 1 });
    if (!el.current) return;
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting));
    io.observe(el.current);
    return () => io.disconnect();
  }, [el]);
  useEffect(() => {
    if (!seen || !onScreen) return;
    const t = window.setTimeout(() => setLoop(step), BEATS[loop.beat][1]);
    return () => clearTimeout(t);
  }, [seen, onScreen, loop]);
  return loop;
}

/** An issue in the inbox, as the app's Issues tab lists it; once picked up it shows its task and pull request. */
function IssueRow({ k, active, task, pr }: { k: number; active: boolean; task?: number; pr?: number }) {
  const issue = issueAt(k);
  return (
    <div className={`ct-issue px-4 py-2 flex flex-col gap-0.5 ${active ? 'bg-ink/[0.07]' : ''}`}>
      <span className="truncate text-[14px] text-text-primary">{issue.title}</span>
      <span className="flex items-center gap-2 min-w-0 h-[22px] text-[12px] text-text-tertiary">
        <Icon name="circle-dashed" className="w-3.5 h-3.5 shrink-0 text-vcs-added" />
        <span className="font-mono">#{FIRST_ISSUE + k}</span>
        <span className="truncate">{issue.label}</span>
        <span className="ml-auto flex items-center gap-1.5 shrink-0">
          {task != null && (
            <span className="ct-pop">
              <KanbanBadgeView taskNumber={task} />
            </span>
          )}
          {pr != null && (
            <span className="ct-pop">
              <KanbanPrBadgeView prNumber={pr} />
            </span>
          )}
        </span>
      </span>
    </div>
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

  const { turn, beat } = loop;
  const phase = BEATS[beat][0];
  const issue = issueAt(turn);
  const task = FIRST_TASK + turn;
  const pr = FIRST_PR + turn;

  const nodes: ChatFixtureNode[] = [];
  if (phase === 2) nodes.push({ kind: 'working', id: 'setup', phrase: 'Setting up its worktree', ms: 2_000 });
  if (phase >= 3)
    nodes.push({ kind: 'user', id: 'order', text: ORDER, from: { name: 'Chat', detail: CHAT_TITLE, chat: true } });
  if (beat === 3) nodes.push({ kind: 'working', id: 'impl', phrase: `Reading ${issue.files[0][0]}`, ms: 14_000 });
  if (beat >= IMPLEMENTED)
    nodes.push({
      kind: 'work',
      id: 'fix',
      ms: 96_000,
      steps: issue.files.map(([title, added, removed]) => ({ tool: 'edit', title, added, removed })),
    });
  PASSES.forEach((text, n) => {
    if (beat >= IMPLEMENTED + n) nodes.push({ kind: 'said', id: `pass${n}`, text });
  });
  if (beat >= IMPLEMENTED && beat < IMPLEMENTED + PASSES.length - 1)
    nodes.push({ kind: 'working', id: 'next', phrase: beat % 2 ? '/simplify' : '/code-review', ms: 31_000 });

  return (
    <div ref={card} className="ct-loop-card">
      <div className="ct-loop-inbox">
        <nav className="flex items-center gap-4 pane-ledge h-11 px-4 shrink-0 text-[13px] font-medium">
          <span className="text-text-tertiary">Pull requests</span>
          <span className="self-stretch flex items-center gap-1.5 border-b-2 border-accent text-text-primary">
            Issues <span className="opacity-50 tabular-nums">4</span>
          </span>
        </nav>
        <div className="px-4 pt-3 pb-1 text-[12px] text-text-tertiary">Assigned to you</div>
        {/* Keyed by issue, so the one that is done leaves and the rest move up. */}
        <div className="ct-issues">
          {[0, 1, 2, 3].map((slot) => {
            const k = turn + slot;
            const mine = slot === 0;
            return (
              <IssueRow
                key={k}
                k={k}
                active={mine && phase >= 1}
                task={mine && phase >= 2 ? task : undefined}
                pr={mine && phase >= 5 ? pr : undefined}
              />
            );
          })}
        </div>
      </div>
      <div className="pane-seam relative w-px shrink-0" />
      <div className="ct-loop-task">
        {phase >= 2 && (
          <div key={task} className="ct-loop-turn">
            <TerminalHeaderView
              status={beat >= IMPLEMENTED + PASSES.length - 1 ? 'ready' : 'thinking'}
              isActive
              nameContent={<TerminalHeaderName label={issue.title} />}
            />
            <div className="ct-loop-chat">
              <ChatTurns nodes={nodes} />
              {phase >= 4 && (
                <div className="ct-loop-moved ct-pop">
                  <Icon name="check-circle" className="w-4 h-4 text-vcs-added" />
                  Moved to In Review
                  {phase >= 5 && (
                    <span className="ct-pop flex items-center gap-2">
                      · draft pull request <KanbanPrBadgeView prNumber={pr} />
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function LoopPhrase({ seen, i }: { seen: boolean; i: number }) {
  const row = useRef<HTMLDivElement>(null);
  const loop = useLoop(seen, row);
  const phase = BEATS[loop.beat][0];
  const task = FIRST_TASK + loop.turn;
  const runs = [
    'gh issue list --assignee @me',
    `ouijit task create-and-start "#${FIRST_ISSUE + loop.turn} ${issueAt(loop.turn).title}" --run-hook`,
    `ouijit chat send T-${task} "${ORDER}"`,
    `ouijit task set-status ${task} in_review --run-hook`,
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
          <code key={k} className={k === phase - 1 ? 'is-on' : undefined}>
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
