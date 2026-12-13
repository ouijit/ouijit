import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from '../../../ouijit-ui/components/terminal/Icon';
import { UserMessageView } from '../../../ouijit-ui/components/chat/ChatNodes';
import { ChatMarkdown } from '../../../ouijit-ui/components/chat/ChatMarkdown';
import { ManagedTasks } from '../../../ouijit-ui/components/chat/ManagedTasks';
import { WaitingCard } from '../../../ouijit-ui/components/chat/Waiting';
import type { FollowedFixture } from '../../../ouijit-ui/components/chat/types';
import { PREVIEW, PROJECT, HERO_NUMBERS, FLAKY, nameOf } from '../../demo/heroStories';

/**
 * An agent in Ouijit knows the app. Every row is one thing you can ask for:
 * what you say, the command the agent runs to do it, and the piece of the app
 * that answers. All of them are on screen at once, so the range reads at a
 * glance instead of over a playback.
 */
interface Phrase {
  say: string;
  runs: string[];
  does: ReactNode;
}

/** A panel tab, drawn as the app's PanelTabs draws one. */
function Tab({ icon, favicon, title, on = false }: { icon: string; favicon?: string; title: string; on?: boolean }) {
  return (
    <span
      className={`h-7 min-w-0 flex items-center gap-1.5 pl-2 pr-1 rounded-md text-[13px] ${
        on ? 'bg-ink/[0.1] text-ink/90' : 'bg-ink/[0.04] text-ink/55'
      }`}
    >
      {favicon ? (
        <img src={favicon} alt="" className="w-3.5 h-3.5 shrink-0 rounded-[3px] object-contain" />
      ) : (
        <Icon name={icon} className={`w-3.5 h-3.5 shrink-0 ${on ? 'text-ink/70' : 'text-ink/40'}`} />
      )}
      <span className="min-w-0 truncate">{title}</span>
      <span
        className={`w-5 h-5 shrink-0 flex items-center justify-center rounded-full [&>svg]:w-3 [&>svg]:h-3 ${
          on ? 'opacity-70' : 'opacity-40'
        }`}
      >
        <Icon name="x" />
      </span>
    </span>
  );
}

function Tabs({ children, under }: { children: ReactNode; under?: ReactNode }) {
  return (
    <div className="ct-phrase-panel">
      <div className="flex items-center gap-1">{children}</div>
      {under}
    </div>
  );
}

const STARTED: FollowedFixture[] = HERO_NUMBERS.map((n, i) => ({
  kind: 'task',
  key: `t${n}`,
  name: nameOf(n),
  project: PROJECT.name,
  status: 'in_progress',
  state: 'thinking',
  usage: { used: [38_000, 52_000, 47_000, 29_000][i], window: 200_000 },
}));

const PHRASES: Phrase[] = [
  {
    say: 'Show me the 1.12 page.',
    runs: ['ouijit panel open browser localhost:4321/1.12'],
    does: (
      <Tabs>
        <Tab icon="file-text" title="plan.md" />
        <Tab icon="globe-simple" favicon={PREVIEW.favicon} title={PREVIEW.title} on />
      </Tabs>
    ),
  },
  {
    say: 'Run the tests.',
    runs: ['ouijit panel open script test'],
    does: (
      <Tabs
        under={
          <pre className="ct-phrase-out">
            {' Test Files  '}
            <b>46 passed</b>
            {' (46)\n      Tests  '}
            <b>412 passed</b>
            {' (412)'}
          </pre>
        }
      >
        <Tab icon="terminal" title="test" on />
      </Tabs>
    ),
  },
  {
    say: 'Where did the double spawn come from?',
    runs: ['ouijit link diff src/services/taskStartService.ts:403'],
    does: (
      <div className="ct-phrase-said">
        <ChatMarkdown text="The CLI skipped the check the board makes before it starts a task. The fix is at [taskStartService.ts:403](#)." />
      </div>
    ),
  },
  {
    say: 'Split the 1.12 list into tasks and start them.',
    runs: [`ouijit task create-and-start "${nameOf(HERO_NUMBERS[0])}"`, '… and three more'],
    does: (
      <div className="ct-phrase-tasks">
        <ManagedTasks items={STARTED} open />
      </div>
    ),
  },
  {
    say: 'Have the cleanup fix check the other tests too.',
    runs: ['ouijit chat send T-14 "Check the other integration tests for the same afterEach."'],
    does: (
      <UserMessageView
        text="Check the other integration tests for the same afterEach."
        from={{ name: 'Chat', detail: nameOf(FLAKY), chat: true }}
      />
    ),
  },
  {
    say: 'Install the browsers the tests need.',
    runs: ['ouijit ask run -- npx playwright install chromium'],
    does: (
      <WaitingCard
        item={{
          id: 'ask',
          asker: nameOf(FLAKY),
          command: 'npx playwright install chromium',
          sandboxed: true,
        }}
      />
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
              <code key={line} className={line.startsWith('…') ? 'is-more' : undefined}>
                {line}
              </code>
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
