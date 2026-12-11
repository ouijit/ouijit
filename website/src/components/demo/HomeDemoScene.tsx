import { useEffect, useRef, useState } from 'react';
import { TerminalCardView } from '../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderView, TerminalHeaderName } from '../../ouijit-ui/components/terminal/TerminalHeaderView';
import { ChatView } from '../../ouijit-ui/components/chat/ChatView';
import type { FollowedFixture } from '../../ouijit-ui/components/chat/types';
import type { TaskWithWorkspace } from '../../ouijit-ui/types';
import { MockSidebar, type SidebarSession } from './MockSidebar';
import { MockDiffPanel, MockTabbedPanel, PlanBody, PreviewBody } from './MockPanels';
import { PAGE_TOP } from './AppWindowScene';
import { AppWindow, TaskTitlebar, WINDOW_HEIGHT, WINDOW_WIDTH } from './ChatScenes';
import { DEFAULT_HERO, HERO_STORIES, type HeroId, type HeroStory } from './heroStories';

const MIN_SCALE = 0.62;
/** Room left above and below the window when it is scaled to the viewport's height. */
const HEIGHT_MARGIN = 64;
const HOME = 'home-capture';

const ptyOf = (n: number) => `capture-chat-${n}`;
const noop = () => {};

/** Fits the window to the frame's width and, so it is whole once scrolled to, to the viewport's height. */
function useFrameScale() {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const style = getComputedStyle(el);
      const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const byWidth = Math.min(1, Math.max(MIN_SCALE, room / WINDOW_WIDTH));
      const byHeight = (window.innerHeight - HEIGHT_MARGIN) / WINDOW_HEIGHT;
      setScale(Math.max(0.45, Math.min(byWidth, byHeight)));
    };
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    window.addEventListener('resize', fit);
    fit();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, []);
  return { ref, scale };
}

function useHeroStory(): HeroStory {
  const [id, setId] = useState<HeroId>(DEFAULT_HERO);
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get('hero');
    if (asked && asked in HERO_STORIES) setId(asked as HeroId);
  }, []);
  return HERO_STORIES[id];
}

export default function HomeDemoScene() {
  const story = useHeroStory();
  return <HeroWindow key={story.concept.id} story={story} />;
}

/**
 * Chat after it split the work into three tasks: one back and unread, one back
 * and read, one still running. The sidebar, the Following list and the panel's
 * tabs all work, so a visitor can open each task's chat and its diff.
 */
