import type { TaskStatus, TaskWithWorkspace } from '../../ouijit-ui/types';
import { Icon } from '../../ouijit-ui/components/terminal/Icon';
import { StatusDot } from '../../ouijit-ui/components/terminal/StatusDot';
import { SidebarChats, SidebarRow } from '../../ouijit-ui/components/chat/SidebarChats';
import type { SidebarChatFixture } from '../../ouijit-ui/components/chat/types';

const STAGE_LABELS: Record<TaskStatus, string> = {
  todo: 'To Do',
  in_progress: 'In Progress',
  in_review: 'In Review',
  done: 'Done',
};

const ROW_IDLE = 'hover:bg-ink/5';
const ROW_BUTTON = 'w-6 h-6 flex items-center justify-center rounded-md transition-colors duration-100';

/** A terminal or chat as the sidebar lists it under its task. */
export interface SidebarSession {
  ptyId: string;
  label: string;
  lastOscTitle?: string;
  status: 'thinking' | 'ready';
  sandboxed?: boolean;
  chat?: boolean;
  /** Finished while you were elsewhere, or asking you something. */
  unread?: boolean;
}

function StageGlyph({ status }: { status: TaskStatus }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ color: 'color-mix(in srgb, var(--color-ink) 32%, transparent)' }}
    >
      {status === 'todo' && (
        <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.2 2" />
      )}
      {(status === 'in_progress' || status === 'in_review') && (
        <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.5" />
      )}
      {status === 'in_progress' && <path d="M8 4.5a3.5 3.5 0 0 1 0 7z" fill="currentColor" />}
      {status === 'in_review' && <path d="M8 8V4.5A3.5 3.5 0 1 1 4.5 8z" fill="currentColor" />}
      {status === 'done' && (
        <>
          <circle cx="8" cy="8" r="6.25" fill="currentColor" />
          <path
            d="M5.5 8.2l1.8 1.8 3.4-3.6"
            stroke="var(--sidebar-bg)"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
    </svg>
  );
}

function StageIcon({ status }: { status: TaskStatus }) {
  return (
    <span
      role="img"
      aria-label={STAGE_LABELS[status]}
      className="w-3.5 h-3.5 flex items-center justify-center shrink-0"
    >
      <StageGlyph status={status} />
    </span>
  );
}

/** A chat that is done and read shows nothing: only a terminal's ready is worth a dot. */
function StatusSlot({ session, unread }: { session: SidebarSession; unread: boolean }) {
  const quiet = session.chat && session.status !== 'thinking' && !unread;
  return (
    <span className="w-3.5 flex items-center justify-center shrink-0">
      {!quiet && <StatusDot status={session.status} sandboxed={session.sandboxed} unread={unread} />}
    </span>
  );
}

const ARROW =
  'w-8 h-9 flex items-center justify-center rounded-[10px] transition-colors duration-150 [&>svg]:w-[18px] [&>svg]:h-[18px] text-text-tertiary opacity-50';

const PAGE_BUTTONS: { icon: string; label: string }[] = [
  { icon: 'kanban', label: 'Board' },
  { icon: 'plus', label: 'New task' },
  { icon: 'dots-three', label: 'More' },
];

export interface DemoProject {
  name: string;
  initials: string;
  color: string;
}

/** A project as the sidebar lists it: its header, then its tasks and what each has open. */
export interface SidebarProject {
  project: DemoProject;
  tasks: TaskWithWorkspace[];
  sessionsByTask: Record<number, SidebarSession[]>;
}

