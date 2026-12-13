import { useEffect, useState, type ReactNode } from 'react';
import { TerminalCardView } from '../../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderView, TerminalHeaderName } from '../../../ouijit-ui/components/terminal/TerminalHeaderView';
import { ChatView } from '../../../ouijit-ui/components/chat/ChatView';
import { BranchLabel } from '../../demo/stackParts';
import type { FollowedFixture } from '../../../ouijit-ui/components/chat/types';
import { HERO, ASK_PROMPT, STARTED_ALL, STARTED_SAID, CHAT_TITLE, SPAWN, FLAKY, RELEASE, README, PROJECT, nameOf } from '../../demo/heroStories';

/** The app's floating panel: bevelled glass on terminal-bg. */
function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`glass-bevel relative flex flex-col rounded-[14px] border border-bezel-panel overflow-hidden ${className}`}
      style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-panel)' }}
    >
      {children}
    </div>
  );
}

/* ─── Follow: Chat with the work it is following ─────────────────── */

/* The scene plays once as a short story: four tasks at work, two come back
   one after the other with Chat saying what changed, then a third stops to
   ask for a command outside its sandbox. It holds there, waiting on you. */
const FOLLOWED = [SPAWN, FLAKY, RELEASE, README];
const BEATS = [1500, 1900, 2100];
const REPORTS = [HERO.homeNodes[3], HERO.homeNodes[4]];
const DONE_AT: Record<number, number> = { [SPAWN]: 1, [FLAKY]: 2 };

export function FollowScene() {
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setBeat(BEATS.length);
    if (beat >= BEATS.length) return;
    const t = window.setTimeout(() => setBeat(beat + 1), BEATS[beat]);
    return () => clearTimeout(t);
  }, [beat]);

  const following: FollowedFixture[] = FOLLOWED.map((n) => {
    const done = DONE_AT[n] !== undefined && beat >= DONE_AT[n];
    return {
      kind: 'task',
      key: `t${n}`,
      name: nameOf(n),
      project: PROJECT.name,
      status: done ? 'in_review' : 'in_progress',
      state: done ? 'unread' : 'thinking',
      usage: { used: 41_000, window: 200_000 },
    };
  });

  return (
    <Panel className="ct-follow-panel">
      <div className="h-12 shrink-0 flex items-center px-5 text-[14px] font-semibold text-text-primary">{CHAT_TITLE}</div>
      <ChatView
        surface="page"
        nodes={[ASK_PROMPT, STARTED_ALL, STARTED_SAID, ...REPORTS.slice(0, Math.min(beat, 2))]}
        following={following}
        followingOpen
        waiting={beat >= 3 ? [{ id: 'ask1', asker: nameOf(RELEASE), command: 'npx playwright install chromium', sandboxed: true }] : []}
        composer={{ usage: { used: 24_000, window: 200_000 } }}
      />
    </Panel>
  );
}

/* ─── Sandbox: a task's agent, held to its worktree ──────────────── */

export function SandboxScene() {
  return (
    <div style={{ width: 760, height: 620 }}>
      <TerminalCardView isActive>
        <TerminalHeaderView
          status="thinking"
          sandboxed
          isActive
          nameContent={<TerminalHeaderName label={nameOf(FLAKY)} />}
          branchContent={<BranchLabel branch="fix-the-flaky-worktree-cleanup-test-14" />}
        />
        <div className="relative flex-1 min-h-0 flex flex-col">
          <ChatView nodes={HERO.tasks[FLAKY].nodes} composer={{ usage: { used: 38_000, window: 200_000 }, busy: true }} />
        </div>
      </TerminalCardView>
    </div>
  );
}