function HeroWindow({ story }: { story: HeroStory }) {
  const { concept, running } = story;
  const { ref, scale } = useFrameScale();
  const [open, setOpen] = useState<number | null>(null);
  const [seen, setSeen] = useState<number[]>([story.read]);
  const [tab, setTab] = useState<string>(story.restTab);

  const nameOf = (n: number) => concept.tasks.find((t) => t.taskNumber === n)?.name ?? '';
  const openTask = (n: number) => {
    setOpen(n);
    setSeen((list) => (list.includes(n) ? list : [...list, n]));
  };
  const openPty = (ptyId: string) => {
    const n = concept.numbers.find((m) => ptyOf(m) === ptyId);
    if (n !== undefined) openTask(n);
  };

  const atRest = [story.unread, running, story.read];
  const tasks: TaskWithWorkspace[] = atRest.flatMap((n) =>
    concept.tasks
      .filter((t) => t.taskNumber === n)
      .map((t) => ({ ...t, status: n === running ? ('in_progress' as const) : ('in_review' as const) })),
  );

  const sessions: Record<number, SidebarSession[]> = Object.fromEntries(
    concept.numbers.map((n) => [
      n,
      [
        {
          ptyId: ptyOf(n),
          label: nameOf(n),
          chat: true,
          status: n === running ? 'thinking' : 'ready',
          unread: n !== running && !seen.includes(n),
        },
      ],
    ]),
  );

  const following: FollowedFixture[] = atRest.map((n) => ({
    kind: 'task',
    key: `t${n}`,
    name: nameOf(n),
    project: concept.project.name,
    status: n === running ? 'in_progress' : 'in_review',
    state: n === running ? 'thinking' : seen.includes(n) ? null : 'unread',
    usage: { used: 41_000, window: 200_000 },
  }));

  const sidebar = (
    <MockSidebar
      page={null}
      onScreen={open === null ? [] : [ptyOf(open)]}
      tasks={tasks}
      boardOrder={false}
      sessionsByTask={sessions}
      chats={[{ id: HOME, title: story.title }]}
      project={concept.project}
      selectedChat={open === null ? HOME : null}
      onChat={() => setOpen(null)}
      onTerminal={openPty}
      onTerminalAlone={openPty}
      onTask={openTask}
    />
  );

  const chat = (
    <AppWindow
      scale={scale}
      sidebar={sidebar}
      titlebar={
        <div className="flex items-center ml-1.5 min-w-0 flex-1">
          <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight truncate">
            {story.title}
          </span>
        </div>
      }
    >
      <div className="relative flex-1 flex flex-row min-h-0 min-w-0 pr-4 pb-4 pt-1">
        <div
          className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink"
          style={{ flexBasis: '36%' }}
        >
          <ChatView
            surface="page"
            nodes={story.homeNodes}
            following={following}
            followingOpen
            onFollowedOpen={(item) => item.kind === 'task' && openTask(Number(item.key.slice(1)))}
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
              tabs={[
                {
                  key: 'plan',
                  icon: 'file-text',
                  title: concept.plan.filename,
                  body: <PlanBody fixture={concept.plan} />,
                },
                {
                  key: 'page',
                  icon: 'globe-simple',
                  title: concept.preview.title ?? concept.preview.url,
                  body: (
                    <PreviewBody
                      fixture={{
                        url: concept.preview.url,
                        title: concept.preview.title,
                        page: (
                          <iframe
                            title={concept.preview.title}
                            srcDoc={story.page}
                            className="absolute inset-0 w-full h-full border-0"
                          />
                        ),
                      }}
                    />
                  ),
                },
              ]}
              active={tab}
              onSelect={setTab}
            />
          </div>
        </div>
      </div>
    </AppWindow>
  );

  const task = (n: number) => (
    <AppWindow scale={scale} sidebar={sidebar} titlebar={<TaskTitlebar concept={concept} name={nameOf(n)} />}>
      <div className="flex-1 min-w-0 relative">
        <div className="absolute" style={{ left: 16, right: 16, bottom: 16, top: PAGE_TOP }}>
          <TerminalCardView ptyId={ptyOf(n)} isActive backDepth={0}>
            <TerminalHeaderView
              showCloseButton
              status={n === running ? 'thinking' : 'ready'}
              isActive
              nameContent={<TerminalHeaderName label={nameOf(n)} />}
            />
            <div className="relative flex-1 flex flex-row min-h-0 overflow-hidden">
              <div
                className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink basis-[42%]"
                style={{ background: 'var(--color-terminal-bg)' }}
              >
                <ChatView
                  key={n}
                  nodes={story.tasks[n].nodes}
                  composer={{ usage: { used: 41_000, window: 200_000 }, busy: n === running }}
                />
              </div>
              <div className="pane-seam relative w-px shrink-0" />
              <div
                className="relative flex flex-col min-h-0 overflow-hidden grow-0 shrink basis-[58%]"
                style={{ background: 'var(--color-terminal-bg)' }}
              >
                <MockDiffPanel fixture={story.tasks[n].diff} compact onClose={noop} />
              </div>
            </div>
          </TerminalCardView>
        </div>
      </div>
    </AppWindow>
  );

  return (
    <div ref={ref} className="app-window-frame">
      <div className="app-window-clip" style={{ height: WINDOW_HEIGHT * scale }}>
        <div style={{ display: open === null ? 'contents' : 'none' }}>{chat}</div>
        {open !== null && task(open)}
      </div>
    </div>
  );
}
