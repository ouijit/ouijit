import { useEffect, useRef, type KeyboardEvent } from 'react';
import { Icon } from '../terminal/Icon';
import { MenuItem, MenuPopover } from '../ui/Menu';
import { SIDEBAR_VIEWS, type SidebarView } from '../../stores/uiStore';

export const VIEW_LABELS: Record<SidebarView, string> = {
  projects: 'Projects',
  inbox: 'Inbox',
  machines: 'Machines',
  tags: 'Tags',
  tasks: 'Tasks',
  chats: 'Chats',
  automations: 'Automations',
};

const VIEW_ICONS: Record<SidebarView, string> = {
  projects: 'folder-simple',
  inbox: 'tray',
  machines: 'desktop',
  tags: 'tag',
  tasks: 'list-checks',
  chats: 'chat-circle',
  automations: 'lightning',
};

function ViewIcon({ view }: { view: SidebarView }) {
  return <Icon name={VIEW_ICONS[view]} className="w-3.5 h-3.5" />;
}

/** Picks what the sidebar lists. */
export function ViewPicker({
  view,
  onPick,
  open,
  setOpen,
}: {
  view: SidebarView;
  onPick: (view: SidebarView) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const byKey = useRef(false);
  const items = () => [...(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

  // Opened from the keyboard, focus starts on the view showing.
  useEffect(() => {
    if (!open || !byKey.current) return;
    byKey.current = false;
    const timer = setTimeout(() => items()[SIDEBAR_VIEWS.indexOf(view)]?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open, view]);

  const walk = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? (at + 1) % all.length : (at - 1 + all.length) % all.length;
    all[next]?.focus();
  };

  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      placement="bottom-start"
      className="w-44"
      trigger={(ref) => (
        <button
          ref={ref}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="View"
          className="btn-secondary btn-compact shrink-0 min-w-0 max-w-[14rem] flex items-center gap-1.5"
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') byKey.current = true;
          }}
          onClick={() => setOpen(!open)}
        >
          <ViewIcon view={view} />
          <span className="truncate">{VIEW_LABELS[view]}</span>
          <Icon name="caret-down" className="w-3 h-3 shrink-0" />
        </button>
      )}
    >
      <div ref={list} className="flex flex-col" onKeyDown={walk}>
        {SIDEBAR_VIEWS.map((id) => (
          <MenuItem
            key={id}
            icon={<ViewIcon view={id} />}
            label={VIEW_LABELS[id]}
            selected={id === view}
            onClick={() => {
              setOpen(false);
              onPick(id);
            }}
          />
        ))}
      </div>
    </MenuPopover>
  );
}
