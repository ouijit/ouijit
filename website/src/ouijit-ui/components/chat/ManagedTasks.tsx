import { useState } from 'react';
import { Icon } from '../terminal/Icon';
import { ContextUsage } from './ChatComposer';
import { GroupMark, SidebarRow, StageIcon, mostUrgent } from './SidebarChats';
import type { FollowedFixture } from './types';

export function BackgroundDots() {
  return (
    <span className="background-dots w-3.5 justify-center shrink-0" aria-hidden>
      <span />
      <span />
    </span>
  );
}

function FollowedRow({ item, onOpen }: { item: FollowedFixture; onOpen?: (item: FollowedFixture) => void }) {
  const open = onOpen && (() => onOpen(item));
  if (item.kind === 'chat') {
    return (
      <SidebarRow
        icon={<Icon name="chat-circle" className="w-3.5 h-3.5 text-text-tertiary" />}
        title={item.label}
        bright={false}
        faint={!item.state}
        unread={item.state === 'unread'}
        detail={item.project}
        end={item.state && <GroupMark state={item.state} />}
        onClick={open}
      />
    );
  }
  const background = item.background ?? 0;
  const backgroundOnly = background > 0 && !item.backgroundTurn && item.state === 'thinking';
  return (
    <SidebarRow
      icon={<StageIcon status={item.status} />}
      title={item.name}
      bright={false}
      faint={!item.state}
      unread={item.state === 'unread'}
      detail={
        background > 0 ? (
          <span className="flex items-center gap-1">
            {item.backgroundTurn && (
              <span className="flex scale-75 -mr-0.5">
                <BackgroundDots />
              </span>
            )}
            {background} in background · {item.project}
          </span>
        ) : (
          item.project
        )
      }
      end={
        <>
          {item.usage && <ContextUsage usage={item.usage} size={14} />}
          {backgroundOnly ? (
            <span className="w-3.5 flex items-center justify-center shrink-0" data-state="background">
              <BackgroundDots />
            </span>
          ) : (
            item.state && <GroupMark state={item.state} />
          )}
        </>
      }
      onClick={open}
    />
  );
}

function countLabel(items: FollowedFixture[]): string {
  const tasks = items.filter((item) => item.kind === 'task').length;
  if (tasks === items.length) return `${tasks} tasks`;
  if (tasks === 0) return `${items.length} chats`;
  return `${items.length} tasks and chats`;
}

/** The tasks and chats a chat follows, above its composer; more than one folds behind a count. */
export function ManagedTasks({
  items,
  open: initiallyOpen = false,
  onOpen,
}: {
  items: FollowedFixture[];
  open?: boolean;
  onOpen?: (item: FollowedFixture) => void;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  if (items.length === 0) return null;
  const rows = items.map((item) => <FollowedRow key={item.key} item={item} onOpen={onOpen} />);
  if (items.length === 1) {
    return (
      <div aria-label="Following" className="mx-4 mb-1.5 p-1 rounded-[11px] bg-ink/[0.04]">
        {rows}
      </div>
    );
  }
  return (
    <div aria-label="Following" className="mx-4 mb-1.5 p-1 rounded-[11px] bg-ink/[0.04]">
      <button
        type="button"
        aria-expanded={open}
        className="w-full h-7 flex items-center gap-2 pl-2 pr-2.5 rounded-[7px] text-[13px] text-left hover:bg-ink/5 transition-colors duration-100"
        style={{ color: 'color-mix(in srgb, var(--color-text-primary) 62%, transparent)' }}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="w-3.5 flex items-center justify-center shrink-0">
          <Icon
            name="caret-down"
            className={`w-3 h-3 text-text-tertiary transition-transform duration-150 ${open ? '' : '-rotate-90'}`}
          />
        </span>
        <span className="flex-1 min-w-0 truncate">{countLabel(items)}</span>
        {!open && <GroupMark state={mostUrgent(items.flatMap((item) => item.state ?? []))} />}
      </button>
      {open && rows}
    </div>
  );
}
