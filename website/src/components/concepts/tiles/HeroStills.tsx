import { ChatView } from '../../../ouijit-ui/components/chat/ChatView';
import { MockSidebar } from '../../demo/MockSidebar';
import { MockTabbedPanel, PlanBody } from '../../demo/MockPanels';
import { AppWindow } from '../../demo/AppWindow';
import { heroFollowing, heroSidebarProjects } from '../../demo/heroScene';
import { CHAT_TITLE, HERO, PLAN } from '../../demo/heroStories';

const HOME = 'home-capture';

function Sidebar() {
  return (
    <MockSidebar
      onScreen={[]}
      projects={heroSidebarProjects(HERO.read)}
      chats={[{ id: HOME, title: CHAT_TITLE }]}
      selectedChat={HOME}
    />
  );
}

function Conversation() {
  return (
    <ChatView
      surface="page"
      nodes={HERO.homeNodes}
      following={heroFollowing(HERO.read)}
      followingOpen
      composer={{ usage: { used: 24_000, window: 200_000 } }}
    />
  );
}

/** The hero's Chat window held still, with the release plan open beside it in place of the live page. */
export function ChatWindow() {
  return (
    <AppWindow
      sidebar={<Sidebar />}
      titlebar={
        <div className="flex items-center ml-1.5 min-w-0 flex-1">
          <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight truncate">
            {CHAT_TITLE}
          </span>
        </div>
      }
    >
      <div className="relative flex-1 flex flex-row min-h-0 min-w-0 pr-4 pb-4 pt-1">
        <div className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink" style={{ flexBasis: '36%' }}>
          <Conversation />
        </div>
        <div className="w-3 shrink-0" />
        <div
          className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink basis-[64%] glass-bevel rounded-[14px] border border-bezel-panel"
          style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-panel)' }}
        >
          <div className="relative flex-1 min-h-0">
            <MockTabbedPanel
              tabs={[{ key: 'plan', icon: 'file-text', title: PLAN.filename, body: <PlanBody fixture={PLAN} /> }]}
              active="plan"
            />
          </div>
        </div>
      </div>
    </AppWindow>
  );
}

/** Chat's conversation on its own page, as the window's middle column draws it. */
export function ChatColumn({ width = 560, height = 780 }: { width?: number; height?: number }) {
  return (
    <div className="flex flex-col" style={{ width, height, background: 'var(--color-background)' }}>
      <div className="h-14 shrink-0 flex items-center px-5 text-[15px] font-semibold text-text-primary">{CHAT_TITLE}</div>
      <div className="relative flex-1 min-h-0 flex flex-col px-3 pb-3">
        <Conversation />
      </div>
    </div>
  );
}

export function SidebarColumn({ height = 640 }: { height?: number }) {
  return (
    <div className="flex" style={{ height, background: 'var(--color-background)' }}>
      <Sidebar />
    </div>
  );
}
