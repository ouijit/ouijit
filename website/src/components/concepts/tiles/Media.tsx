import type { ReactNode } from 'react';
import { TerminalCardView } from '../../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderView, TerminalHeaderName } from '../../../ouijit-ui/components/terminal/TerminalHeaderView';
import { ChatView } from '../../../ouijit-ui/components/chat/ChatView';
import { BranchLabel } from '../../demo/stackParts';
import { SESSIONS } from '../../demo/buildSessions';
import { HERO, ASK_PROMPT, STARTED_ALL, STARTED_SAID, CHAT_TITLE, FLAKY, RELEASE, nameOf } from '../../demo/heroStories';
import { heroFollowing } from '../../demo/heroScene';
import { KanbanColumnView } from '../../../ouijit-ui/components/kanban/KanbanColumnView';
import { KanbanCardView } from '../../../ouijit-ui/components/kanban/KanbanCardView';
import { TODO_COLUMN } from '../../demo/PlanSection';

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

/* ─── Plan: the To Do column the three sources fill ──────────────── */

export function PlanColumn() {
  return (
    <Panel className="ct-plan-panel">
      <KanbanColumnView status="todo" label="To Do" count={TODO_COLUMN.length}>
        {TODO_COLUMN.map((t) => (
          <KanbanCardView key={t.taskNumber} task={t} showBadge={false} />
        ))}
      </KanbanColumnView>
    </Panel>
  );
}

/* ─── Build: the stack of worktree terminals ─────────────────────── */

const DEPTH = 26;

export function TerminalStack() {
  const back = SESSIONS.slice(1, 4);
  const front = SESSIONS[0];
  return (
    <div className="relative" style={{ width: 760, height: 560, paddingTop: back.length * DEPTH }}>
      {back.map((s, i) => (
        <div key={s.task} className="absolute inset-x-0" style={{ top: i * DEPTH, height: 520 }}>
          <TerminalCardView backDepth={back.length - i}>
            <TerminalHeaderView status="thinking" isBackCard nameContent={<TerminalHeaderName label={s.label} />} />
          </TerminalCardView>
        </div>
      ))}
      <div className="absolute inset-x-0" style={{ top: back.length * DEPTH, height: 520 }}>
        <TerminalCardView isActive>
          <TerminalHeaderView
            status="thinking"
            isActive
            nameContent={<TerminalHeaderName label={front.label} />}
            branchContent={<BranchLabel branch={front.branch} />}
          />
          <div className="relative flex-1 min-h-0 flex flex-col">{front.body}</div>
        </TerminalCardView>
      </div>
    </div>
  );
}

/* ─── Follow: Chat with the work it is following ─────────────────── */

export function FollowScene() {
  return (
    <Panel className="ct-follow-panel">
      <div className="h-12 shrink-0 flex items-center px-5 text-[14px] font-semibold text-text-primary">{CHAT_TITLE}</div>
      <ChatView
        surface="page"
        nodes={[ASK_PROMPT, STARTED_ALL, STARTED_SAID, HERO.homeNodes[3]]}
        following={heroFollowing([FLAKY])}
        followingOpen
        waiting={[{ id: 'ask1', asker: nameOf(RELEASE), command: 'npx playwright install chromium', sandboxed: true }]}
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
