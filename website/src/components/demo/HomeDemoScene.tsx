import { useEffect, useRef, useState } from 'react';
import { TerminalCardView } from '../../ouijit-ui/components/terminal/TerminalCardView';
import { TerminalHeaderView, TerminalHeaderName } from '../../ouijit-ui/components/terminal/TerminalHeaderView';
import { ChatView } from '../../ouijit-ui/components/chat/ChatView';
import type { FollowedFixture } from '../../ouijit-ui/components/chat/types';
import type { TaskWithWorkspace } from '../../ouijit-ui/types';
import { MockSidebar, type SidebarSession } from './MockSidebar';
import { MockDiffPanel, MockTabbedPanel, PlanBody, PreviewBody } from './MockPanels';
import { AppWindow, PAGE_TOP, TaskTitlebar, WINDOW_HEIGHT, WINDOW_WIDTH } from './AppWindow';
import { CHAT_TITLE, HERO, HERO_NUMBERS, PLAN, PREVIEW, PROJECT, SIDE_ORDER, SIDE_TASKS, nameOf } from './heroStories';

const MIN_SCALE = 0.62;
/** Below MIN_SCALE the full window would clip, so a phone gets the chat column on its own, as wide as this. */
const COMPACT_WIDTH = 480;
/** Room left above and below the window when it is scaled to the viewport's height. */
const HEIGHT_MARGIN = 64;
const HOME = 'home-capture';

const PTY_PREFIX = 'capture-chat-';
const ptyOf = (n: number) => `${PTY_PREFIX}${n}`;
const noop = () => {};
const taskContent = (n: number) => HERO.tasks[n] ?? SIDE_TASKS[n];

/** Fits the window to the frame's width and, so it is whole once scrolled to, to the viewport's height. */
function useFrameScale() {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const style = getComputedStyle(el);
      const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const narrow = room < WINDOW_WIDTH * MIN_SCALE;
      const byWidth = narrow ? Math.min(1, room / COMPACT_WIDTH) : Math.min(1, room / WINDOW_WIDTH);
      const byHeight = (window.innerHeight - HEIGHT_MARGIN) / WINDOW_HEIGHT;
      setCompact(narrow);
      setScale(narrow ? byWidth : Math.max(0.45, Math.min(byWidth, byHeight)));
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
  return { ref, scale, compact };
}

/**
 * Chat after it split the work into four tasks, beside work it isn't following.
 * The sidebar, the Following list and the panel's tabs all work, so a visitor
 * can open any task's chat and what is open beside it.
 */
