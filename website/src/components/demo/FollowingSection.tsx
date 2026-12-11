import { ChatView } from '../../ouijit-ui/components/chat/ChatView';
import type { ChatFixtureNode, FollowedFixture } from '../../ouijit-ui/components/chat/types';
import { TerminalCardView } from '../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderView, TerminalHeaderName } from '../../ouijit-ui/components/terminal/TerminalHeaderView';
import { useTheaterLoop, BeatDots } from './theaterLoop';
import { MockScale } from './MockScale';
import { DeskWash } from './DeskWash';
import { DEFAULT_CONCEPT } from './chatConcepts';

const concept = DEFAULT_CONCEPT;
const [FOCUS_NAME, DONE_NAME] = [concept.names[concept.focus], concept.names[concept.done]];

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

const [userNode, workNode, startedNode, wakeNode, finishedNode] = concept.homeNodes;

const FOLLOW_UP = 'Also keep the map centred on the pinch point while it zooms.';

const TASK_NODES: ChatFixtureNode[] = [
  { kind: 'user', id: 'u1', text: 'Tiles flicker every time you zoom the trail map. Find out why and fix it.' },
  {
    kind: 'work',
    id: 'w1',
    ms: 96_000,
    steps: [
      { tool: 'read', title: 'src/map/TrailMap.tsx' },
      { tool: 'search', title: 'TileLayer' },
      { tool: 'edit', title: 'src/map/TrailMap.tsx', added: 3, removed: 5 },
      { tool: 'edit', title: 'src/map/TrailMap.test.tsx', added: 28, removed: 0 },
      { tool: 'command', title: 'npm test -- map' },
      { tool: 'command', title: 'git commit -m "Keep one tile layer across zoom steps"' },
    ],
  },
  {
    kind: 'said',
    id: 'a1',
    text: 'Fixed in `a91c3e0`. `<TileLayer key={zoom}>` remounted the layer on every zoom step, so each step refetched 38 tiles and blanked the map for ~180 ms. One layer now: 6 requests a step. 31 passed.',
  },
];

function following(finished: boolean): FollowedFixture[] {
  return concept.names.map((name, i) => {
    const done = finished && i === concept.done;
    return {
      kind: 'task',
      key: `t${concept.numbers[i]}`,
      name,
      project: concept.project.name,
      status: done ? 'in_review' : 'in_progress',
      state: done ? 'unread' : 'thinking',
      usage: { used: [38_000, 52_000, 47_000][i], window: 200_000 },
    };
  });
}

/** Chat's page while three tasks run: one finishes and Chat says so, then another asks. */
export function FollowingSection() {
  const { rootRef, p, t, active, seek, paused, pauseAt, play } = useTheaterLoop(BEAT_KEYS, BEAT_MS);
  const wake = p('wake');
  const ask = p('ask');
  const task = p('task');
  const finishedText = finishedNode.kind === 'said' ? finishedNode.text.replace(' Opened the trail page so you can try it.', '') : '';

  const homeNodes: ChatFixtureNode[] = [userNode, workNode, startedNode];
  if (wake > 0.15) homeNodes.push(wakeNode);
  if (wake > 0.3) homeNodes.push({ kind: 'said', id: 'a2', text: finishedText, revealedChars: upTo(finishedText, (wake - 0.3) / 0.6).length });

  const onTask = task > 0.1;

  return (
    <div>
      <h2 className="plan-v-headline">Follow from one place</h2>
      <div ref={rootRef} className="review-theater">
        <div className="plan-desk desk-wash" style={{ width: '100%' }}>
          <DeskWash style={{ '--wash': 'var(--wash-iris)', opacity: 0.9 } as React.CSSProperties} />
          <MockScale width={STAGE_WIDTH}>
            <div className="relative" style={{ height: STAGE_HEIGHT }}>
              <div
                className="absolute inset-0 glass-bevel rounded-[14px] overflow-hidden border border-bezel-panel flex flex-col transition-opacity duration-300"
                style={{ background: 'var(--color-background)', boxShadow: 'var(--shadow-panel)', opacity: onTask ? 0 : 1 }}
              >
                <div className="h-12 shrink-0 flex items-center px-5 text-[14px] font-semibold text-text-primary">
                  {concept.chatTitle}
                </div>
                <ChatView
                  surface="page"
                  nodes={homeNodes}
                  following={following(wake > 0.15)}
                  followingOpen
                  waiting={ask > 0.15 ? [{ id: 'ask1', asker: FOCUS_NAME, command: concept.ask }] : []}
                  composer={{ usage: { used: 24_000, window: 200_000 } }}
                />
              </div>
              <div
                className="absolute inset-0 flex flex-col transition-opacity duration-300"
                style={{ opacity: onTask ? 1 : 0, pointerEvents: onTask ? undefined : 'none' }}
              >
                <TerminalCardView isActive>
                  <TerminalHeaderView status="ready" isActive nameContent={<TerminalHeaderName label={DONE_NAME} />} />
                  <ChatView
                    nodes={TASK_NODES}
                    composer={{ typed: upTo(FOLLOW_UP, (task - 0.25) / 0.5), usage: { used: 52_000, window: 200_000 } }}
                  />
                </TerminalCardView>
              </div>
            </div>
          </MockScale>
        </div>
        <div className="beat-row">
          {CAPTIONS.map((c, i) => (
            <button type="button" key={c.title} className={i === active ? 'is-active' : undefined} onClick={() => seek(i)}>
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
