import type { CSSProperties, ReactNode } from 'react';
import type { TaskStatus } from '../../types';
import { FadeLine } from '../ui/FadeLine';
import { Icon } from '../terminal/Icon';
import { StatusDot } from '../terminal/StatusDot';
import type { GroupState, SidebarChatFixture } from './types';

export const ROW =
  'w-full h-7 flex items-center gap-2 pl-2 pr-2.5 rounded-[7px] text-[13px] text-left whitespace-nowrap transition-colors duration-100';
const ROW_IDLE = 'hover:bg-ink/5';
const ROW_SELECTED = 'bg-accent/15';
const ROW_BUTTON = 'w-6 h-6 flex items-center justify-center rounded-md transition-colors duration-100';
const DIM = 'color-mix(in srgb, var(--color-text-primary) 62%, transparent)';
const FAINT = 'var(--color-text-tertiary)';

export function SidebarRow({
  icon,
  title,
  bright,
  faint = false,
  unread = false,
  selected = false,
  mono = false,
  detail,
  trailing,
  end,
  onClick,
}: {
  icon?: ReactNode;
  title: string;
  bright: boolean;
  faint?: boolean;
  unread?: boolean;
  selected?: boolean;
  mono?: boolean;
  detail?: ReactNode;
  trailing?: ReactNode;
  end?: ReactNode;
  onClick?: () => void;
}) {
  return (
    <div
      className={`group/row relative ${ROW} ${selected ? ROW_SELECTED : ROW_IDLE} cursor-default select-none`}
      data-sidebar-row
      data-selected={selected || undefined}
      onClick={onClick}
    >
      {icon != null && <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">{icon}</span>}
      <button
        type="button"
        className="flex-1 min-w-0 h-full flex items-center gap-2 bg-transparent border-none p-0 text-left outline-none"
        aria-current={selected ? 'true' : undefined}
      >
        <FadeLine
          className={`flex-1 ${mono ? 'font-mono text-[11.5px]' : ''}`}
          style={{
            color: bright ? 'var(--color-text-primary)' : faint ? FAINT : DIM,
            fontWeight: unread ? 600 : undefined,
          }}
        >
          {title}
        </FadeLine>
        {detail && <span className="shrink-0 font-mono text-[10.5px] text-text-tertiary">{detail}</span>}
        {trailing}
      </button>
      {end}
    </div>
  );
}

export function mostUrgent(states: GroupState[]): GroupState | null {
  if (states.includes('unread')) return 'unread';
  if (states.includes('thinking')) return 'thinking';
  return states.includes('ready') ? 'ready' : null;
}

export function GroupMark({ state }: { state: GroupState | null }) {
  if (!state) return null;
  return (
    <span className="w-3.5 flex items-center justify-center shrink-0" data-state={state}>
      <StatusDot status={state === 'thinking' ? 'thinking' : 'ready'} unread={state === 'unread'} />
    </span>
  );
}

export function StageIcon({ status }: { status: TaskStatus }) {
  return (
    <span role="img" className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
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
    </span>
  );
}

function ChatRow({ chat, selected, onClick }: { chat: SidebarChatFixture; selected: boolean; onClick?: () => void }) {
  const unread = Boolean(chat.unread);
  return (
    <SidebarRow
      title={chat.title}
      unread={unread}
      bright={selected}
      selected={selected}
      onClick={onClick}
      trailing={
        chat.waiting ? (
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{ background: 'var(--color-status-unread)' }}
            aria-label={`${chat.waiting} waiting on you`}
          />
        ) : chat.working ? (
          <span className="w-3.5 flex items-center justify-center shrink-0" aria-label="Working">
            <StatusDot status="thinking" />
          </span>
        ) : (
          unread && (
            <span className="w-3.5 flex items-center justify-center shrink-0" aria-label="Done, not yet read">
              <StatusDot status="ready" unread />
            </span>
          )
        )
      }
    />
  );
}

/** The sidebar's Chats group: its header, and a row per conversation, newest first. */
export function SidebarChats({
  chats,
  selectedId,
  collapsed = false,
  onSelect,
}: {
  chats: SidebarChatFixture[];
  selectedId?: string | null;
  collapsed?: boolean;
  onSelect?: (id: string) => void;
}) {
  return (
    <div className="flex flex-col mb-2" data-group="home-chat">
      <div className={`group/header h-7 flex items-center gap-0.5 px-1 rounded-[7px] ${ROW_IDLE}`}>
        <button
          type="button"
          aria-label={collapsed ? 'Show chats' : 'Hide chats'}
          aria-expanded={!collapsed}
          className="w-5 h-5 flex items-center justify-center shrink-0 rounded-md text-text-secondary hover:text-text-primary hover:bg-ink/10"
        >
          <Icon
            name="caret-right"
            className="w-3 h-3 transition-transform duration-150 ease-out"
            style={{ transform: collapsed ? 'none' : 'rotate(90deg)' }}
          />
        </button>
        <button
          type="button"
          aria-label="Chat"
          className="flex-1 min-w-0 h-7 flex items-center pl-1 text-[13px] font-medium text-text-primary"
        >
          Chats
        </button>
        <button
          type="button"
          aria-label="New chat"
          className={`${ROW_BUTTON} text-text-secondary hover:text-text-primary hover:bg-ink/10 opacity-0 group-hover/header:opacity-100 focus-visible:opacity-100`}
        >
          <Icon name="plus" className="w-3.5 h-3.5" />
        </button>
      </div>
      {!collapsed && (
        <div className="relative">
          <div
            className="overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={{ maxHeight: 6 * 28 } as CSSProperties}
          >
            {chats.map((chat) => (
              <ChatRow
                key={chat.id}
                chat={chat}
                selected={chat.id === selectedId}
                onClick={() => onSelect?.(chat.id)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