export default function HomeDemoScene() {
  const { running } = HERO;
  const { ref, scale, compact } = useFrameScale();
  const width = compact ? COMPACT_WIDTH : WINDOW_WIDTH;
  const [open, setOpen] = useState<number | null>(null);
  const [seen, setSeen] = useState<number[]>(HERO.read);
  const [tab, setTab] = useState<string>('page');

  const openTask = (n: number) => {
    setOpen(n);
    setSeen((list) => (list.includes(n) ? list : [...list, n]));
  };
  const isRunning = (n: number) => n === running || SIDE_TASKS[n]?.status === 'in_progress';
  const projectOf = (n: number) => SIDE_TASKS[n]?.project ?? PROJECT;
  const openPty = (ptyId: string) => openTask(Number(ptyId.slice(PTY_PREFIX.length)));

  const atRest = [HERO.unread, running, ...HERO.read];
  const sidebarProjects = SIDE_ORDER.map(({ project, numbers }) => {
    const listed = project === PROJECT ? [...atRest, ...numbers] : numbers;
    const tasks: TaskWithWorkspace[] = listed.map((n) => ({
      taskNumber: n,
      name: nameOf(n),
      status: isRunning(n) ? 'in_progress' : 'in_review',
      createdAt: '2026-12-08T09:00:00Z',
    }));
    const sessionsByTask: Record<number, SidebarSession[]> = Object.fromEntries(
      listed.map((n) => [
        n,
        [
          {
            ptyId: ptyOf(n),
            label: nameOf(n),
            chat: true,
            status: isRunning(n) ? 'thinking' : 'ready',
            unread: HERO_NUMBERS.includes(n) && !isRunning(n) && !seen.includes(n),
          },
        ],
      ]),
    );
    return { project, tasks, sessionsByTask };
  });

  const following: FollowedFixture[] = atRest.map((n) => ({
    kind: 'task',
    key: `t${n}`,
    name: nameOf(n),
    project: PROJECT.name,
    status: n === running ? 'in_progress' : 'in_review',
    state: n === running ? 'thinking' : seen.includes(n) ? null : 'unread',
    usage: { used: 41_000, window: 200_000 },
  }));

  const sidebar = (
    <MockSidebar
      onScreen={open === null ? [] : [ptyOf(open)]}
      projects={sidebarProjects}
      chats={[{ id: HOME, title: CHAT_TITLE }]}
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
      width={width}
      sidebar={compact ? null : sidebar}
      titlebar={
        <div className="flex items-center ml-1.5 min-w-0 flex-1">
          <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight truncate">
            {CHAT_TITLE}
          </span>
        </div>
      }
    >
      <div className={`relative flex-1 flex flex-row min-h-0 min-w-0 pr-4 pb-4 pt-1 ${compact ? 'pl-4' : ''}`}>
        <div
          className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink"
          style={{ flexBasis: compact ? '100%' : '36%' }}
          onClickCapture={(event) => {
            if (compact || !(event.target instanceof Element)) return;
            if (!event.target.closest(`a[href="${PREVIEW.href}"]`)) return;
            event.preventDefault();
            setTab('page');
          }}
        >
          <ChatView
            surface="page"
            nodes={HERO.homeNodes}
            following={following}
            followingOpen
            onFollowedOpen={(item) => item.kind === 'task' && openTask(Number(item.key.slice(1)))}
            composer={{ usage: { used: 24_000, window: 200_000 } }}
          />
        </div>
        {!compact && <div className="w-3 shrink-0" />}
        <div
          hidden={compact}
          className="relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink basis-[64%] glass-bevel rounded-[14px] border border-bezel-panel"
          style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-panel)' }}
        >
          <div className="relative flex-1 min-h-0">
            <MockTabbedPanel
              tabs={[
                {
                  key: 'plan',
                  icon: 'file-text',
                  title: PLAN.filename,
                  body: <PlanBody fixture={PLAN} />,
                },
                {
                  key: 'page',
                  icon: 'globe-simple',
                  favicon: PREVIEW.favicon,
                  title: PREVIEW.title,
                  body: (
                    <PreviewBody
                      fixture={{
                        url: PREVIEW.url,
                        href: PREVIEW.href,
                        title: PREVIEW.title,
                        page: compact ? null : (
                          <iframe
                            title={PREVIEW.title}
                            src={PREVIEW.frame}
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
    <AppWindow
      scale={scale}
      width={width}
      sidebar={compact ? null : sidebar}
      titlebar={<TaskTitlebar project={projectOf(n)} name={nameOf(n)} />}
    >
      <div className="flex-1 min-w-0 relative">
        <div className="absolute" style={{ left: 16, right: 16, bottom: 16, top: PAGE_TOP }}>
          <TerminalCardView ptyId={ptyOf(n)} isActive backDepth={0}>
            <TerminalHeaderView
              showCloseButton
              onClose={() => setOpen(null)}
              status={isRunning(n) ? 'thinking' : ''}
              isActive
              nameContent={<TerminalHeaderName label={nameOf(n)} />}
            />
            <div className="relative flex-1 flex flex-row min-h-0 overflow-hidden">
              <div
                className={`relative flex flex-col min-h-0 min-w-0 overflow-hidden grow-0 shrink ${compact ? 'basis-full' : 'basis-[42%]'}`}
                style={{ background: 'var(--color-terminal-bg)' }}
              >
                <ChatView
                  key={n}
                  nodes={taskContent(n).nodes}
                  composer={{ usage: { used: 41_000, window: 200_000 }, busy: isRunning(n) }}
                />
              </div>
              {!compact && (
                <>
                  <div className="pane-seam relative w-px shrink-0" />
                  <div
                    className="relative flex flex-col min-h-0 overflow-hidden grow-0 shrink basis-[58%]"
                    style={{ background: 'var(--color-terminal-bg)' }}
                  >
                    <TaskPanel key={n} task={taskContent(n)} />
                  </div>
                </>
              )}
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

function TaskPanel({ task }: { task: ReturnType<typeof taskContent> }) {
  const [active, setActive] = useState(task.tabs?.active ?? '');
  if (task.tabs) return <MockTabbedPanel tabs={task.tabs.list} active={active} onSelect={setActive} />;
  return task.diff ? <MockDiffPanel fixture={task.diff} compact onClose={noop} /> : null;
}
