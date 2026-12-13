import { ChatView } from '../../ouijit-ui/components/chat/ChatView';
import type { ChatFixtureNode, FollowedFixture } from '../../ouijit-ui/components/chat/types';
import { TerminalCardView } from '../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderView, TerminalHeaderName } from '../../ouijit-ui/components/terminal/TerminalHeaderView';
import { useTheaterLoop, BeatDots } from './theaterLoop';
import { MockScale } from './MockScale';
import { DeskWash } from './DeskWash';
import {
  ASK_PROMPT,
  CHAT_TITLE,
  RELEASE,
  FLAKY,
  HERO,
  HERO_NUMBERS,
  PROJECT,
  STARTED_ALL,
  STARTED_SAID,
  nameOf,
} from './heroStories';

const ASKER = nameOf(RELEASE);
const ASK_COMMAND = 'npx playwright install chromium';

const BEAT_KEYS = ['wake', 'ask', 'task'] as const;
const CAPTIONS = [
  {
    title: 'Hear when a task needs you',
    body: 'Chat follows every task it starts. When one finishes a turn or is waiting on you, Chat tells you what changed, so you can leave the tabs alone.',
  },
  {
    title: 'Approve what leaves the sandbox',
    body: 'An agent that needs a command run outside its sandbox shows you the exact command in the chat and waits. Run it privately and the agent sees only whether it worked.',
  },
  {
    title: 'Talk to any task directly',
    body: 'Every task is its own chat with its agent. Open one to change course, or switch it to a terminal running the agent’s own CLI.',
  },
];
const BEAT_MS = 5200;

const STAGE_WIDTH = 1088;
const STAGE_HEIGHT = 560;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const upTo = (text: string, p: number) => text.slice(0, Math.round(text.length * clamp01(p)));

const WAKE: ChatFixtureNode = {
  kind: 'wake',
  id: 'k1',
  notes: [{ kind: 'event', text: `${nameOf(FLAKY)} finished its turn` }],
};
const FINISHED =
  '**Fix the flaky worktree cleanup test** is in review. `afterEach` removed the tmpdir while git still had the worktree registered; it prunes first now, and 30 of 30 runs pass. The other three are still running.';

const FOLLOW_UP = 'Check the other integration tests for the same afterEach.';

function following(finished: boolean): FollowedFixture[] {
  return HERO_NUMBERS.map((n, i) => {
    const done = finished && n === FLAKY;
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

/** Chat's page while four tasks run: one finishes and Chat says so, then another asks. */
export function FollowingSection() {
  const { rootRef, p, t, active, seek, paused, pauseAt, play } = useTheaterLoop(BEAT_KEYS, BEAT_MS);
  const wake = p('wake');
  const ask = p('ask');
  const task = p('task');

  const homeNodes: ChatFixtureNode[] = [ASK_PROMPT, STARTED_ALL, STARTED_SAID];
  if (wake > 0.15) homeNodes.push(WAKE);
  if (wake > 0.3)
    homeNodes.push({
      kind: 'said',
      id: 'a2',
      text: FINISHED,
      revealedChars: upTo(FINISHED, (wake - 0.3) / 0.6).length,
    });

  const onTask = task > 0.1;

  return (
    <div>
      <h2 className="plan-v-headline">Follow from one place</h2>
      <div ref={rootRef} className="review-theater">
        <div className="plan-desk desk-wash" style={{ width: '100%' }}>
          <DeskWash style={{ '--wash': 'var(--wash-iris)', opacity: 0.9 } as React.CSSProperties} />
          <MockScale width={STAGE_WIDTH}>
            <div
              className="relative pointer-events-none select-none"
              aria-hidden="true"
              style={{ height: STAGE_HEIGHT }}
            >
              <div
                className="absolute inset-0 glass-bevel rounded-[14px] overflow-hidden border border-bezel-panel flex flex-col transition-opacity duration-300"
                style={{
                  background: 'var(--color-background)',
                  boxShadow: 'var(--shadow-panel)',
                  opacity: onTask ? 0 : 1,
                }}
              >
                <div className="h-12 shrink-0 flex items-center px-5 text-[14px] font-semibold text-text-primary">
                  {CHAT_TITLE}
                </div>
                <ChatView
                  surface="page"
                  nodes={homeNodes}
                  following={following(wake > 0.15)}
                  followingOpen
                  waiting={ask > 0.15 ? [{ id: 'ask1', asker: ASKER, command: ASK_COMMAND }] : []}
                  composer={{ usage: { used: 24_000, window: 200_000 } }}
                />
              </div>
              <div
                className="absolute inset-0 flex flex-col transition-opacity duration-300"
                style={{ opacity: onTask ? 1 : 0 }}
              >
                <TerminalCardView isActive>
                  <TerminalHeaderView
                    status="ready"
                    isActive
                    nameContent={<TerminalHeaderName label={nameOf(FLAKY)} />}
                  />
                  <ChatView
                    nodes={HERO.tasks[FLAKY].nodes}
                    composer={{ typed: upTo(FOLLOW_UP, (task - 0.25) / 0.5), usage: { used: 52_000, window: 200_000 } }}
                  />
                </TerminalCardView>
              </div>
            </div>
          </MockScale>
        </div>
        <div className="beat-row">
          {CAPTIONS.map((c, i) => (
            <button
              type="button"
              key={c.title}
              className={i === active ? 'is-active' : undefined}
              onClick={() => seek(i)}
            >
              <h3>{c.title}</h3>
              <p>{c.body}</p>
            </button>
          ))}
        </div>
        <BeatDots
          progress={clamp01(t / BEAT_KEYS.length)}
          paused={paused}
          onPauseAt={(f) => pauseAt(f * BEAT_KEYS.length)}
          onPlay={play}
        />
      </div>
    </div>
  );
}
