import type { ReactNode } from 'react';
import { TerminalCardView } from '../../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderView, TerminalHeaderName } from '../../../ouijit-ui/components/terminal/TerminalHeaderView';
import { KanbanCardView } from '../../../ouijit-ui/components/kanban/KanbanCardView';
import { ChatView } from '../../../ouijit-ui/components/chat/ChatView';
import { ChatTurns } from '../../../ouijit-ui/components/chat/ChatTurns';
import { BranchLabel } from '../../demo/stackParts';
import { SESSIONS } from '../../demo/buildSessions';
import { KeyHint, PaletteRow } from '../../demo/paletteParts';
import { MockDiffPanel } from '../../demo/MockPanels';
import { HERO, ASK_PROMPT, STARTED_ALL, STARTED_SAID, CHAT_TITLE, FLAKY, RELEASE, nameOf, SPAWN } from '../../demo/heroStories';
import { heroFollowing } from '../../demo/heroScene';

const noop = () => {};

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

/* ─── Plan vignettes ─────────────────────────────────────────────── */

export function ChatVignette() {
  return (
    <Panel className="ct-vignette-panel">
      <div className="px-4 pt-3 pb-1 [&_.chat-turns]:!px-0">
        <ChatTurns nodes={[{ ...ASK_PROMPT, text: 'The cleanup test flakes on CI and starting a task twice opens two terminals. Can you take both?' }, { ...STARTED_ALL, steps: STARTED_ALL.steps.slice(0, 2) }]} />
      </div>
    </Panel>
  );
}

export function IssueVignette() {
  return (
    <Panel className="ct-vignette-panel">
      <div className="px-3 pt-2 pb-1 text-[11px] text-ink/40">Issues</div>
      <PaletteRow
        selected
        leading={<span className="font-mono text-[11px] text-text-tertiary tabular-nums">#412</span>}
        title="Zoom In does nothing on Linux"
        context="GitHub"
        meta={<span className="text-accent">Create task</span>}
      />
      <PaletteRow
        leading={<span className="font-mono text-[11px] text-text-tertiary tabular-nums">ENG-231</span>}
        title="Copy a chat as Markdown"
        context="Linear"
      />
    </Panel>
  );
}

export function ComposerVignette() {
  return (
    <Panel className="ct-vignette-panel">
      <div className="px-4 pt-3 pb-2 text-[15px] text-text-primary">
        Add a trash retention setting<span className="terminal-cursor" />
      </div>
      <div className="px-4 pb-3 text-[13px] text-text-tertiary">Describe the task, or write the prompt to start from…</div>
      <div className="flex items-center gap-4 px-4 py-2 border-t border-ink/[0.06] text-[11px] text-ink/40">
        <KeyHint keys="⌘N" label="New task" />
        <span className="flex-1" />
        <KeyHint keys="↵" label="Create" />
      </div>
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

/* ─── Review: the diff of the double-spawn fix ───────────────────── */

export function DiffScene() {
  const diff = HERO.tasks[SPAWN].diff!;
  return (
    <Panel className="ct-diff-panel">
      <div className="flex items-center gap-2 px-4 h-11 shrink-0 border-b border-ink/[0.06]">
        <span className="font-mono text-xs font-medium text-ink/85 truncate">{nameOf(SPAWN)}</span>
      </div>
      <div className="relative flex-1 min-h-0 flex">
        <MockDiffPanel fixture={diff} onClose={noop} />
      </div>
    </Panel>
  );
}

/* ─── Harnesses ──────────────────────────────────────────────────── */

export function TaskCardVignette() {
  return (
    <Panel className="ct-vignette-panel">
      <KanbanCardView
        task={{ taskNumber: 19, name: 'Copy a chat as Markdown', status: 'todo', createdAt: '2026-12-08T09:00:00Z' }}
      />
    </Panel>
  );
}
