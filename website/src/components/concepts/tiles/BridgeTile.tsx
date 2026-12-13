import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { UserMessageView } from '../../../ouijit-ui/components/chat/ChatNodes';
import { ManagedTasks } from '../../../ouijit-ui/components/chat/ManagedTasks';
import { WaitingCard } from '../../../ouijit-ui/components/chat/Waiting';
import type { FollowedFixture } from '../../../ouijit-ui/components/chat/types';
import {
  MockDiffPanel,
  MockTabbedPanel,
  PlanBody,
  PreviewBody,
  ShellBody,
  type PanelTabFixture,
} from '../../demo/MockPanels';
import { CHAT_TITLE, HERO, PLAN, PREVIEW, PROJECT, SPAWN, HERO_NUMBERS, FLAKY, nameOf } from '../../demo/heroStories';

/**
 * An agent in Ouijit knows the app. Every row is one thing you can ask for:
 * what you say, the command the agent runs to do it, and the piece of the app
 * that answers. All of them are on screen at once, so the range reads at a
 * glance instead of over a playback.
 */
interface Phrase {
  say: string;
  runs: string[];
  /** A plain line under the command, for what the command alone does not say. */
  note?: string;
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

/* The fix, from the line above it: the link lands on 403, so that is where the diff is cut. */
const FIX_FILE = HERO.tasks[SPAWN].diff!.files[0];
const FIX = {
  files: [{ ...FIX_FILE, hunks: FIX_FILE.hunks.map((h) => ({ ...h, lines: h.lines.slice(3) })) }],
};

const STARTED: FollowedFixture[] = HERO_NUMBERS.map((n, i) => ({
  kind: 'task',
  key: `t${n}`,
  name: nameOf(n),
  project: PROJECT.name,
  status: 'in_progress',
  state: 'thinking',
  usage: { used: [38_000, 52_000, 47_000, 29_000][i], window: 200_000 },
}));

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

const PHRASES: Phrase[] = [
  {
    say: 'Show me the 1.12 page.',
    runs: ['ouijit panel open browser localhost:4321/1.12'],
    does: (
      <Piece height={230}>
        <MockTabbedPanel tabs={[PLAN_TAB, PAGE_TAB]} active="page" />
      </Piece>
    ),
  },
  {
    say: 'Run the tests.',
    runs: ['ouijit panel open script test'],
    does: (
      <Piece height={176}>
        <MockTabbedPanel tabs={[PLAN_TAB, PAGE_TAB, TEST_TAB]} active="test" />
      </Piece>
    ),
  },
  {
    say: 'Take me to the fix for the double spawn.',
    runs: ['ouijit link diff src/services/taskStartService.ts:403'],
    note: 'It replies with a link. Click it and the diff opens on that line.',
    does: (
      <Piece height={262} className="ct-phrase-diff">
        <MockDiffPanel fixture={FIX} compact onClose={() => {}} />
      </Piece>
    ),
  },
  {
    say: 'Split the 1.12 list into tasks and start them.',
    runs: [`ouijit task create-and-start "${nameOf(HERO_NUMBERS[0])}"`],
    note: 'And three more.',
    does: (
      <Piece className="pt-3 pb-1.5">
        <ManagedTasks items={STARTED} open />
      </Piece>
    ),
  },
  {
    say: 'Have the cleanup fix check the other tests too.',
    runs: ['ouijit chat send T-14 "Check the other integration tests for the same afterEach."'],
    does: (
      <Piece className="px-4 py-3.5">
        <UserMessageView
          text="Check the other integration tests for the same afterEach."
          from={{ name: 'Chat', detail: CHAT_TITLE, chat: true }}
        />
      </Piece>
    ),
  },
  {
    say: 'Install the browsers the tests need.',
    runs: ['ouijit ask run -- npx playwright install chromium'],
    does: (
      <Piece className="p-3">
        <WaitingCard
          item={{
            id: 'ask',
            asker: nameOf(FLAKY),
            command: 'npx playwright install chromium',
            sandboxed: true,
          }}
        />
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
    note: 'Then it keeps going on its own. Tasks in review run the script you set for that step, and the agent that got the failures reports back when they pass.',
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
            {p.note && <span className="ct-phrase-note">{p.note}</span>}
          </div>
          <div className="ct-phrase-does" inert>
            {p.does}
          </div>
        </div>
      ))}
    </div>
  );
}