/** The app's sidebar: Chat's conversations when Chat is on, then the project's tasks and what each has open. */
export function MockSidebar({
  onScreen,
  onTerminal,
  onTerminalAlone,
  onTask,
  projects,
  chats,
  selectedChat = null,
  onChat,
}: {
  /** The terminals in the stack on screen. */
  onScreen: string[];
  /** Shows the terminal with the rest of its task's. */
  onTerminal?: (ptyId: string) => void;
  /** Shows the terminal on its own, as picking one of a task's several does. */
  onTerminalAlone?: (ptyId: string) => void;
  /** Shows a task's terminals together. */
  onTask?: (taskNumber: number) => void;
  projects: SidebarProject[];
  /** Chat's conversations, listed above the projects while Chat is on. */
  chats?: SidebarChatFixture[];
  /** The conversation on screen, while Chat's page is. */
  selectedChat?: string | null;
  onChat?: (id: string) => void;
}) {
  const unreadIn = (session: SidebarSession) => Boolean(session.unread);

  return (
    <div
      className="flex flex-col shrink-0 h-full"
      style={
        {
          '--sidebar-bg': 'color-mix(in srgb, var(--color-surface) 22%, var(--color-background))',
          width: 232,
          background: 'var(--sidebar-bg)',
        } as React.CSSProperties
      }
    >
      <div className="h-[72px] shrink-0 flex items-center justify-end gap-0.5 px-2.5">
        <div className="flex items-center shrink-0">
          <span className={ARROW} aria-hidden="true">
            <Icon name="caret-left" />
          </span>
          <span className={ARROW} aria-hidden="true">
            <Icon name="caret-right" />
          </span>
        </div>
        <button
          type="button"
          aria-label="Toggle search"
          className="w-9 h-9 flex items-center justify-center rounded-[10px] text-text-secondary transition-colors duration-150 hover:bg-background-secondary hover:text-text-primary [&>svg]:w-5 [&>svg]:h-5"
        >
          <Icon name="magnifying-glass" />
        </button>
        <button
          type="button"
          aria-label="Hide sidebar"
          className="w-9 h-9 flex items-center justify-center rounded-[10px] text-text-secondary transition-colors duration-150 hover:bg-background-secondary hover:text-text-primary [&>svg]:w-5 [&>svg]:h-5"
        >
          <Icon name="sidebar-simple" />
        </button>
      </div>
      <div className="flex-1 min-h-0 px-2.5 pt-1 pb-4 flex flex-col">
        {chats && <SidebarChats chats={chats} selectedId={selectedChat} onSelect={onChat} />}
        <div className="h-[26px] shrink-0 flex items-center pl-2.5 pr-0.5 text-[11.5px] font-semibold">
          <span className="flex gap-3">
            <span className="text-text-secondary">Projects</span>
            <span className="text-text-tertiary">Tags</span>
          </span>
        </div>
        <div className="flex flex-col gap-1.5">
          {projects.map((group) => (
            <div key={group.project.name} className="flex flex-col">
              <div className={`group/header h-7 flex items-center gap-0.5 px-1 rounded-[7px] ${ROW_IDLE}`}>
                <span className="w-5 h-5 flex items-center justify-center shrink-0 text-text-secondary">
                  <Icon name="caret-right" className="w-3 h-3" style={{ transform: 'rotate(90deg)' }} />
                </span>
                <span className="flex-1 min-w-0 h-7 flex items-center gap-2 pl-0.5 pr-1 text-[13px] font-medium text-text-primary">
                  <span
                    aria-hidden="true"
                    className="w-4 h-4 shrink-0 rounded flex items-center justify-center text-[7px] font-bold text-white"
                    style={{ backgroundColor: group.project.color, textShadow: '0 1px 1px rgba(0, 0, 0, 0.2)' }}
                  >
                    {group.project.initials}
                  </span>
                  <span className="truncate flex-1 min-w-0">{group.project.name}</span>
                </span>
                <span className="flex gap-px shrink-0 overflow-hidden max-w-0 opacity-0 group-hover/header:max-w-none group-hover/header:opacity-100 focus-within:max-w-none focus-within:opacity-100">
                  {PAGE_BUTTONS.map(({ icon, label }) => (
                    <button
                      key={label}
                      type="button"
                      aria-label={label}
                      className={`${ROW_BUTTON} text-text-secondary hover:text-text-primary hover:bg-ink/10`}
                    >
                      <Icon name={icon} className="w-3.5 h-3.5" />
                    </button>
                  ))}
                </span>
              </div>
              {group.tasks.map((task) => {
                const sessions = group.sessionsByTask[task.taskNumber] ?? [];
                if (sessions.length === 0) {
                  return (
                    <SidebarRow
                      key={task.taskNumber}
                      icon={<StageIcon status={task.status} />}
                      title={task.name ?? ''}
                      bright={false}
                      faint
                    />
                  );
                }
                if (sessions.length === 1) {
                  const [only] = sessions;
                  const unread = unreadIn(only);
                  return (
                    <SidebarRow
                      key={task.taskNumber}
                      icon={<StageIcon status={task.status} />}
                      title={task.name ?? ''}
                      bright={unread || onScreen[0] === only.ptyId}
                      unread={unread}
                      selected={onScreen.includes(only.ptyId)}
                      trailing={<StatusSlot session={only} unread={unread} />}
                      onClick={() => onTerminal?.(only.ptyId)}
                    />
                  );
                }
                const anyUnread = sessions.some(unreadIn);
                return [
                  <SidebarRow
                    key={task.taskNumber}
                    icon={<StageIcon status={task.status} />}
                    title={task.name ?? ''}
                    bright={anyUnread}
                    unread={anyUnread}
                    selected={sessions.every((d) => onScreen.includes(d.ptyId))}
                    onClick={() => onTask?.(task.taskNumber)}
                  />,
                  ...sessions.map((d) => (
                    <SidebarRow
                      key={d.ptyId}
                      icon={<span className="font-mono text-xs opacity-45">└</span>}
                      title={d.lastOscTitle || d.label}
                      mono
                      bright={unreadIn(d) || onScreen[0] === d.ptyId}
                      unread={unreadIn(d)}
                      selected={onScreen.includes(d.ptyId)}
                      trailing={<StatusSlot session={d} unread={unreadIn(d)} />}
                      onClick={() => onTerminalAlone?.(d.ptyId)}
                    />
                  )),
                ];
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="shrink-0 px-2.5 pt-2 pb-3 pane-seam-top">
        {[
          ['plus', 'Add project'],
          ['gear', 'Settings'],
        ].map(([icon, label]) => (
          <span
            key={label}
            className="w-full h-7 flex items-center gap-2.5 pl-1.5 rounded-[7px] text-[13px] text-text-secondary"
          >
            <Icon name={icon} className="w-3.5 h-3.5" />
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}
