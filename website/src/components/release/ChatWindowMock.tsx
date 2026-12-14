import { ChatView } from '../../ouijit-ui/components/chat/ChatView';
import { AppWindow } from '../demo/AppWindow';
import { heroFollowing, heroSidebarProjects } from '../demo/heroScene';
import { CHAT_TITLE, HERO, PLAN } from '../demo/heroStories';
import { MockTabbedPanel, PlanBody } from '../demo/MockPanels';
import { MockSidebar } from '../demo/MockSidebar';

const HOME = 'home';
const noop = () => {};

/** The homepage hero's Chat at the app's own size, run off the frame's right and bottom edges. */
export function ChatWindowMock() {
  return (
    <div
      className="relative overflow-hidden pointer-events-none select-none"
      aria-hidden="true"
      inert
      style={{ height: 'clamp(420px, 60vw, 640px)' }}
    >
      <div className="absolute" style={{ left: 'clamp(20px, 4vw, 48px)', top: 'clamp(20px, 4vw, 48px)' }}>
        <AppWindow
          sidebar={
            <MockSidebar
              onScreen={[]}
              projects={heroSidebarProjects(HERO.read)}
              chats={[{ id: HOME, title: CHAT_TITLE }]}
              selectedChat={HOME}
              onChat={noop}
              onTerminal={noop}
              onTerminalAlone={noop}
              onTask={noop}
            />
          }
          titlebar={
            <div className="flex items-center ml-1.5 min-w-0 flex-1">
              <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight truncate">
                {CHAT_TITLE}
              </span>
            </div>
          }
        >
          <div className="relative flex-1 flex flex-row min-h-0 min-w-0 pr-4 pb-4 pt-1">
            <div className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink basis-[36%]">
              <ChatView
                surface="page"
                nodes={HERO.homeNodes}
                following={heroFollowing(HERO.read)}
                followingOpen
                composer={{ usage: { used: 24_000, window: 200_000 } }}
              />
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
                  onSelect={noop}
                />
              </div>
            </div>
          </div>
        </AppWindow>
      </div>
    </div>
  );
}
