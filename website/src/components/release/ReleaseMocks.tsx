import type { ReactNode } from 'react';
import { ChatView } from '../../ouijit-ui/components/chat/ChatView';
import { WaitingCard } from '../../ouijit-ui/components/chat/Waiting';
import type { ChatFixtureNode, ChatStep } from '../../ouijit-ui/components/chat/types';
import { Icon } from '../../ouijit-ui/components/terminal/Icon';
import { TerminalCardView } from '../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderName, TerminalHeaderView } from '../../ouijit-ui/components/terminal/TerminalHeaderView';
import { TaskTitlebar } from '../demo/AppWindow';
import { PROJECT } from '../demo/heroStories';
import { MockTabbedPanel } from '../demo/MockPanels';
import { MockScale } from '../demo/MockScale';

function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`glass-bevel relative flex flex-col rounded-[14px] border border-bezel-panel overflow-hidden w-full ${className}`}
      style={{ background: 'var(--color-terminal-bg)', boxShadow: '0 18px 40px rgba(0, 0, 0, 0.45)' }}
    >
      {children}
    </div>
  );
}

const command = (title: string): ChatStep => ({ tool: 'command', title });

const TASK = 'Fix the double spawn when a task is started twice';

const TASK_CHAT: ChatFixtureNode[] = [
  {
    kind: 'user',
    id: 'u1',
    text: 'Running ouijit task start 13 while its card is still starting opens two terminals on the same worktree. Fix it.',
  },
  {
    kind: 'work',
    id: 'w1',
    ms: 128_000,
    steps: [
      command('npx vitest run src/__tests__/renderer/taskStartService.test.tsx'),
      { tool: 'edit', title: 'src/services/taskStartService.ts', added: 4 },
      command('npx vitest run --project renderer'),
    ],
  },
  {
    kind: 'said',
    id: 'a1',
    text: 'Fixed: a task that already has a terminal does not get another, whichever path starts it. The renderer project passes 418 of 418.',
  },
];

export function TaskChatMock() {
  return (
    <MockScale width={520}>
      <div className="app-window glass-bevel" style={{ width: '100%' }}>
        <div className="app-window-lights" aria-hidden="true">
          <span style={{ background: '#ff5c60' }} />
          <span style={{ background: '#fac800' }} />
          <span style={{ background: '#35c759' }} />
        </div>
        <div className="app-window-titlebar">
          <TaskTitlebar project={PROJECT} name={TASK} />
        </div>
        <div className="relative mx-3 mt-3 mb-3" style={{ height: 380 }}>
          <TerminalCardView isActive>
            <TerminalHeaderView status="ready" isActive nameContent={<TerminalHeaderName label={TASK} />} />
            <div className="relative flex-1 flex flex-col min-h-0" style={{ background: 'var(--color-terminal-bg)' }}>
              <ChatView nodes={TASK_CHAT} composer={{ usage: { used: 41_000, window: 200_000 } }} />
            </div>
          </TerminalCardView>
        </div>
      </div>
    </MockScale>
  );
}

export function TabsMock() {
  return (
    <Panel>
      <div className="relative" style={{ height: 120 }}>
        <MockTabbedPanel
          active="shell"
          tabs={[
            {
              key: 'shell',
              icon: 'terminal',
              title: 'zsh',
              body: (
                <div className="px-4 py-3 font-mono text-[12px] text-ink/85 truncate">
                  <span className="text-ink/45">~/Ouijit/worktrees/ouijit/T-15</span>{' '}
                  <span className="text-accent">❯</span> npm run build
                </div>
              ),
            },
            {
              key: 'page',
              icon: 'globe-simple',
              favicon: '/assets/favicon.svg',
              title: "What's new in 1.12",
              body: null,
            },
            { key: 'notes', icon: 'file-text', title: 'release.md', body: null },
          ]}
        />
      </div>
    </Panel>
  );
}

const SERVERS: { name: string; state: string; action?: string }[] = [
  { name: 'github', state: 'Connected' },
  { name: 'linear', state: 'Needs sign-in', action: 'Sign in' },
];

export function McpMock() {
  return (
    <Panel className="p-1">
      <div className="px-2.5 pt-2 pb-1 text-[12px] text-text-tertiary">Your Claude Code settings</div>
      {SERVERS.map((server) => (
        <div key={server.name} className="flex items-center gap-2 px-2.5 py-1.5 rounded-[7px]">
          <span className="flex-1 min-w-0 text-sm text-text-secondary truncate">{server.name}</span>
          <span className="text-[12px] text-text-tertiary shrink-0">{server.state}</span>
          {server.action && (
            <span className="btn-secondary btn-compact !px-2.5 !py-0.5 !text-[12px] shrink-0">{server.action}</span>
          )}
        </div>
      ))}
      <div className="mt-1 px-2.5 py-1.5 border-t border-separator text-sm flex items-center gap-2 text-text-secondary">
        <Icon name="plus" className="w-3.5 h-3.5" />
        Add server
      </div>
    </Panel>
  );
}

export function AskMock() {
  return (
    <div className="w-full">
      <WaitingCard item={{ id: 'a1', asker: 'Fix the flaky worktree cleanup test', shell: true, sandboxed: true }} />
    </div>
  );
}

export function TrashMock() {
  return (
    <div
      className="glass-bevel relative flex items-center gap-2.5 w-fit mx-auto py-2.5 pl-2.5 pr-3.5 rounded-[14px] border border-bezel text-sm text-text-primary"
      style={{ background: 'var(--color-surface)', boxShadow: 'var(--shadow-toast)' }}
    >
      <span className="flex items-center justify-center w-5 h-5 rounded-full shrink-0 bg-success/15 text-success">
        <Icon name="check" className="w-3 h-3" />
      </span>
      <span className="leading-snug">Task moved to trash</span>
      <span className="ml-1 shrink-0 px-2.5 py-1 text-xs font-medium rounded-full bg-ink/[0.08]">Undo</span>
      <span className="ml-0.5 shrink-0 flex items-center justify-center w-5 h-5 rounded-full text-text-tertiary">
        <Icon name="x" className="w-3 h-3" />
      </span>
    </div>
  );
}
