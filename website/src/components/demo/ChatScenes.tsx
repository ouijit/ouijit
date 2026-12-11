import type { ReactNode } from 'react';
import { Icon } from '../../ouijit-ui/components/terminal/Icon';
import { TerminalCardView } from '../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderView, TerminalHeaderName } from '../../ouijit-ui/components/terminal/TerminalHeaderView';
import { ChatView } from '../../ouijit-ui/components/chat/ChatView';
import type { FollowedFixture, SidebarChatFixture } from '../../ouijit-ui/components/chat/types';
import { MockSidebar } from './MockSidebar';
import { MockPlanPanel, MockPreviewPanel } from './MockPanels';
import { PAGE_TOP, ProjectAvatar, SQUARE_BTN } from './AppWindowScene';
import { DEFAULT_CONCEPT, type ChatConcept } from './chatConcepts';

export const WINDOW_WIDTH = 1282;
export const WINDOW_HEIGHT = 802;

export const RAISED_GROUP =
  'h-9 flex items-center bg-background-secondary glass-bevel relative border border-bezel rounded-[14px] overflow-hidden ml-3';
export const JOINED_BUTTON =
  'w-9 h-full flex items-center justify-center text-text-secondary transition-all duration-150 ease-out hover:bg-background-tertiary hover:text-text-primary [&>svg]:w-5 [&>svg]:h-5';

export function AppWindow({
  sidebar,
  titlebar,
  children,
  scale = 1,
}: {
  sidebar: ReactNode;
  titlebar: ReactNode;
  children: ReactNode;
  scale?: number;
}) {
  return (
    <div
      className="app-window glass-bevel"
      style={{ width: WINDOW_WIDTH, height: WINDOW_HEIGHT, transform: scale === 1 ? undefined : `scale(${scale})` }}
    >
      <div className="app-window-lights" aria-hidden="true">
        <span style={{ background: '#ff5c60' }} />
        <span style={{ background: '#fac800' }} />
        <span style={{ background: '#35c759' }} />
      </div>
      <div className="flex h-full min-h-0">
        {sidebar}
        <div className="pane-seam relative w-px shrink-0 -ml-px" />
        <div className="flex flex-col flex-1 min-w-0">
          <div className="app-window-titlebar" style={{ paddingLeft: 16 }}>
            {titlebar}
          </div>
          <div className="flex flex-1 min-h-0">{children}</div>
        </div>
      </div>
    </div>
  );
}

const USAGE_BY_SLOT = [38_000, 52_000, 47_000];

function chats(
  concept: ChatConcept,
  over: Partial<Record<string, Partial<SidebarChatFixture>>> = {},
): SidebarChatFixture[] {
  return concept.chats.map((chat) => ({ ...chat, ...over[chat.id] }));
}

function following(concept: ChatConcept): FollowedFixture[] {
  return concept.names.map((name, i) => {
    const done = i === concept.done;
    return {
      kind: 'task',
      key: `t${concept.numbers[i]}`,
      name,
      project: concept.project.name,
      status: done ? 'in_review' : 'in_progress',
      state: done ? 'unread' : 'thinking',
      usage: { used: USAGE_BY_SLOT[i], window: 200_000 },
    };
  });
}

interface SceneProps {
  concept?: ChatConcept;
}

