import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChatView } from '../../../ouijit-ui/components/chat/ChatView';
import type { ChatFixtureNode, FollowedFixture } from '../../../ouijit-ui/components/chat/types';
import { MockTabbedPanel, PlanBody, PreviewBody, ShellBody, type PanelTabFixture } from '../../demo/MockPanels';
import { PLAN, PREVIEW, PROJECT, HERO_NUMBERS, FLAKY, nameOf } from '../../demo/heroStories';

/**
 * An agent in Ouijit knows the app: you ask in plain words, it runs the CLI,
 * and the app does the thing. Each ask is one exchange in a chat, with the
 * command it ran folded open under your message and whatever it opened shown
 * in the panel beside the chat.
 */
interface Ask {
  /** What you say. */
  ask: string;
  /** What the agent runs to do it. */
  commands: string[];
  /** What it says back, as markdown. */
  reply: string;
  /** The tab it opens or brings forward, if any. */
  tab?: 'plan' | 'page' | 'tests';
  /** Tasks it is following once this is done. */
  following?: 'thinking' | 'mixed';
}

const ASKS: Ask[] = [
  {
    ask: 'Split the 1.12 list into tasks and start them.',
    commands: HERO_NUMBERS.map((n) => `ouijit task create-and-start "${nameOf(n)}" --run-hook`),
    reply: 'Started four tasks, each in its own worktree. I’m following all of them.',
    tab: 'plan',
    following: 'thinking',
  },
  {
    ask: 'How is the cleanup fix going?',
    commands: ['ouijit chat read capture-chat-14'],
    reply:
      '**Fix the flaky worktree cleanup test** found the cause: three tests removed their tmpdir before pruning the worktree. It’s 22 runs into a 30-run check, all passing.',
    following: 'thinking',
  },
  {
    ask: 'Have it check the other integration tests too.',
    commands: ['ouijit chat send capture-chat-14 "Check the other integration tests for the same afterEach."'],
    reply: 'Sent. It read the message and is going through them now.',
    following: 'thinking',
  },
  {
    ask: 'Show me the 1.12 page.',
    commands: ['ouijit panel open browser http://localhost:4321/1.12/'],
    reply: 'It’s open beside us.',
    tab: 'page',
    following: 'mixed',
  },
  {
    ask: 'Run the tests.',
    commands: ['ouijit panel open script test'],
    reply: 'All 412 pass, in 38 seconds.',
    tab: 'tests',
    following: 'mixed',
  },
  {
    ask: 'Where did the double spawn come from?',
    commands: ['ouijit link diff src/services/taskStartService.ts:403'],
    reply:
      'The CLI path skipped the check the board makes before it starts a task. The fix is here: [taskStartService.ts:403](ouijit://ouijit/tasks/13/diff/src/services/taskStartService.ts:403)',
    following: 'mixed',
  },
];

const TESTS = ` RUN  v3.2.4  ~/dev/ouijit

 ✓ src/__tests__/taskLifecycle.test.ts (38)
 ✓ src/__tests__/worktree.test.ts (27)
 ✓ src/__tests__/renderer/taskStartService.test.tsx (12)
 ✓ src/__tests__/chat/chatSession.test.ts (64)
 ✓ src/__tests__/cli/commands.test.ts (91)
 …

 Test Files  46 passed (46)
      Tests  412 passed (412)
   Duration  38.21s`;

const TABS: Record<NonNullable<Ask['tab']>, PanelTabFixture> = {
  plan: { key: 'plan', icon: 'file-text', title: PLAN.filename, body: <PlanBody fixture={PLAN} /> },
  page: {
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
              className="absolute inset-0 w-full h-full border-0"
            />
          ),
        }}
      />
    ),
  },
  tests: { key: 'tests', icon: 'terminal', title: 'test', body: <ShellBody>{TESTS}</ShellBody> },
};
const TAB_ORDER: NonNullable<Ask['tab']>[] = ['plan', 'page', 'tests'];

