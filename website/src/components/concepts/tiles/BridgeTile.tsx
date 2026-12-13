import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChatTurns } from '../../../ouijit-ui/components/chat/ChatTurns';
import { ManagedTasks } from '../../../ouijit-ui/components/chat/ManagedTasks';
import type { ChatFixtureNode, FollowedFixture } from '../../../ouijit-ui/components/chat/types';
import { MockTabbedPanel, PlanBody, PreviewBody, ShellBody, type PanelTabFixture } from '../../demo/MockPanels';
import { CHAT_TITLE, PLAN, PREVIEW, PROJECT, HERO_NUMBERS, FLAKY, nameOf } from '../../demo/heroStories';

/**
 * An agent in Ouijit knows the app. Three asks, each reaching further than the
 * last: one thing opened for you, another agent steered, then a whole board
 * moved by one sentence. Each row is what you say, what the agent runs, and
 * the piece of the app that answers.
 */
interface Phrase {
  say: string;
  runs: string[];
  does: ReactNode;
}

/** A piece of the app's window: its surface, bevel and shadow, cut to the part that answers. */
function Piece({ children, height, className = '' }: { children: ReactNode; height?: number; className?: string }) {
  return (
    <div
      className="glass-bevel relative rounded-[14px] border border-bezel-panel overflow-hidden"
      style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-panel)', height }}
    >
      <div className={`relative ${height ? 'h-full' : ''} ${className}`}>{children}</div>
    </div>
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
const TESTS = ` ✓ src/__tests__/taskLifecycle.test.ts (38)
 ✓ src/__tests__/cli/commands.test.ts (91)
 …
 Test Files  46 passed (46)
      Tests  412 passed (412)
   Duration  38.21s`;
const TEST_TAB: PanelTabFixture = {
  key: 'test',
  icon: 'terminal',
  title: 'test',
  body: <ShellBody>{TESTS}</ShellBody>,
};

/* After the compound ask: three tasks moved to review, the one whose tests failed back at work. */
const SETTLED: FollowedFixture[] = HERO_NUMBERS.map((n, i) => {
  const failed = n === FLAKY;
  return {
    kind: 'task',
    key: `s${n}`,
    name: nameOf(n),
    project: PROJECT.name,
    status: failed ? 'in_progress' : 'in_review',
    state: failed ? 'thinking' : 'unread',
    usage: { used: [61_000, 88_000, 72_000, 44_000][i], window: 200_000 },
  };
});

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
  {
    say: 'When all four finish, run the tests on each. Send any failures back, move the rest to review and open the plan.',
    runs: [
      ...HERO_NUMBERS.map((n) => `ouijit script run test --task ${n}`),
      `ouijit chat send T-${FLAKY} "Two cleanup tests still fail. Output attached."`,
      `ouijit task bulk-set-status in_review ${HERO_NUMBERS.filter((n) => n !== FLAKY).join(' ')} --run-hook`,
      `ouijit panel open markdown ${PLAN.filename}`,
    ],
    does: (
      <div className="flex flex-col gap-3">
        <Piece className="pt-3 pb-1.5">
          <ManagedTasks items={SETTLED} open />
        </Piece>
        <Piece height={236}>
          <MockTabbedPanel tabs={[PLAN_TAB, PAGE_TAB, TEST_TAB]} active="plan" />
        </Piece>
      </div>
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
    </div>
  );
}