/** Chat's page, after it split the work into three tasks and heard one finish. */
export function HomeChatScene({ concept = DEFAULT_CONCEPT }: SceneProps) {
  return (
    <AppWindow
      sidebar={
        <MockSidebar
          page={null}
          onScreen={[]}
          tasks={concept.tasks}
          sessionsByTask={concept.sessions}
          chats={chats(concept)}
          project={concept.project}
          selectedChat="home-capture"
        />
      }
      titlebar={
        <>
          <div className="flex items-center ml-1.5 min-w-0 flex-1">
            <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight truncate">
              {concept.chatTitle}
            </span>
          </div>
        </>
      }
    >
      <div className="relative flex-1 flex flex-row min-h-0 min-w-0 pr-4 pb-4 pt-1">
        <div className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink basis-[36%]">
          <ChatView
            surface="page"
            nodes={concept.homeNodes}
            following={following(concept)}
            followingOpen
            composer={{ usage: { used: 24_000, window: 200_000 } }}
          />
        </div>
        <div className="w-3 shrink-0" />
        <div
          className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink basis-[64%] glass-bevel rounded-[14px] border border-bezel-panel"
          style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-panel)' }}
        >
          <MockPlanPanel fixture={concept.plan} onClose={() => {}} />
        </div>
      </div>
    </AppWindow>
  );
}

export function TaskTitlebar({ concept, name }: { concept: ChatConcept; name: string }) {
  return (
    <>
      <div className="flex items-center gap-3 ml-1.5 min-w-0 flex-1">
        <ProjectAvatar size={32} project={concept.project} />
        <div className="flex flex-col gap-[2px] min-w-0">
          <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight truncate">
            {concept.project.name}
            <Icon name="caret-right" className="inline-block w-3 h-3 mx-1.5 align-[-1px] text-text-tertiary" />
            <span className="font-normal text-text-tertiary">{name}</span>
          </span>
          <span className="text-[11px] font-mono text-text-tertiary leading-[1.3] truncate">~/Code/{concept.project.name}</span>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <div className={RAISED_GROUP}>
          <span className={JOINED_BUTTON}>
            <Icon name="chat-circle" />
          </span>
          <div aria-hidden className="w-px h-4 bg-ink/10" />
          <span className={JOINED_BUTTON}>
            <Icon name="terminal" />
          </span>
        </div>
        <span className={SQUARE_BTN}>
          <Icon name="plus" />
        </span>
        <span className={SQUARE_BTN}>
          <Icon name="gear" />
        </span>
      </div>
    </>
  );
}

/** One task's own chat, its agent waiting on an ask, with the page it is building open beside it. */
export function TaskAskScene({ concept = DEFAULT_CONCEPT }: SceneProps) {
  const name = concept.names[concept.focus];
  const ptyId = `capture-chat-${concept.numbers[concept.focus]}`;
  return (
    <AppWindow
      sidebar={
        <MockSidebar
          page={null}
          onScreen={[ptyId]}
          tasks={concept.tasks}
          sessionsByTask={concept.sessions}
          chats={chats(concept, { 'home-capture': { waiting: 1 } })}
          project={concept.project}
        />
      }
      titlebar={<TaskTitlebar concept={concept} name={name} />}
    >
      <div className="flex-1 min-w-0 relative">
        <div className="absolute" style={{ left: 16, right: 16, bottom: 16, top: PAGE_TOP }}>
          <TerminalCardView ptyId={ptyId} isActive backDepth={0}>
            <TerminalHeaderView
              showCloseButton
              status="thinking"
              isActive
              nameContent={<TerminalHeaderName label={name} />}
            />
            <div className="relative flex-1 flex flex-row min-h-0 overflow-hidden">
              <div
                className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink basis-[42%]"
                style={{ background: 'var(--color-terminal-bg)' }}
              >
                <ChatView
                  nodes={concept.taskNodes}
                  waiting={[{ id: 'ask1', asker: name, command: concept.ask }]}
                  composer={{ usage: { used: 47_000, window: 200_000 }, busy: true }}
                />
              </div>
              <div className="pane-seam relative w-px shrink-0" />
              <div
                className="relative flex flex-col min-h-0 overflow-hidden grow-0 shrink basis-[58%]"
                style={{ background: 'var(--color-terminal-bg)' }}
              >
                <MockPreviewPanel fixture={concept.preview} onClose={() => {}} />
              </div>
            </div>
          </TerminalCardView>
        </div>
      </div>
    </AppWindow>
  );
}