/* An exchange arrives in three steps: your message, the command, the reply. */
const STEP_MS = [500, 1100];
const HOLD_MS = 4200;

function following(state: Ask['following']): FollowedFixture[] {
  if (!state) return [];
  return HERO_NUMBERS.map((n, i) => {
    const done = state === 'mixed' && i % 3 === 0;
    return {
      kind: 'task',
      key: `t${n}`,
      name: nameOf(n),
      project: PROJECT.name,
      status: done ? 'in_review' : 'in_progress',
      state: done ? 'unread' : 'thinking',
      usage: { used: [38_000, 52_000, 47_000, 29_000][i], window: 200_000 },
    };
  });
}

function Frame({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`glass-bevel relative flex flex-col rounded-[14px] border border-bezel-panel overflow-hidden ${className}`}
      style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-panel)' }}
    >
      {children}
    </div>
  );
}

export default function BridgeTile() {
  const [active, setActive] = useState(0);
  const [step, setStep] = useState(2);
  const [auto, setAuto] = useState(true);
  const [visible, setVisible] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const reduced = useRef(false);

  useEffect(() => {
    reduced.current = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const select = (i: number, byHand: boolean) => {
    if (byHand) setAuto(false);
    setActive(i);
    setStep(reduced.current ? 2 : 0);
  };

  useEffect(() => {
    if (!visible) return;
    if (step < 2) {
      const t = setTimeout(() => setStep(step + 1), STEP_MS[step]);
      return () => clearTimeout(t);
    }
    if (!auto || reduced.current) return;
    const t = setTimeout(() => select((active + 1) % ASKS.length, false), HOLD_MS);
    return () => clearTimeout(t);
  }, [visible, step, auto, active]);

  const ask = ASKS[active];
  const nodes: ChatFixtureNode[] = [
    { kind: 'user', id: `u${active}`, text: ask.ask },
    ...(step >= 1
      ? [
          {
            kind: 'work' as const,
            id: `w${active}`,
            ms: 2000 + ask.commands.length * 900,
            open: true,
            steps: ask.commands.map((title) => ({ tool: 'command' as const, title })),
          },
        ]
      : []),
    ...(step >= 2 ? [{ kind: 'said' as const, id: `s${active}`, text: ask.reply }] : []),
  ];

  /* Tabs open as the asks reach them and stay open; the newest one asked for is in front. */
  const reached = (i: number) => i < active || (i === active && step >= 2);
  const opened = TAB_ORDER.filter((key) => ASKS.some((a, i) => a.tab === key && reached(i)));
  const front = [...ASKS.keys()].reverse().find((i) => ASKS[i].tab && reached(i));
  const frontKey = front === undefined ? undefined : ASKS[front].tab;
  /* Before the first ask lands, the last scene's tasks are not there yet. */
  const followed = following(reached(active) ? ask.following : active === 0 ? undefined : ASKS[active - 1].following);

  return (
    <div className="ct-bridge">
      <ol className="ct-bridge-asks">
        {ASKS.map((a, i) => (
          <li key={a.ask} className={i === active ? 'is-on' : undefined}>
            <button type="button" onClick={() => select(i, true)} aria-pressed={i === active}>
              {a.ask}
            </button>
          </li>
        ))}
      </ol>
      {/* Observed here: the root is display: contents and has no box to intersect. */}
      <div ref={root} className="ct-bridge-stage" aria-hidden="true">
        <Frame className="ct-bridge-chat">
          <ChatView
            key={active}
            surface="page"
            nodes={nodes}
            following={followed}
            composer={{ usage: { used: 31_000, window: 200_000 }, busy: step < 2 }}
          />
        </Frame>
        <Frame className="ct-bridge-panel">
          {opened.length > 0 && frontKey ? (
            <div className="relative flex-1 min-h-0">
              <MockTabbedPanel tabs={opened.map((key) => TABS[key])} active={frontKey} />
            </div>
          ) : (
            <div className="ct-bridge-empty" />
          )}
        </Frame>
      </div>
    </div>
  );
}
